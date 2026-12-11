import * as fs from 'fs';
import * as path from 'path';
import { Browser, CDPSession, chromium, devices, Page, Request, Response, Route } from 'playwright';
import {
  ModuleId,
  PMS_CRAWLER_CONFIG,
  PMS_ROUTES,
  PmsRouteItem,
} from '../../scripts/pms-routes.config';
import {
  BoundingHighlightBox,
  DetectedIssue,
  RuleId,
  RULES_CONFIG,
  SCAN_THRESHOLDS,
  ScanOptions,
  ScanProgressEvent,
  scrubObjectDeep,
  scrubPiiAndSecrets,
  SERVER_CONFIG,
  Severity,
} from '../config/qa-center.config';

interface SchemaRouteBaseline {
  id: string;
  path: string;
  module: ModuleId;
  risk: string;
  loadDurationMs: number;
  heapMB: number | null;
  layoutDesktop?: {
    overflowPx: number | null;
    headerOverlaps: string[];
  };
  layoutMobile375?: {
    overflowPx: number | null;
    headerOverlaps: string[];
  };
  headings: string[];
  tabs: Array<{ label: string; selector: string }>;
  tables: Array<{ tableIndex: number; columns: string[] }>;
  totalDomButtons: number;
  pageButtons: Array<{ label: string; testId: string | null; selector: string }>;
  pageInputs: Array<{ tag: string; type: string | null; placeholder: string | null }>;
  failedApis: Array<{ method: string; endpoint: string; status: number }>;
  consoleErrors: string[];
}

interface SchemaFileShape {
  routes: SchemaRouteBaseline[];
}

export interface LiveScanOutput {
  issues: DetectedIssue[];
  scannedRoutePaths: string[];
  enabledRuleIds: RuleId[];
  blockedMutationsCount: number;
  blockedSocketConsoleCount: number;
  aborted: boolean;
}

