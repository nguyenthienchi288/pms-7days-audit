import { ModuleId } from '../../scripts/pms-routes.config';

export type Severity = 'P0' | 'P1' | 'P2';
export type BugStatus = 'NEW' | 'OPEN' | 'REOPENED' | 'FIXED';
export type ViewportMode = 'both' | 'desktop-only' | 'mobile-only';
export type WebhookProvider = 'lark' | 'telegram' | 'discord' | 'generic';

export type RuleId =
  | 'OTA_SYNC_500'
  | 'RAW_I18N_KEY'
  | 'API_HTTP_AND_CORS_429'
  | 'SCHEMA_REGRESSION'
  | 'GLOBAL_HEADER_OVERLAP'
  | 'MOBILE_375_SIDEBAR_AND_TABLE'
  | 'HYDRATION_WATERFALL_SLOW'
  | 'DOM_BLOAT_AND_HIGH_HEAP'
  | 'MEDIA_BROKEN_OR_UNOPTIMIZED'
  | 'SECURITY_UX_HYGIENE';

export interface RuleConfigItem {
  id: RuleId;
  enabled: boolean;
  defaultSeverity: Severity;
  dedupMode: 'master' | 'per-route';
  title: string;
  description: string;
  suggestedFix: string;
}

export interface ScanOptions {
  scope: 'all' | 'modules' | 'routes' | 'reverify-open';
  moduleIds?: ModuleId[];
  routeIds?: string[];
  viewportMode: ViewportMode;
  coldLoadMode: boolean;
  enabledRules?: Partial<Record<RuleId, boolean>>;
}

export interface ScanProgressEvent {
  type: 'start' | 'progress' | 'complete' | 'stopped' | 'error';
  currentIndex: number;
  totalRoutes: number;
  routeId?: string;
  routePath?: string;
  moduleId?: string;
  issuesFoundSoFar: number;
  message: string;
  timestamp: string;
}

export interface BoundingHighlightBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

export interface DetectedIssue {
  ruleId: RuleId;
  scopeKey: string;
  severity: Severity;
  title: string;
  summary: string;
  detail: string;
  suggestedFix: string;
  module: ModuleId | 'global';
  affectedRoutes: string[];
  affectedCount: number;
  viewport: '1440x900' | '375x812' | 'both';
  selectorOrApi: string;
  screenshotFile: string | null;
  screenshotBase64: string | null;
}

export interface BugTicket extends DetectedIssue {
  fingerprint: string;
  status: BugStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  fixedAt: string | null;
  seenCount: number;
  devTicketText: string;
}

export interface RunSummaryStats {
  totalTickets: number;
  activeTickets: number;
  bySeverity: Record<Severity, number>;
  byStatus: Record<BugStatus, number>;
  routesScanned: number;
  blockedMutationsCount: number;
  blockedSocketConsoleCount: number;
}

export interface ScanRunReport {
  runId: string;
  sourceMode: 'live-cdp' | 'offline-baseline';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  viewportMode: ViewportMode;
  coldLoadMode: boolean;
  readOnlyVerified: true;
  scannedRoutePaths: string[];
  enabledRuleIds: RuleId[];
  stats: RunSummaryStats;
  tickets: BugTicket[];
  summaryReportText: string;
}

export interface BugLedger {
  updatedAt: string;
  lastRunId: string;
  ticketsByFingerprint: Record<string, BugTicket>;
}

export interface WebhookConfig {
  provider: WebhookProvider;
  webhookUrl: string;
  telegramChatId?: string;
  minSeverity: Severity;
  includeFixed: boolean;
  updatedAt?: string;
}

export const SERVER_CONFIG = {
  host: '127.0.0.1',
  port: Number(process.env.QA_PORT || 4400),
  cdpEndpoint: process.env.PMS_CDP_ENDPOINT || 'http://127.0.0.1:9222',
  baseUrl: process.env.PMS_BASE_URL || 'https://pms.hotel7days.com',
  reportsDir: 'qa-reports',
  screenshotsDir: 'qa-reports/screenshots',
  latestRunFile: 'latest-run.json',
  ledgerFile: 'bug-ledger.json',
  webhookConfigFile: 'local-webhook.config.json',
  exportHtmlFile: 'dev-bug-report-latest.html',
  exportCsvFile: 'dev-bug-report-latest.csv',
  exportMdFile: 'dev-bug-report-latest.md',
  schemaPath: 'ai-handoff/02-pms-43-routes-schema.json',
  auditDocPath: 'docs/pms-system-audit-43-routes.md',
} as const;

export const SCAN_THRESHOLDS = {
  spaDelayMs: 650,
  coldLoadDelayMs: 2200,
  hydrationSlowMs: 3500,
  buttonBloatCount: 250,
  heapHighMB: 120,
  mobileSidebarMaxPx: 64,
  rateLimitCooldownMs: 3500,
  annotationDurationMs: 50,
  screenshotQuality: 75,
  navTimeoutMs: 25000,
  cdpCheckTimeoutMs: 1200,
} as const;

export const RULES_CONFIG: Record<RuleId, RuleConfigItem> = {
  OTA_SYNC_500: {
    id: 'OTA_SYNC_500',
    enabled: true,
    defaultSeverity: 'P0',
    dedupMode: 'per-route',
    title: 'Loi dong bo OTA / Channex API 500',
    description:
      'Phat hien thong bao loi Channex API (500), badge Loi dong bo hoac API kenh ban OTA tra ma 5xx.',
    suggestedFix:
      'Kiem tra log backend endpoint /channel-manager/connections, xu ly ma loi tra ve tu Channex va them co che retry an toan.',
  },
  RAW_I18N_KEY: {
    id: 'RAW_I18N_KEY',
    enabled: true,
    defaultSeverity: 'P0',
    dedupMode: 'per-route',
    title: 'Lo chuoi khoa dich i18n chua render tren UI',
    description:
      'Phat hien chuoi template dang {t(\'...\')} hoac khoa dich tho hien thi truc tiep tren nut bam, nhan hoac noi dung trang.',
    suggestedFix:
      'Kiem tra cu phap JSX/template tai component tuong ung va bo sung du khoa dich trong file ngon ngu i18n.',
  },
  API_HTTP_AND_CORS_429: {
    id: 'API_HTTP_AND_CORS_429',
    enabled: true,
    defaultSeverity: 'P0',
    dedupMode: 'per-route',
    title: 'Loi API HTTP 4xx/5xx, CORS hoac ThrottlerException 429',
    description:
      'Phat hien API tra ve 5xx (P0), 4xx/429 ThrottlerException (P1), loi CORS hoac toast Network Error tren giao dien.',
    suggestedFix:
      'Bo sung header Access-Control-Allow-Origin cho ca response loi 429, an chi tiet framework ThrottlerException va xu ly fallback UI.',
  },
  SCHEMA_REGRESSION: {
    id: 'SCHEMA_REGRESSION',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'per-route',
    title: 'Sai lech cau truc giao dien so voi baseline 43 routes',
    description:
      'Doi chieu truc tiep voi 02-pms-43-routes-schema.json de phat hien mat heading, tab, nut nghiep vu chinh hoac cot bang.',
    suggestedFix:
      'Kiem tra lai commit gan nhat cua component/route bi thieu phan tu DOM hoac cap nhat lai quyen truy cap neu co thay doi RBAC.',
  },
  GLOBAL_HEADER_OVERLAP: {
    id: 'GLOBAL_HEADER_OVERLAP',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'master',
    title: 'Chong lan thanh TopBar giua o chon khach san va nut chuc nang',
    description:
      'Do getBoundingClientRect() giua cac nut/select trong <header> phat hien va cham > 4px o 1440x900 hoac 375x812.',
    suggestedFix:
      'Gioi han max-width, min-width: 0 va text-overflow: ellipsis cho .ant-select chon khach san tren TopBar o ca Desktop va Mobile.',
  },
  MOBILE_375_SIDEBAR_AND_TABLE: {
    id: 'MOBILE_375_SIDEBAR_AND_TABLE',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'master',
    title: 'Vo bo cuc Mobile 375x812 (Sidebar khong thu gon / tran bang)',
    description:
      'Tren khung nhin 375x812, thanh sidebar trai van chiem >= 64px lam hep vung noi dung va gay tran ngang cuc bo trong bang du lieu.',
    suggestedFix:
      'Chuyen sidebar sang drawer an duoi breakpoint < 768px va bo sung card-list view cho cac bang nhieu cot tren mobile.',
  },
  HYDRATION_WATERFALL_SLOW: {
    id: 'HYDRATION_WATERFALL_SLOW',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'master',
    title: 'Tai trang cham (> 3500ms) / o chon khach san lo ID tho',
    description:
      'Trang nap qua nguong 3500ms hoac dropdown khach san chi hien ID so tho trong luc cho chuoi API nen.',
    suggestedFix:
      'Gop/cache 8 API bootstrap vao Context cap Layout hoac endpoint /bootstrap de giam thoi gian hien thi duoi 1500ms.',
  },
  DOM_BLOAT_AND_HIGH_HEAP: {
    id: 'DOM_BLOAT_AND_HIGH_HEAP',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'per-route',
    title: 'Mat do DOM nut bam cao (> 250) hoac JS Heap vuot nguong (> 120 MB)',
    description:
      'Trang dung qua nhieu button dong thoi hoac chiem JS Heap cao, de gay giat lag va ro ri bo nho khi le tan treo tab 24/7.',
    suggestedFix:
      'Ap dung virtual scroll cho luoi lich/danh sach lon va don dep listener/cache khi unmount route.',
  },
  MEDIA_BROKEN_OR_UNOPTIMIZED: {
    id: 'MEDIA_BROKEN_OR_UNOPTIMIZED',
    enabled: true,
    defaultSeverity: 'P1',
    dedupMode: 'per-route',
    title: 'Anh bi vo (naturalWidth === 0), sai ti le hoac thieu lazy-load',
    description:
      'Phat hien the <img> khong tai duoc (P1) hoac anh thieu loading="lazy" / meo ti le khung hinh (P2).',
    suggestedFix:
      'Kiem tra URL CDN/anh mac dinh fallback, gan loading="lazy" cho danh sach anh va giu khung ti le 16:9 dong nhat.',
  },
  SECURITY_UX_HYGIENE: {
    id: 'SECURITY_UX_HYGIENE',
    enabled: true,
    defaultSeverity: 'P2',
    dedupMode: 'per-route',
    title: 'Rui ro van hanh, lo mat khau tren UI hoac thieu the Heading',
    description:
      'Canh bao nut Hien mat khau/Export Backup tren trang van hanh (P1), trang thieu h1/h2/h3 (P2) hoac bao tri 100% khong co canh bao.',
    suggestedFix:
      'Yeu cau xac thuc lai hoac gioi han quyen admin cho nut xem mat khau/backup; bo sung the <h1> ngu nghia cho moi trang.',
  },
};