interface DomAuditResult {
  pathname: string;
  headings: string[];
  tabs: string[];
  tableColumns: string[];
  visibleButtons: string[];
  totalButtons: number;
  rawI18nHits: string[];
  channexErrorVisible: boolean;
  channexBox: BoundingHighlightBox | null;
  i18nBoxes: BoundingHighlightBox[];
  headerOverlaps: string[];
  headerOverlapBoxes: BoundingHighlightBox[];
  sidebarWidthPx: number;
  sidebarBox: BoundingHighlightBox | null;
  innerTableOverflowPx: number;
  tableOverflowBoxes: BoundingHighlightBox[];
  rawPropertyIdVisible: boolean;
  brokenImages: number;
  brokenImageBoxes: BoundingHighlightBox[];
  unlazyImageCount: number;
  distortedImageCount: number;
  totalImages: number;
  hasPasswordRevealOrBackup: boolean;
  roomMapAllMaintenance: boolean;
  networkErrorToastVisible: boolean;
  heapMB: number | null;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function checkCdpStatus(): Promise<{
  connected: boolean;
  browser: string | null;
  endpoint: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCAN_THRESHOLDS.cdpCheckTimeoutMs);
  try {
    const res = await fetch(`${SERVER_CONFIG.cdpEndpoint}/json/version`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      return { connected: false, browser: null, endpoint: SERVER_CONFIG.cdpEndpoint };
    }
    const data = (await res.json()) as { Browser?: string };
    return {
      connected: true,
      browser: data.Browser || 'Chrome CDP',
      endpoint: SERVER_CONFIG.cdpEndpoint,
    };
  } catch {
    return { connected: false, browser: null, endpoint: SERVER_CONFIG.cdpEndpoint };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveEnabledRuleIds(
  overrides?: Partial<Record<RuleId, boolean>>
): RuleId[] {
  return (Object.keys(RULES_CONFIG) as RuleId[]).filter((id) => {
    if (overrides && typeof overrides[id] === 'boolean') {
      return Boolean(overrides[id]);
    }
    return RULES_CONFIG[id].enabled;
  });
}

function loadBaselineSchemaMap(): Map<string, SchemaRouteBaseline> {
  const schemaPath = path.resolve(process.cwd(), SERVER_CONFIG.schemaPath);
  if (!fs.existsSync(schemaPath)) {
    return new Map();
  }
  const parsed = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as SchemaFileShape;
  return new Map((parsed.routes || []).map((r) => [r.path, r]));
}

export function deduplicateIssues(rawIssues: DetectedIssue[]): DetectedIssue[] {
  const result: DetectedIssue[] = [];
  const masterGroups = new Map<string, DetectedIssue>();

  for (const issue of rawIssues) {
    const cfg = RULES_CONFIG[issue.ruleId];
    const isMaster =
      cfg.dedupMode === 'master' ||
      issue.scopeKey.startsWith('MASTER:');

    if (!isMaster) {
      result.push(scrubObjectDeep(issue));
      continue;
    }

    const existing = masterGroups.get(issue.scopeKey);
    if (!existing) {
      masterGroups.set(
        issue.scopeKey,
        scrubObjectDeep({
          ...issue,
          module: 'global',
          affectedRoutes: Array.from(new Set(issue.affectedRoutes)),
          affectedCount: Array.from(new Set(issue.affectedRoutes)).length,
        })
      );
    } else {
      for (const rp of issue.affectedRoutes) {
        if (!existing.affectedRoutes.includes(rp)) {
          existing.affectedRoutes.push(rp);
        }
      }
      existing.affectedCount = existing.affectedRoutes.length;
      if (issue.viewport !== existing.viewport) {
        existing.viewport = 'both';
      }
      if (!existing.screenshotBase64 && issue.screenshotBase64) {
        existing.screenshotBase64 = issue.screenshotBase64;
        existing.screenshotFile = issue.screenshotFile;
      }
      if (issue.detail && !existing.detail.includes(issue.detail.slice(0, 60))) {
        existing.detail = `${existing.detail} | ${issue.detail}`.slice(0, 800);
      }
    }
  }

  for (const grouped of masterGroups.values()) {
    grouped.summary = `${grouped.title} (${grouped.affectedCount} trang anh huong)`;
    result.push(grouped);
  }

  const sevRank: Record<Severity, number> = { P0: 0, P1: 1, P2: 2 };
  result.sort((a, b) => {
    const diff = sevRank[a.severity] - sevRank[b.severity];
    if (diff !== 0) return diff;
    return b.affectedCount - a.affectedCount || a.ruleId.localeCompare(b.ruleId);
  });

  return result;
}

export function buildOfflineBaselineIssues(): {
  issues: DetectedIssue[];
  scannedRoutePaths: string[];
  enabledRuleIds: RuleId[];
} {
  const schemaMap = loadBaselineSchemaMap();
  const auditDocPath = path.resolve(process.cwd(), SERVER_CONFIG.auditDocPath);
  const auditDocText = fs.existsSync(auditDocPath)
    ? fs.readFileSync(auditDocPath, 'utf-8')
    : '';

  const rawIssues: DetectedIssue[] = [];
  const scannedRoutePaths = PMS_ROUTES.map((r) => r.path);

  // 1. P0 OTA Sync 500 documented in audit baseline for /admin/channel-manager
  if (
    schemaMap.has('/admin/channel-manager') &&
    auditDocText.includes('Channex API error (500)')
  ) {
    rawIssues.push({
      ruleId: 'OTA_SYNC_500',
      scopeKey: 'ROUTE:/admin/channel-manager:OTA_SYNC_500',
      severity: 'P0',
      title: RULES_CONFIG.OTA_SYNC_500.title,
      summary: 'Channex.io (Hub OTA) bao Loi dong bo - Channex API error (500)',
      detail:
        'Tren /admin/channel-manager, the Channex.io (Hub OTA) hien thi badge Loi dong bo va thong bao Channex API error (500): internal_server_error.',
      suggestedFix: RULES_CONFIG.OTA_SYNC_500.suggestedFix,
      module: 'ota-pricing',
      affectedRoutes: ['/admin/channel-manager'],
      affectedCount: 1,
      viewport: '1440x900',
      selectorOrApi: "getByText(/Channex API error \\(500\\)/i) | GET /channel-manager/connections",
      screenshotFile: null,
      screenshotBase64: null,
    });
  }

  for (const r of schemaMap.values()) {
    // 2. P0 RAW_I18N_KEY from snapshot buttons/headings
    const i18nHit = r.pageButtons.find((b) => /\{t\(['"][^'"]+['"]\)\}/.test(b.label));
    if (i18nHit) {
      rawIssues.push({
        ruleId: 'RAW_I18N_KEY',
        scopeKey: `ROUTE:${r.path}:RAW_I18N_KEY`,
        severity: 'P0',
        title: RULES_CONFIG.RAW_I18N_KEY.title,
        summary: `Nut bam tren ${r.path} lo chuoi khoa dich ${i18nHit.label}`,
        detail: `Phat hien chuoi literal ${i18nHit.label} trong DOM cua ${r.path} thay vi nhan tieng Viet da dich.`,
        suggestedFix: RULES_CONFIG.RAW_I18N_KEY.suggestedFix,
        module: r.module,
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: 'both',
        selectorOrApi: i18nHit.selector,
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    // 3. P1 GLOBAL_HEADER_OVERLAP from live desktop/mobile annotations
    const deskOverlaps = r.layoutDesktop?.headerOverlaps || [];
    const mobOverlaps = r.layoutMobile375?.headerOverlaps || [];
    if (deskOverlaps.length > 0 || mobOverlaps.length > 0) {
      rawIssues.push({
        ruleId: 'GLOBAL_HEADER_OVERLAP',
        scopeKey: 'MASTER:GLOBAL_HEADER_OVERLAP',
        severity: 'P1',
        title: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.title,
        summary: 'Chong lan thanh TopBar tren nhieu trang',
        detail: `Va cham TopBar: ${(deskOverlaps[0] || mobOverlaps[0] || 'Header overlap').slice(0, 120)}`,
        suggestedFix: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.suggestedFix,
        module: 'global',
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport:
          deskOverlaps.length > 0 && mobOverlaps.length > 0
            ? 'both'
            : mobOverlaps.length > 0
              ? '375x812'
              : '1440x900',
        selectorOrApi: "header .ant-select <-> getByRole('button', { name: 'So tay' })",
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    // 4. P1 HYDRATION_WATERFALL_SLOW
    if (r.loadDurationMs >= SCAN_THRESHOLDS.hydrationSlowMs) {
      rawIssues.push({
        ruleId: 'HYDRATION_WATERFALL_SLOW',
        scopeKey: 'MASTER:HYDRATION_WATERFALL_SLOW',
        severity: 'P1',
        title: RULES_CONFIG.HYDRATION_WATERFALL_SLOW.title,
        summary: 'Tai trang cham vuot nguong 3500ms',
        detail: `${r.path} dat ${r.loadDurationMs}ms khi nap truc tiep (cham tran hydration 3500ms).`,
        suggestedFix: RULES_CONFIG.HYDRATION_WATERFALL_SLOW.suggestedFix,
        module: 'global',
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: '1440x900',
        selectorOrApi: 'GET /users/profile + /properties + /onboarding/me + /notifications',
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    // 5. P1 DOM_BLOAT_AND_HIGH_HEAP
    if (
      r.totalDomButtons > SCAN_THRESHOLDS.buttonBloatCount ||
      (r.heapMB !== null && r.heapMB > SCAN_THRESHOLDS.heapHighMB)
    ) {
      rawIssues.push({
        ruleId: 'DOM_BLOAT_AND_HIGH_HEAP',
        scopeKey: `ROUTE:${r.path}:DOM_BLOAT_AND_HIGH_HEAP`,
        severity: 'P1',
        title: RULES_CONFIG.DOM_BLOAT_AND_HIGH_HEAP.title,
        summary: `${r.path}: ${r.totalDomButtons} buttons, JS Heap ${r.heapMB ?? 'N/A'} MB`,
        detail: `Trang ${r.path} co ${r.totalDomButtons} button hien thi va JS Heap ${r.heapMB ?? 'N/A'} MB (nguong: ${SCAN_THRESHOLDS.buttonBloatCount} buttons / ${SCAN_THRESHOLDS.heapHighMB} MB).`,
        suggestedFix: RULES_CONFIG.DOM_BLOAT_AND_HIGH_HEAP.suggestedFix,
        module: r.module,
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: '1440x900',
        selectorOrApi: 'button, [role="button"]',
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    // 6. P1/P2 SECURITY_UX_HYGIENE
    const hasSensitiveBtn = r.pageButtons.some(
      (b) =>
        b.label.includes('Hiện mật khẩu') ||
        b.label.includes('Export Backup') ||
        b.label === 'Hiển thị'
    );
    if (hasSensitiveBtn) {
      rawIssues.push({
        ruleId: 'SECURITY_UX_HYGIENE',
        scopeKey: `ROUTE:${r.path}:SENSITIVE_UI`,
        severity: 'P1',
        title: 'Nut hien mat khau / xuat du lieu nhay cam tren giao dien van hanh',
        summary: `${r.path} co nut hien mat khau hoac Export Backup`,
        detail: `Trang ${r.path} hien thi cac dieu khien nhay cam (Hien mat khau / Hien thi / Export Backup) can kiem soat phan quyen chat che.`,
        suggestedFix: RULES_CONFIG.SECURITY_UX_HYGIENE.suggestedFix,
        module: r.module,
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: '1440x900',
        selectorOrApi:
          r.path === '/reception-tools'
            ? "getByRole('button', { name: 'Hiện mật khẩu' })"
            : "getByRole('button', { name: 'Hiển thị' })",
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    if (r.headings.length === 0) {
      rawIssues.push({
        ruleId: 'SECURITY_UX_HYGIENE',
        scopeKey: 'MASTER:MISSING_HEADINGS',
        severity: 'P2',
        title: 'Trang thieu the Heading ngu nghia (h1/h2/h3)',
        summary: 'Thieu the Heading tren nhieu trang',
        detail: `${r.path} khong co the h1/h2/h3 trong DOM.`,
        suggestedFix: RULES_CONFIG.SECURITY_UX_HYGIENE.suggestedFix,
        module: 'global',
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: 'both',
        selectorOrApi: 'h1, h2, h3',
        screenshotFile: null,
        screenshotBase64: null,
      });
    }

    if (
      r.path === '/room-map' &&
      r.pageButtons.some((b) => b.label === 'Tất cả 27') &&
      r.pageButtons.some((b) => b.label === 'Bảo trì 27')
    ) {
      rawIssues.push({
        ruleId: 'SECURITY_UX_HYGIENE',
        scopeKey: 'ROUTE:/room-map:ALL_MAINTENANCE',
        severity: 'P2',
        title: 'Toan bo 27/27 phong dang o trang thai Bao tri thieu banner canh bao',
        summary: '/room-map hien thi 27/27 phong Bao tri',
        detail:
          'Chi nhanh mac dinh tren /room-map hien thi Tat ca 27 / Bao tri 27; can banner canh bao ro rang de le tan khong thao tac nham chi nhanh.',
        suggestedFix:
          'Bo sung banner canh bao noi bat khi 100% phong cua chi nhanh dang dong/bao tri.',
        module: r.module,
        affectedRoutes: [r.path],
        affectedCount: 1,
        viewport: 'both',
        selectorOrApi: "getByRole('button', { name: 'Bảo trì 27' })",
        screenshotFile: null,
        screenshotBase64: null,
      });
    }
  }

  // 7. Mobile 375x812 persistent sidebar documented in audit baseline
  if (auditDocText.includes('375x812')) {
    rawIssues.push({
      ruleId: 'MOBILE_375_SIDEBAR_AND_TABLE',
      scopeKey: 'MASTER:MOBILE_375_SIDEBAR_AND_TABLE',
      severity: 'P1',
      title: RULES_CONFIG.MOBILE_375_SIDEBAR_AND_TABLE.title,
      summary: 'Sidebar khong thu gon thanh drawer tren Mobile 375x812',
      detail:
        'Kiem tra thuc te tren khung nhin 375x812 cho thay thanh sidebar trai van giu chieu rong >= 64px (80px), cat logo va gay tran ngang cuc bo trong bang nhieu cot.',
      suggestedFix: RULES_CONFIG.MOBILE_375_SIDEBAR_AND_TABLE.suggestedFix,
      module: 'global',
      affectedRoutes: ['/timeline', '/loans', '/admin/rate-plans', '/inventory', '/kpi'],
      affectedCount: 5,
      viewport: '375x812',
      selectorOrApi: 'aside.ant-layout-sider, main table',
      screenshotFile: null,
      screenshotBase64: null,
    });
  }

  return {
    issues: deduplicateIssues(rawIssues),
    scannedRoutePaths,
    enabledRuleIds: resolveEnabledRuleIds(),
  };
}

async function applyViewport(page: Page, target: '1440x900' | '375x812'): Promise<void> {
  const isMobile = target === '375x812';
  await page.setViewportSize(
    isMobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }
  );
  let client: CDPSession | null = null;
  try {
    client = await page.context().newCDPSession(page);
    if (isMobile) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 812,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await client.send('Emulation.setUserAgentOverride', {
        userAgent: devices['iPhone 11'].userAgent,
      });
    } else {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await client.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await client.send('Emulation.setUserAgentOverride', {
        userAgent: devices['Desktop Chrome'].userAgent,
      });
    }
  } finally {
    await client?.detach().catch(() => {});
  }
}

async function captureAnnotatedScreenshot(
  page: Page,
  routeId: string,
  ruleId: RuleId,
  viewport: '1440x900' | '375x812',
  boxes: BoundingHighlightBox[]
): Promise<{ file: string; base64: string } | null> {
  const screenshotsDir = path.resolve(process.cwd(), SERVER_CONFIG.screenshotsDir);
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const safeName = `${routeId}-${ruleId.toLowerCase()}-${viewport.replace('x', '_')}.jpg`;
  const fullPath = path.join(screenshotsDir, safeName);

  try {
    // Mask header profile button text + inject red bounding boxes during screenshot
    await page.evaluate(
      (payload: { boxes: BoundingHighlightBox[] }) => {
        const headerButtons = Array.from(document.querySelectorAll('header button'));
        for (let i = 0; i < headerButtons.length; i++) {
          const btn = headerButtons[i] as HTMLElement;
          const txt = (btn.innerText || '').trim();
          if (txt.includes('Super Admin') || txt.includes('Admin')) {
            btn.setAttribute('data-qa-orig-text', btn.innerText);
            btn.innerText = '[USER_PROFILE]';
          }
        }

        const root = document.createElement('div');
        root.setAttribute('data-qa-bug-overlay', '1');
        root.style.position = 'fixed';
        root.style.inset = '0';
        root.style.pointerEvents = 'none';
        root.style.zIndex = '2147483647';

        for (let i = 0; i < payload.boxes.length; i++) {
          const b = payload.boxes[i];
          const boxEl = document.createElement('div');
          boxEl.style.position = 'fixed';
          boxEl.style.left = `${Math.max(2, Math.round(b.x))}px`;
          boxEl.style.top = `${Math.max(2, Math.round(b.y))}px`;
          boxEl.style.width = `${Math.max(12, Math.round(b.width))}px`;
          boxEl.style.height = `${Math.max(12, Math.round(b.height))}px`;
          boxEl.style.outline = '3px solid #dc2626';
          boxEl.style.backgroundColor = 'rgba(220, 38, 38, 0.08)';
          boxEl.style.boxSizing = 'border-box';

          const badge = document.createElement('span');
          badge.innerText = b.label;
          badge.style.position = 'absolute';
          badge.style.left = '0';
          badge.style.top = b.y > 24 ? '-20px' : '0';
          badge.style.background = '#dc2626';
          badge.style.color = '#ffffff';
          badge.style.fontSize = '11px';
          badge.style.fontWeight = '700';
          badge.style.fontFamily = 'monospace';
          badge.style.padding = '1px 5px';
          badge.style.whiteSpace = 'nowrap';

          boxEl.appendChild(badge);
          root.appendChild(boxEl);
        }
        document.body.appendChild(root);
      },
      { boxes: boxes.slice(0, 8) }
    );

    await page.waitForTimeout(SCAN_THRESHOLDS.annotationDurationMs);
    const buffer = await page.screenshot({
      path: fullPath,
      type: 'jpeg',
      quality: SCAN_THRESHOLDS.screenshotQuality,
      fullPage: false,
    });

    return {
      file: safeName,
      base64: buffer.toString('base64'),
    };
  } catch {
    return null;
  } finally {
    await page
      .evaluate(() => {
        const overlays = document.querySelectorAll('[data-qa-bug-overlay="1"]');
        for (let i = 0; i < overlays.length; i++) {
          overlays[i].remove();
        }
        const masked = document.querySelectorAll('[data-qa-orig-text]');
        for (let i = 0; i < masked.length; i++) {
          const el = masked[i] as HTMLElement;
          el.innerText = el.getAttribute('data-qa-orig-text') || el.innerText;
          el.removeAttribute('data-qa-orig-text');
        }
      })
      .catch(() => {});
  }
}

async function inspectPageDomInline(page: Page): Promise<DomAuditResult> {
  // IMPORTANT: Zero inner variable-assigned functions inside page.evaluate to avoid tsx __name error
  return page.evaluate(() => {
    const pathname = window.location.pathname;
    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
      .map((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const tableColumns = Array.from(
      document.querySelectorAll('th, [role="columnheader"]')
    )
      .map((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const allButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const visibleButtons: string[] = [];
    const rawI18nHits: string[] = [];
    const i18nBoxes: BoundingHighlightBox[] = [];

    for (let i = 0; i < allButtons.length; i++) {
      const el = allButtons[i] as HTMLElement;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const lbl = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.innerText ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!lbl) continue;
      visibleButtons.push(lbl);
      if (/\{t\(['"][^'"]+['"]\)\}/.test(lbl)) {
        rawI18nHits.push(lbl);
        i18nBoxes.push({
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          label: '[BUG] RAW_I18N_KEY',
        });
      }
    }

    const bodyText = (document.body.innerText || '').slice(0, 12000);
    const bodyI18nMatch = bodyText.match(/\{t\(['"][^'"]+['"]\)\}/g);
    if (bodyI18nMatch) {
      for (let i = 0; i < bodyI18nMatch.length; i++) {
        if (!rawI18nHits.includes(bodyI18nMatch[i])) {
          rawI18nHits.push(bodyI18nMatch[i]);
        }
      }
    }

    const channexErrorVisible =
      bodyText.includes('Channex API error (500)') ||
      (pathname === '/admin/channel-manager' && bodyText.includes('Lỗi đồng bộ'));
    let channexBox: BoundingHighlightBox | null = null;
    if (channexErrorVisible) {
      const candidates = Array.from(document.querySelectorAll('main div, main span'));
      for (let i = 0; i < candidates.length; i++) {
        const node = candidates[i] as HTMLElement;
        const txt = (node.innerText || '').trim();
        if (txt.includes('Channex API error (500)') && txt.length < 320) {
          const r = node.getBoundingClientRect();
          if (r.width > 40 && r.height > 20) {
            channexBox = {
              x: r.left,
              y: r.top,
              width: r.width,
              height: r.height,
              label: '[BUG] OTA_SYNC_500',
            };
            break;
          }
        }
      }
    }

    const headerOverlaps: string[] = [];
    const headerOverlapBoxes: BoundingHighlightBox[] = [];
    const header = document.querySelector('header');
    if (header) {
      const items = Array.from(
        header.querySelectorAll('button, [role="button"], .ant-select')
      )
        .map((el) => {
          const rect = (el as HTMLElement).getBoundingClientRect();
          const label = (
            el.getAttribute('aria-label') ||
            (el as HTMLElement).innerText ||
            el.className ||
            ''
          )
            .toString()
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 45);
          return { rect, label };
        })
        .filter((x) => x.rect.width > 0 && x.rect.height > 0);

      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i].rect;
          const b = items[j].rect;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 4 && overlapY > 4) {
            headerOverlaps.push(`${items[i].label} <-> ${items[j].label}`);
            if (headerOverlapBoxes.length < 2) {
              headerOverlapBoxes.push({
                x: Math.min(a.left, b.left),
                y: Math.min(a.top, b.top),
                width: Math.max(a.right, b.right) - Math.min(a.left, b.left),
                height: Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top),
                label: '[BUG] GLOBAL_HEADER_OVERLAP',
              });
            }
          }
        }
      }
    }

    let sidebarWidthPx = 0;
    let sidebarBox: BoundingHighlightBox | null = null;
    const sider = document.querySelector('aside, .ant-layout-sider');
    if (sider) {
      const sr = (sider as HTMLElement).getBoundingClientRect();
      sidebarWidthPx = Math.round(sr.width);
      if (sidebarWidthPx >= 64) {
        sidebarBox = {
          x: sr.left,
          y: sr.top,
          width: sr.width,
          height: Math.min(sr.height, window.innerHeight),
          label: `[BUG] MOBILE_SIDEBAR_${sidebarWidthPx}PX`,
        };
      }
    }

    let innerTableOverflowPx = 0;
    const tableOverflowBoxes: BoundingHighlightBox[] = [];
    const scrollContainers = Array.from(
      document.querySelectorAll('main .ant-table-content, main .ant-table-wrapper, main table')
    );
    for (let i = 0; i < scrollContainers.length; i++) {
      const el = scrollContainers[i] as HTMLElement;
      const diff = el.scrollWidth - el.clientWidth;
      if (diff > 4 && el.clientWidth > 0) {
        if (diff > innerTableOverflowPx) innerTableOverflowPx = Math.round(diff);
        if (tableOverflowBoxes.length < 2) {
          const tr = el.getBoundingClientRect();
          tableOverflowBoxes.push({
            x: tr.left,
            y: tr.top,
            width: Math.min(tr.width, window.innerWidth - tr.left - 4),
            height: Math.min(tr.height, 260),
            label: `[BUG] TABLE_OVERFLOW_${Math.round(diff)}PX`,
          });
        }
      }
    }

    let rawPropertyIdVisible = false;
    if (header) {
      const selItem = header.querySelector('.ant-select-selection-item');
      if (selItem && /^[0-9]{1,5}$/.test((selItem.textContent || '').trim())) {
        rawPropertyIdVisible = true;
      }
    }

    const imgs = Array.from(document.querySelectorAll('img'));
    let brokenImages = 0;
    let unlazyImageCount = 0;
    let distortedImageCount = 0;
    const brokenImageBoxes: BoundingHighlightBox[] = [];
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i] as HTMLImageElement;
      const ir = img.getBoundingClientRect();
      if (ir.width <= 0 || ir.height <= 0) continue;
      if (!img.complete || img.naturalWidth === 0) {
        brokenImages++;
        if (brokenImageBoxes.length < 4) {
          brokenImageBoxes.push({
            x: ir.left,
            y: ir.top,
            width: ir.width,
            height: ir.height,
            label: '[BUG] BROKEN_IMAGE',
          });
        }
      } else {
        if (img.getAttribute('loading') !== 'lazy' && ir.top > window.innerHeight) {
          unlazyImageCount++;
        }
        const natRatio = img.naturalWidth / img.naturalHeight;
        const renRatio = ir.width / ir.height;
        if (Math.abs(natRatio - renRatio) > 0.65 && ir.width >= 80 && ir.height >= 45) {
          distortedImageCount++;
        }
      }
    }

    const hasPasswordRevealOrBackup =
      visibleButtons.includes('Hiện mật khẩu') ||
      visibleButtons.includes('Export Backup') ||
      (pathname === '/admin/ota-agoda' && visibleButtons.includes('Hiển thị'));

    const roomMapAllMaintenance =
      pathname === '/room-map' &&
      visibleButtons.includes('Tất cả 27') &&
      visibleButtons.includes('Bảo trì 27');

    const networkErrorToastVisible =
      bodyText.includes('ThrottlerException') ||
      bodyText.includes('Network Error') ||
      bodyText.includes('Không thể tải lịch đặt phòng');

    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const heapMB = mem ? Math.round(mem.usedJSHeapSize / 1048576) : null;

    return {
      pathname,
      headings,
      tabs,
      tableColumns,
      visibleButtons: visibleButtons.slice(0, 120),
      totalButtons: allButtons.length,
      rawI18nHits,
      channexErrorVisible,
      channexBox,
      i18nBoxes,
      headerOverlaps,
      headerOverlapBoxes,
      sidebarWidthPx,
      sidebarBox,
      innerTableOverflowPx,
      tableOverflowBoxes,
      rawPropertyIdVisible,
      brokenImages,
      brokenImageBoxes,
      unlazyImageCount,
      distortedImageCount,
      totalImages: imgs.length,
      hasPasswordRevealOrBackup,
      roomMapAllMaintenance,
      networkErrorToastVisible,
      heapMB,
    };
  });
}

function selectTargetRoutes(options: ScanOptions, openRoutePaths: string[]): PmsRouteItem[] {
  const enabledRoutes = PMS_ROUTES.filter((r) => r.enabled);
  if (options.scope === 'routes' && options.routeIds && options.routeIds.length > 0) {
    const idSet = new Set(options.routeIds);
    return enabledRoutes.filter((r) => idSet.has(r.id) || idSet.has(r.path));
  }
  if (options.scope === 'modules' && options.moduleIds && options.moduleIds.length > 0) {
    const modSet = new Set(options.moduleIds);
    return enabledRoutes.filter((r) => modSet.has(r.module));
  }
  if (options.scope === 'reverify-open') {
    const openSet = new Set(openRoutePaths);
    const matched = enabledRoutes.filter((r) => openSet.has(r.path));
    return matched.length > 0 ? matched : enabledRoutes;
  }
  return enabledRoutes;
}

export async function runLiveCdpScan(
  options: ScanOptions,
  callbacks?: {
    openRoutePaths?: string[];
    onProgress?: (ev: ScanProgressEvent) => void;
    signal?: AbortSignal;
  }
): Promise<LiveScanOutput> {
  const cdp = await checkCdpStatus();
  if (!cdp.connected) {
    throw new Error(
      `Khong ket noi duoc Chrome CDP tai ${SERVER_CONFIG.cdpEndpoint}. Hay mo Chrome voi --remote-debugging-port=9222 va dang nhap truoc khi quet.`
    );
  }

  const enabledRules = new Set(resolveEnabledRuleIds(options.enabledRules));
  const targetRoutes = selectTargetRoutes(options, callbacks?.openRoutePaths || []);
  const schemaMap = loadBaselineSchemaMap();

  const browser: Browser = await chromium.connectOverCDP(SERVER_CONFIG.cdpEndpoint);
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close().catch(() => {});
    throw new Error('Khong tim thay BrowserContext dang mo tren Chrome CDP 9222.');
  }

  // Open a dedicated secondary tab so user's original tab is untouched
  const page: Page = await context.newPage();

  let blockedMutationsCount = 0;
  let blockedSocketConsoleCount = 0;
  let currentApis: Array<{ method: string; endpoint: string; status: number }> = [];
  let currentConsoleErrors: string[] = [];
  let last429At = 0;

  const isAllowedReadOnlyPost = (url: string): boolean => {
    const lower = url.toLowerCase();
    return PMS_CRAWLER_CONFIG.allowedReadOnlyPostPatterns.some((pat) =>
      lower.includes(pat.toLowerCase())
    );
  };

  const routeInterceptor = async (route: Route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    const url = req.url();
    const lower = url.toLowerCase();

    if (lower.includes('/logout') || lower.includes('/sign-out')) {
      blockedMutationsCount++;
      await route.abort('blockedbyclient');
      return;
    }

    if (MUTATING_METHODS.has(method)) {
      if (method === 'POST' && isAllowedReadOnlyPost(url)) {
        await route.continue();
        return;
      }
      blockedMutationsCount++;
      await route.abort('blockedbyclient');
      return;
    }

    await route.continue();
  };

  const onResponse = (res: Response) => {
    const req: Request = res.request();
    if (!['fetch', 'xhr'].includes(req.resourceType())) return;
    const status = res.status();
    if (status === 429) last429At = Date.now();
    currentApis.push({
      method: req.method().toUpperCase(),
      endpoint: scrubPiiAndSecrets(req.url().split('?')[0]),
      status,
    });
  };

  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() !== 'error') return;
    const text = scrubPiiAndSecrets(msg.text().slice(0, 260));
    if (text.includes('ERR_BLOCKED_BY_CLIENT')) {
      blockedSocketConsoleCount++;
      return;
    }
    currentConsoleErrors.push(text);
  };

  await page.route('**/*', routeInterceptor);
  page.on('response', onResponse);
  page.on('console', onConsole);

  const rawIssues: DetectedIssue[] = [];
  const scannedRoutePaths: string[] = [];
  let aborted = false;

  const emitProgress = (ev: ScanProgressEvent) => {
    callbacks?.onProgress?.(ev);
  };

  emitProgress({
    type: 'start',
    currentIndex: 0,
    totalRoutes: targetRoutes.length,
    issuesFoundSoFar: 0,
    message: `Bat dau quet Read-Only ${targetRoutes.length} trang (${options.viewportMode})`,
    timestamp: new Date().toISOString(),
  });

  try {
    for (let i = 0; i < targetRoutes.length; i++) {
      if (callbacks?.signal?.aborted) {
        aborted = true;
        break;
      }

      const item = targetRoutes[i];
      currentApis = [];
      currentConsoleErrors = [];

      if (Date.now() - last429At < 5000) {
        await page.waitForTimeout(SCAN_THRESHOLDS.rateLimitCooldownMs);
      }

      if (options.viewportMode === 'mobile-only') {
        await applyViewport(page, '375x812');
      } else {
        await applyViewport(page, '1440x900');
      }

      const startMs = Date.now();
      const targetUrl = `${SERVER_CONFIG.baseUrl}${item.path}`;
      const curUrl = page.url();
      let usedSpaNav = false;

      if (!options.coldLoadMode && curUrl.startsWith(SERVER_CONFIG.baseUrl)) {
        const curPath = new URL(curUrl).pathname;
        if (curPath !== item.path) {
          const beforeText = await page
            .evaluate(() => (document.querySelector('main')?.innerText || '').slice(0, 100))
            .catch(() => '');
          await page.evaluate((nextPath: string) => {
            window.history.pushState({}, '', nextPath);
            window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
          }, item.path);
          await page.waitForTimeout(SCAN_THRESHOLDS.spaDelayMs);
          const afterText = await page
            .evaluate(() => (document.querySelector('main')?.innerText || '').slice(0, 100))
            .catch(() => '');
          const afterPath = new URL(page.url()).pathname;
          if (afterPath === item.path && afterText !== beforeText && afterText.length > 0) {
            usedSpaNav = true;
          }
        }
      }

      if (!usedSpaNav) {
        await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: SCAN_THRESHOLDS.navTimeoutMs,
        });
        await page.waitForTimeout(
          options.coldLoadMode ? SCAN_THRESHOLDS.coldLoadDelayMs : 950
        );
      }

      const loadDurationMs = Date.now() - startMs;
      const finalUrl = page.url();
      if (finalUrl.includes('/login') || finalUrl.includes('/sign-in')) {
        throw new Error(
          `Phien dang nhap da het han (chuyen huong toi ${finalUrl}). Hay dang nhap lai tren Chrome 9222.`
        );
      }

      scannedRoutePaths.push(item.path);
      const primaryViewport: '1440x900' | '375x812' =
        options.viewportMode === 'mobile-only' ? '375x812' : '1440x900';
      const primaryDom = await inspectPageDomInline(page);

      // Evaluate Desktop/Primary Rules
      if (enabledRules.has('OTA_SYNC_500') && primaryDom.channexErrorVisible) {
        const shot = await captureAnnotatedScreenshot(
          page,
          item.id,
          'OTA_SYNC_500',
          primaryViewport,
          primaryDom.channexBox ? [primaryDom.channexBox] : []
        );
        rawIssues.push({
          ruleId: 'OTA_SYNC_500',
          scopeKey: `ROUTE:${item.path}:OTA_SYNC_500`,
          severity: 'P0',
          title: RULES_CONFIG.OTA_SYNC_500.title,
          summary: `Loi Channex API (500) tren ${item.path}`,
          detail: 'Phat hien card Channex.io (Hub OTA) bao Loi dong bo hoac Channex API error (500).',
          suggestedFix: RULES_CONFIG.OTA_SYNC_500.suggestedFix,
          module: item.module,
          affectedRoutes: [item.path],
          affectedCount: 1,
          viewport: primaryViewport,
          selectorOrApi: "getByText(/Channex API error \\(500\\)/i)",
          screenshotFile: shot?.file || null,
          screenshotBase64: shot?.base64 || null,
        });
      }

      if (enabledRules.has('RAW_I18N_KEY') && primaryDom.rawI18nHits.length > 0) {
        const shot = await captureAnnotatedScreenshot(
          page,
          item.id,
          'RAW_I18N_KEY',
          primaryViewport,
          primaryDom.i18nBoxes
        );
        rawIssues.push({
          ruleId: 'RAW_I18N_KEY',
          scopeKey: `ROUTE:${item.path}:RAW_I18N_KEY`,
          severity: 'P0',
          title: RULES_CONFIG.RAW_I18N_KEY.title,
          summary: `Lo khoa dich ${primaryDom.rawI18nHits.join(', ')} tren ${item.path}`,
          detail: `Chuoi chua dich xuat hien truc tiep tren UI: ${primaryDom.rawI18nHits.join(', ')}`,
          suggestedFix: RULES_CONFIG.RAW_I18N_KEY.suggestedFix,
          module: item.module,
          affectedRoutes: [item.path],
          affectedCount: 1,
          viewport: primaryViewport,
          selectorOrApi: primaryDom.rawI18nHits[0],
          screenshotFile: shot?.file || null,
          screenshotBase64: shot?.base64 || null,
        });
      }

      if (enabledRules.has('API_HTTP_AND_CORS_429')) {
        const err5xx = currentApis.filter((a) => a.status >= 500);
        const err4xx = currentApis.filter((a) => a.status >= 400 && a.status < 500);
        const corsOrNetErr = currentConsoleErrors.filter(
          (e) => e.includes('CORS') || e.includes('429') || e.includes('500')
        );
        if (err5xx.length > 0) {
          rawIssues.push({
            ruleId: 'API_HTTP_AND_CORS_429',
            scopeKey: `ROUTE:${item.path}:API_5XX`,
            severity: 'P0',
            title: 'API tra ve ma loi 5xx',
            summary: `${item.path}: ${err5xx.length} API 5xx`,
            detail: err5xx.map((a) => `${a.method} ${a.endpoint} [${a.status}]`).join(' | '),
            suggestedFix: RULES_CONFIG.API_HTTP_AND_CORS_429.suggestedFix,
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: err5xx[0].endpoint,
            screenshotFile: null,
            screenshotBase64: null,
          });
        } else if (
          err4xx.length > 0 ||
          corsOrNetErr.length > 0 ||
          primaryDom.networkErrorToastVisible
        ) {
          rawIssues.push({
            ruleId: 'API_HTTP_AND_CORS_429',
            scopeKey: `ROUTE:${item.path}:API_4XX_CORS`,
            severity: 'P1',
            title: RULES_CONFIG.API_HTTP_AND_CORS_429.title,
            summary: `${item.path}: Phat hien loi 4xx/429 hoac CORS/Network Error`,
            detail: [
              ...err4xx.map((a) => `${a.method} ${a.endpoint} [${a.status}]`),
              ...corsOrNetErr,
              primaryDom.networkErrorToastVisible ? 'UI toast: ThrottlerException / Network Error' : '',
            ]
              .filter(Boolean)
              .join(' | ')
              .slice(0, 600),
            suggestedFix: RULES_CONFIG.API_HTTP_AND_CORS_429.suggestedFix,
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: err4xx[0]?.endpoint || 'API / CORS',
            screenshotFile: null,
            screenshotBase64: null,
          });
        }
      }

      if (enabledRules.has('SCHEMA_REGRESSION')) {
        const baseline = schemaMap.get(item.path);
        if (baseline) {
          const missingItems: string[] = [];
          for (const h of baseline.headings) {
            if (!primaryDom.headings.some((dh) => dh.includes(h))) {
              missingItems.push(`heading:${h}`);
            }
          }
          for (const t of baseline.tabs) {
            if (!primaryDom.tabs.some((dt) => dt.includes(t.label))) {
              missingItems.push(`tab:${t.label}`);
            }
          }
          if (primaryDom.tableColumns.length > 0 && baseline.tables.length > 0) {
            for (const col of baseline.tables[0].columns.slice(0, 4)) {
              if (!primaryDom.tableColumns.some((dc) => dc.includes(col))) {
                missingItems.push(`col:${col}`);
              }
            }
          }
          if (missingItems.length > 0) {
            rawIssues.push({
              ruleId: 'SCHEMA_REGRESSION',
              scopeKey: `ROUTE:${item.path}:SCHEMA_REGRESSION`,
              severity: item.risk === 'CRITICAL' ? 'P0' : 'P1',
              title: RULES_CONFIG.SCHEMA_REGRESSION.title,
              summary: `${item.path} thieu ${missingItems.length} phan tu so voi baseline`,
              detail: `Phan tu baseline khong thay khi quet lai: ${missingItems.join(', ')}`,
              suggestedFix: RULES_CONFIG.SCHEMA_REGRESSION.suggestedFix,
              module: item.module,
              affectedRoutes: [item.path],
              affectedCount: 1,
              viewport: primaryViewport,
              selectorOrApi: missingItems[0],
              screenshotFile: null,
              screenshotBase64: null,
            });
          }
        }
      }

      if (enabledRules.has('GLOBAL_HEADER_OVERLAP') && primaryDom.headerOverlaps.length > 0) {
        const shot = await captureAnnotatedScreenshot(
          page,
          item.id,
          'GLOBAL_HEADER_OVERLAP',
          primaryViewport,
          primaryDom.headerOverlapBoxes
        );
        rawIssues.push({
          ruleId: 'GLOBAL_HEADER_OVERLAP',
          scopeKey: 'MASTER:GLOBAL_HEADER_OVERLAP',
          severity: 'P1',
          title: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.title,
          summary: 'Chong lan thanh TopBar',
          detail: primaryDom.headerOverlaps.slice(0, 2).join('; '),
          suggestedFix: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.suggestedFix,
          module: 'global',
          affectedRoutes: [item.path],
          affectedCount: 1,
          viewport: primaryViewport,
          selectorOrApi: "header .ant-select <-> getByRole('button', { name: 'Sổ tay' })",
          screenshotFile: shot?.file || null,
          screenshotBase64: shot?.base64 || null,
        });
      }

      if (
        enabledRules.has('HYDRATION_WATERFALL_SLOW') &&
        (loadDurationMs >= SCAN_THRESHOLDS.hydrationSlowMs || primaryDom.rawPropertyIdVisible)
      ) {
        rawIssues.push({
          ruleId: 'HYDRATION_WATERFALL_SLOW',
          scopeKey: 'MASTER:HYDRATION_WATERFALL_SLOW',
          severity: 'P1',
          title: RULES_CONFIG.HYDRATION_WATERFALL_SLOW.title,
          summary: 'Tai trang cham hoac lo ID tho',
          detail: `${item.path}: ${loadDurationMs}ms${primaryDom.rawPropertyIdVisible ? ', topbar hien ID tho' : ''}`,
          suggestedFix: RULES_CONFIG.HYDRATION_WATERFALL_SLOW.suggestedFix,
          module: 'global',
          affectedRoutes: [item.path],
          affectedCount: 1,
          viewport: primaryViewport,
          selectorOrApi: 'header .ant-select-selection-item',
          screenshotFile: null,
          screenshotBase64: null,
        });
      }

      if (
        enabledRules.has('DOM_BLOAT_AND_HIGH_HEAP') &&
        (primaryDom.totalButtons > SCAN_THRESHOLDS.buttonBloatCount ||
          (primaryDom.heapMB !== null && primaryDom.heapMB > SCAN_THRESHOLDS.heapHighMB))
      ) {
        rawIssues.push({
          ruleId: 'DOM_BLOAT_AND_HIGH_HEAP',
          scopeKey: `ROUTE:${item.path}:DOM_BLOAT_AND_HIGH_HEAP`,
          severity: 'P1',
          title: RULES_CONFIG.DOM_BLOAT_AND_HIGH_HEAP.title,
          summary: `${item.path}: ${primaryDom.totalButtons} buttons, Heap ${primaryDom.heapMB ?? 'N/A'} MB`,
          detail: `DOM dung ${primaryDom.totalButtons} button, JS Heap ${primaryDom.heapMB ?? 'N/A'} MB.`,
          suggestedFix: RULES_CONFIG.DOM_BLOAT_AND_HIGH_HEAP.suggestedFix,
          module: item.module,
          affectedRoutes: [item.path],
          affectedCount: 1,
          viewport: primaryViewport,
          selectorOrApi: 'button, [role="button"]',
          screenshotFile: null,
          screenshotBase64: null,
        });
      }

      if (enabledRules.has('MEDIA_BROKEN_OR_UNOPTIMIZED')) {
        if (primaryDom.brokenImages > 0) {
          const shot = await captureAnnotatedScreenshot(
            page,
            item.id,
            'MEDIA_BROKEN_OR_UNOPTIMIZED',
            primaryViewport,
            primaryDom.brokenImageBoxes
          );
          rawIssues.push({
            ruleId: 'MEDIA_BROKEN_OR_UNOPTIMIZED',
            scopeKey: `ROUTE:${item.path}:BROKEN_IMG`,
            severity: 'P1',
            title: 'Anh bi vo (naturalWidth === 0)',
            summary: `${item.path}: ${primaryDom.brokenImages} anh bi vo`,
            detail: `Phat hien ${primaryDom.brokenImages}/${primaryDom.totalImages} the <img> khong tai duoc.`,
            suggestedFix: RULES_CONFIG.MEDIA_BROKEN_OR_UNOPTIMIZED.suggestedFix,
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: 'img',
            screenshotFile: shot?.file || null,
            screenshotBase64: shot?.base64 || null,
          });
        } else if (primaryDom.unlazyImageCount > 3 || primaryDom.distortedImageCount > 0) {
          rawIssues.push({
            ruleId: 'MEDIA_BROKEN_OR_UNOPTIMIZED',
            scopeKey: `ROUTE:${item.path}:MEDIA_OPT`,
            severity: 'P2',
            title: 'Anh thieu loading="lazy" hoac sai ti le khung hinh',
            summary: `${item.path}: ${primaryDom.unlazyImageCount} anh thieu lazy, ${primaryDom.distortedImageCount} anh meo ti le`,
            detail: `Trang co ${primaryDom.totalImages} anh: ${primaryDom.unlazyImageCount} anh duoi fold thieu loading="lazy", ${primaryDom.distortedImageCount} anh lech ti le khung.`,
            suggestedFix: RULES_CONFIG.MEDIA_BROKEN_OR_UNOPTIMIZED.suggestedFix,
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: 'img',
            screenshotFile: null,
            screenshotBase64: null,
          });
        }
      }

      if (enabledRules.has('SECURITY_UX_HYGIENE')) {
        if (primaryDom.hasPasswordRevealOrBackup) {
          rawIssues.push({
            ruleId: 'SECURITY_UX_HYGIENE',
            scopeKey: `ROUTE:${item.path}:SENSITIVE_UI`,
            severity: 'P1',
            title: 'Nut hien mat khau / xuat du lieu nhay cam tren giao dien van hanh',
            summary: `${item.path} lo dieu khien mat khau / Export Backup`,
            detail: `Phat hien nut Hien mat khau / Hien thi / Export Backup tren ${item.path}.`,
            suggestedFix: RULES_CONFIG.SECURITY_UX_HYGIENE.suggestedFix,
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: "getByRole('button', { name: /Hiện mật khẩu|Hiển thị|Export Backup/ })",
            screenshotFile: null,
            screenshotBase64: null,
          });
        }
        if (primaryDom.headings.length === 0) {
          rawIssues.push({
            ruleId: 'SECURITY_UX_HYGIENE',
            scopeKey: 'MASTER:MISSING_HEADINGS',
            severity: 'P2',
            title: 'Trang thieu the Heading ngu nghia (h1/h2/h3)',
            summary: 'Thieu the Heading tren nhieu trang',
            detail: `${item.path} khong co the h1/h2/h3.`,
            suggestedFix: RULES_CONFIG.SECURITY_UX_HYGIENE.suggestedFix,
            module: 'global',
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: 'h1, h2, h3',
            screenshotFile: null,
            screenshotBase64: null,
          });
        }
        if (primaryDom.roomMapAllMaintenance) {
          rawIssues.push({
            ruleId: 'SECURITY_UX_HYGIENE',
            scopeKey: 'ROUTE:/room-map:ALL_MAINTENANCE',
            severity: 'P2',
            title: 'Toan bo 27/27 phong dang o trang thai Bao tri thieu banner canh bao',
            summary: '/room-map hien thi 27/27 phong Bao tri',
            detail: 'Tat ca phong cua chi nhanh mac dinh dang Bao tri 27/27.',
            suggestedFix: 'Them banner canh bao khi toan bo phong chi nhanh dang dong/bao tri.',
            module: item.module,
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: primaryViewport,
            selectorOrApi: "getByRole('button', { name: 'Bảo trì 27' })",
            screenshotFile: null,
            screenshotBase64: null,
          });
        }
      }

      // Mobile 375x812 inspection when viewportMode is 'both' or 'mobile-only'
      if (options.viewportMode !== 'desktop-only') {
        let mobileDom = primaryDom;
        if (options.viewportMode === 'both') {
          await applyViewport(page, '375x812');
          await page.waitForTimeout(160);
          mobileDom = await inspectPageDomInline(page);
        }

        if (
          enabledRules.has('MOBILE_375_SIDEBAR_AND_TABLE') &&
          (mobileDom.sidebarWidthPx >= SCAN_THRESHOLDS.mobileSidebarMaxPx ||
            mobileDom.innerTableOverflowPx > 4)
        ) {
          const boxes: BoundingHighlightBox[] = [];
          if (mobileDom.sidebarBox) boxes.push(mobileDom.sidebarBox);
          boxes.push(...mobileDom.tableOverflowBoxes);

          const shot = await captureAnnotatedScreenshot(
            page,
            item.id,
            'MOBILE_375_SIDEBAR_AND_TABLE',
            '375x812',
            boxes
          );
          rawIssues.push({
            ruleId: 'MOBILE_375_SIDEBAR_AND_TABLE',
            scopeKey: 'MASTER:MOBILE_375_SIDEBAR_AND_TABLE',
            severity: 'P1',
            title: RULES_CONFIG.MOBILE_375_SIDEBAR_AND_TABLE.title,
            summary: 'Sidebar khong thu gon / tran bang tren 375x812',
            detail: `${item.path}: sidebar=${mobileDom.sidebarWidthPx}px, tableOverflow=${mobileDom.innerTableOverflowPx}px`,
            suggestedFix: RULES_CONFIG.MOBILE_375_SIDEBAR_AND_TABLE.suggestedFix,
            module: 'global',
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: '375x812',
            selectorOrApi: 'aside.ant-layout-sider, main .ant-table-content',
            screenshotFile: shot?.file || null,
            screenshotBase64: shot?.base64 || null,
          });
        }

        if (enabledRules.has('GLOBAL_HEADER_OVERLAP') && mobileDom.headerOverlaps.length > 0) {
          const shot = await captureAnnotatedScreenshot(
            page,
            item.id,
            'GLOBAL_HEADER_OVERLAP',
            '375x812',
            mobileDom.headerOverlapBoxes
          );
          rawIssues.push({
            ruleId: 'GLOBAL_HEADER_OVERLAP',
            scopeKey: 'MASTER:GLOBAL_HEADER_OVERLAP',
            severity: 'P1',
            title: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.title,
            summary: 'Chong lan TopBar tren Mobile 375x812',
            detail: mobileDom.headerOverlaps.slice(0, 2).join('; '),
            suggestedFix: RULES_CONFIG.GLOBAL_HEADER_OVERLAP.suggestedFix,
            module: 'global',
            affectedRoutes: [item.path],
            affectedCount: 1,
            viewport: '375x812',
            selectorOrApi: 'header .ant-select, header button',
            screenshotFile: shot?.file || null,
            screenshotBase64: shot?.base64 || null,
          });
        }

        if (options.viewportMode === 'both') {
          await applyViewport(page, '1440x900');
        }
      }

      emitProgress({
        type: 'progress',
        currentIndex: i + 1,
        totalRoutes: targetRoutes.length,
        routeId: item.id,
        routePath: item.path,
        moduleId: item.module,
        issuesFoundSoFar: rawIssues.length,
        message: `[${i + 1}/${targetRoutes.length}] Da quet ${item.path} (${loadDurationMs}ms)`,
        timestamp: new Date().toISOString(),
      });
    }
  } finally {
    page.off('response', onResponse);
    page.off('console', onConsole);
    await page.unroute('**/*', routeInterceptor).catch(() => {});
    await applyViewport(page, '1440x900').catch(() => {});
    await page.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  return {
    issues: deduplicateIssues(rawIssues),
    scannedRoutePaths,
    enabledRuleIds: Array.from(enabledRules),
    blockedMutationsCount,
    blockedSocketConsoleCount,
    aborted,
  };
}