export const UI_TEXT = {
  appTitle: '7 Days PMS QA Bug Center',
  appSubtitle:
    'He thong quet loi tu dong Read-Only qua Chrome CDP 9222, doi soat vong doi loi va xuat phieu cho Developer',
  badges: {
    readOnly: '[READ_ONLY_MODE=true]',
    offlineReady: '[OFFLINE_BASELINE]',
  },
  kpiLabels: {
    totalActive: 'Loi dang mo (Active)',
    p0Critical: 'Muc do P0 (Khan cap)',
    newOrReopened: 'Moi / Tai phat',
    fixedCount: 'Da sua (FIXED)',
  },
  controls: {
    scanAllBtn: 'Quet toan bo 43 trang',
    scanModuleBtn: 'Quet theo phan he',
    reverifyBtn: 'Kiem tra lai cac trang dang co loi',
    stopScanBtn: 'Dung quet an toan',
    copySummaryBtn: 'Copy Bao cao Tong hop',
    exportHtmlBtn: 'Tai Bao cao HTML (Co anh)',
    exportCsvBtn: 'Tai Excel CSV (UTF-8 BOM)',
    sendWebhookBtn: 'Gui Webhook cho Dev',
    testWebhookBtn: 'Test ket noi Webhook',
    saveWebhookBtn: 'Luu cau hinh Webhook',
  },
  csvHeaders: [
    'Fingerprint',
    'Trang thai',
    'Muc do',
    'Ma luat',
    'Phan he',
    'Khung nhin',
    'So route anh huong',
    'Danh sach route',
    'Tieu de loi',
    'Mo ta chi tiet',
    'Selector / API',
    'De xuat sua',
    'Lan dau thay',
    'Lan cuoi thay',
    'Thoi diem FIXED',
  ],
} as const;

export const TICKET_TEMPLATES = {
  devTicketHeader: '[{{severity}}] [{{status}}] [{{ruleId}}] {{title}}',
  devTicketBody: [
    '[{{severity}}] [{{status}}] [{{ruleId}}] {{title}}',
    'Phan he: {{module}} | Khung nhin: {{viewport}} | So trang anh huong: {{affectedCount}}',
    'Route: {{affectedRoutes}}',
    'Selector / API: {{selectorOrApi}}',
    'Chi tiet: {{detail}}',
    'De xuat sua: {{suggestedFix}}',
    'Fingerprint: {{fingerprint}} | Lan dau: {{firstSeenAt}} | Lan cuoi: {{lastSeenAt}}',
  ].join('\n'),
  summaryHeader: '7 DAYS PMS - BAO CAO QUET LOI QA ({{runId}})',
} as const;

export const DEFAULT_WEBHOOK_CONFIG: WebhookConfig = {
  provider: 'lark',
  webhookUrl: '',
  telegramChatId: '',
  minSeverity: 'P1',
  includeFixed: true,
};

export function scrubPiiAndSecrets(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g,
      '[JWT_REDACTED]'
    )
    .replace(
      /\b(password|portalPassword|imapPassword|secret|apiKey|token)\s*[:=]\s*(['"])(?!\[REDACTED\])[^'"]{3,}\2/gi,
      '$1: "[REDACTED]"'
    )
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL]')
    .replace(/\b(?:0|\+84)[0-9]{8,10}\b/g, '[PHONE]')
    .replace(/\b[0-9]{9,12}\b/g, '[ID_NUMBER]')
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      ':uuid'
    )
    .replace(
      /\b[A-Z]{2}\s+[A-Z\u00C0-\u1EF9][a-z\u00C0-\u1EF9]+(?:\s+[A-Z\u00C0-\u1EF9][a-z\u00C0-\u1EF9]+){1,4}\s+(Super Admin|Admin|Manager|Staff|Receptionist)\b/g,
      '[USER_PROFILE_BUTTON] ($1)'
    );
}

export function scrubObjectDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return scrubPiiAndSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubObjectDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubObjectDeep(v);
    }
    return out as T;
  }
  return value;
}
