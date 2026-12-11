import * as fs from 'fs';
import * as path from 'path';
import { PMS_CRAWLER_CONFIG, PMS_ROUTES, PmsRouteItem } from './pms-routes.config';

interface RawDomButton {
  label: string;
  testId?: string;
  visible: boolean;
}

interface RawFormControl {
  tag: string;
  type?: string;
  name?: string;
  placeholder?: string;
  visible: boolean;
}

interface RawTable {
  tableIndex: number;
  columns: string[];
}

interface RawApi {
  method: string;
  endpoint: string;
  status: number;
}

interface RawRouteDetail {
  id: string;
  module: string;
  risk: string;
  requestedPath: string;
  finalPath: string;
  redirected: boolean;
  loadDurationMs: number;
  dom: {
    title: string;
    headings: string[];
    tabs: string[];
    tables: RawTable[];
    buttonCount: number;
    buttons: RawDomButton[];
    formControlCount: number;
    formControls: RawFormControl[];
    heapMB: number | null;
  };
  apis: RawApi[];
  failedApis: RawApi[];
  consoleErrors: string[];
  blockedMutations: string[];
}

interface SystemIndexRoute {
  id: string;
  path: string;
  module: string;
  risk: string;
  finalPath: string;
  redirected: boolean;
  loadDurationMs: number;
  heapMB: number | null;
  detailFile: string;
}

interface SystemIndexFile {
  generatedAt: string;
  totalCrawled: number;
  routes: SystemIndexRoute[];
}

interface LayoutObservation {
  viewport: string;
  testStatus: string;
  loadDurationMs: number | null;
  overflowPx: number | null;
  headerOverlaps: string[];
  rateLimit429Count: number;
}

const ROOT_DIR = process.cwd();
const HANDOFF_DIR = path.join(ROOT_DIR, 'ai-handoff');
const MD_OUT_PATH = path.join(HANDOFF_DIR, '01-pms-audit-and-test-baseline.md');
const JSON_OUT_PATH = path.join(HANDOFF_DIR, '02-pms-43-routes-schema.json');

const SHELL_THRESHOLD = 30;

function scrubText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g, '[JWT_REDACTED]')
    .replace(
      /\b(password|portalPassword|imapPassword|secret|apiKey|token)\s*[:=]\s*(['"])(?!\[REDACTED\])[^'"]{3,}\2/gi,
      '$1: "[REDACTED]"'
    )
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL]')
    .replace(/\b(?:0|\+84)[0-9]{8,10}\b/g, '[PHONE]')
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      ':uuid'
    )
    .replace(
      /\b[A-Z]{2}\s+[A-Z\u00C0-\u1EF9][a-z\u00C0-\u1EF9]+(?:\s+[A-Z\u00C0-\u1EF9][a-z\u00C0-\u1EF9]+){1,4}\s+(Super Admin|Admin|Manager|Staff|Receptionist)\b/g,
      '[USER_PROFILE_BUTTON] ($1)'
    );
}

function scrubDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return scrubText(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubDeep(v);
    }
    return out as T;
  }
  return value;
}

function normalizeEndpointUrl(rawUrl: string): string {
  const noQuery = rawUrl.split('?')[0];
  return scrubText(noQuery).replace(/\/[0-9]{6,}(?=\/|$)/g, '/:id');
}

function escapeQuote(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function buildButtonSelector(label: string, testId?: string): string {
  if (testId) return `getByTestId('${escapeQuote(testId)}')`;
  return `getByRole('button', { name: '${escapeQuote(label)}' })`;
}

function buildInputSelector(
  routePath: string,
  ctrl: { tag: string; type?: string; name?: string; placeholder?: string }
): { selector: string; unstableReactId: boolean } {
  const unstableReactId = Boolean(ctrl.name && /^_r_/.test(ctrl.name));
  if (routePath === '/admin/ota-agoda') {
    if (ctrl.name === 'portalPassword') {
      return { selector: `getByLabel('Mật khẩu Portal')`, unstableReactId };
    }
    if (ctrl.name === 'imapPassword') {
      return { selector: `getByLabel('Mật khẩu IMAP')`, unstableReactId };
    }
  }
  if (ctrl.placeholder) {
    return {
      selector: `getByPlaceholder('${escapeQuote(ctrl.placeholder)}')`,
      unstableReactId,
    };
  }
  if (ctrl.name && !unstableReactId) {
    return {
      selector: `locator('${ctrl.tag}[name="${escapeQuote(ctrl.name)}"]')`,
      unstableReactId,
    };
  }
  if (ctrl.type) {
    return {
      selector: `locator('${ctrl.tag}[type="${escapeQuote(ctrl.type)}"]')`,
      unstableReactId,
    };
  }
  return { selector: `locator('${ctrl.tag}')`, unstableReactId };
}

function buildWorkspaceTree(dir: string, prefix = '', depth = 0): string[] {
  const SKIP_DIRS = new Set(['node_modules', '.git', 'ai-handoff', 'playwright-report']);
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => !SKIP_DIRS.has(e.name))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  const lines: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isLast = i === entries.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const childPrefix = prefix + (isLast ? '    ' : '│   ');
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === 'modules' && dir.endsWith('cdp-artifacts')) {
        const mods = fs.readdirSync(fullPath);
        lines.push(`${prefix}${connector}cdp-artifacts/modules/ (${mods.length} module dirs, 43 .json + 43 .png)`);
        continue;
      }
      if (entry.name === 'test-results' && depth === 0) {
        const hasAuditJson = fs.existsSync(path.join(fullPath, 'pms-audit-results.json'));
        lines.push(
          `${prefix}${connector}test-results/${hasAuditJson ? ' (includes pms-audit-results.json)' : ''}`
        );
        continue;
      }
      lines.push(`${prefix}${connector}${entry.name}/`);
      lines.push(...buildWorkspaceTree(fullPath, childPrefix, depth + 1));
    } else {
      const sizeKB = (fs.statSync(fullPath).size / 1024).toFixed(1);
      lines.push(`${prefix}${connector}${entry.name} (${sizeKB} KB)`);
    }
  }
  return lines;
}

function countDelta(line: string, openChar: string, closeChar: string): number {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const prev = i > 0 ? line[i - 1] : '';
    if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') inDouble = !inDouble;
    else if (ch === '`' && !inSingle && !inDouble && prev !== '\\') inBacktick = !inBacktick;
    else if (!inSingle && !inDouble && !inBacktick) {
      if (ch === openChar) delta++;
      else if (ch === closeChar) delta--;
    }
  }
  return delta;
}

function extractExportedSafetyGuardApi(filePath: string): string[] {
  const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
  const items: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('export ')) continue;

    if (line.startsWith('export {')) {
      const buf = [line];
      while (!buf[buf.length - 1].includes(';') && i + 1 < lines.length) {
        buf.push(lines[++i]);
      }
      items.push(buf.join('\n').trim());
      continue;
    }

    if (line.startsWith('export interface ') || line.startsWith('export type ')) {
      const buf = [line];
      let braceDepth = countDelta(line, '{', '}');
      if (braceDepth > 0) {
        while (braceDepth > 0 && i + 1 < lines.length) {
          const nextLine = lines[++i];
          buf.push(nextLine);
          braceDepth += countDelta(nextLine, '{', '}');
        }
      } else {
        while (!buf[buf.length - 1].trim().endsWith(';') && i + 1 < lines.length) {
          buf.push(lines[++i]);
        }
      }
      items.push(buf.join('\n').trim());
      continue;
    }

    if (line.startsWith('export function ') || line.startsWith('export async function ')) {
      const buf: string[] = [];
      let parenDepth = 0;
      let sawOpenParen = false;
      for (; i < lines.length; i++) {
        const cur = lines[i];
        parenDepth += countDelta(cur, '(', ')');
        if (cur.includes('(')) sawOpenParen = true;
        if (sawOpenParen && parenDepth <= 0 && cur.trimEnd().endsWith('{')) {
          buf.push(cur.replace(/\s*\{\s*$/, ';'));
          break;
        }
        buf.push(cur);
      }
      // Skip function body braces
      let bodyDepth = 1;
      while (bodyDepth > 0 && i + 1 < lines.length) {
        bodyDepth += countDelta(lines[++i], '{', '}');
      }
      items.push(buf.join('\n').trim());
      continue;
    }

    if (line.startsWith('export class ')) {
      const buf = [line];
      let classDepth = countDelta(line, '{', '}');
      while (classDepth > 0 && i + 1 < lines.length) {
        const cur = lines[++i];
        const prevDepth = classDepth;
        classDepth += countDelta(cur, '{', '}');
        if (prevDepth === 1 && classDepth > 1 && cur.includes('(')) {
          buf.push(cur.replace(/\s*\{\s*$/, ';'));
        } else if (prevDepth === 1 && cur.trim().endsWith(';')) {
          buf.push(cur);
        } else if (classDepth === 0) {
          buf.push('}');
        }
      }
      items.push(buf.join('\n').trim());
      continue;
    }

    if (line.startsWith('export const ')) {
      if (line.includes('base.extend')) {
        items.push('export const test: TestType<PmsTestFixtures, PmsWorkerFixtures>;');
        let depth = countDelta(line, '{', '}') + countDelta(line, '(', ')');
        while (depth > 0 && i + 1 < lines.length) {
          const cur = lines[++i];
          depth += countDelta(cur, '{', '}') + countDelta(cur, '(', ')');
        }
        continue;
      }
      const buf = [line];
      while (!buf[buf.length - 1].trim().endsWith(';') && i + 1 < lines.length) {
        buf.push(lines[++i]);
      }
      items.push(buf.join('\n').trim());
    }
  }

  return items.map((s) => scrubText(s));
}

function parsePlaywrightResults(): {
  available: boolean;
  byRouteAndProject: Map<string, LayoutObservation>;
  projectSummary: Record<
    string,
    {
      passed: number;
      skipped: number;
      failed: number;
      overflowRoutesCount: number;
      headerOverlapRoutesCount: number;
      heapDelta: string | null;
    }
  >;
} {
  const resultsPath = path.join(ROOT_DIR, 'test-results', 'pms-audit-results.json');
  const byRouteAndProject = new Map<string, LayoutObservation>();
  const projectSummary: Record<
    string,
    {
      passed: number;
      skipped: number;
      failed: number;
      overflowRoutesCount: number;
      headerOverlapRoutesCount: number;
      heapDelta: string | null;
    }
  > = {};

  if (!fs.existsSync(resultsPath)) {
    return { available: false, byRouteAndProject, projectSummary };
  }

  const raw = JSON.parse(fs.readFileSync(resultsPath, 'utf-8'));
  const specs: Array<{ title: string; tests: any[] }> = [];
  const walk = (suite: any) => {
    for (const sp of suite.specs || []) {
      specs.push({ title: sp.title, tests: sp.tests || [] });
    }
    for (const child of suite.suites || []) {
      walk(child);
    }
  };
  for (const s of raw.suites || []) walk(s);

  for (const sp of specs) {
    for (const t of sp.tests) {
      const proj: string = t.projectName;
      const res = t.results?.[0];
      if (!res) continue;

      if (!projectSummary[proj]) {
        projectSummary[proj] = {
          passed: 0,
          skipped: 0,
          failed: 0,
          overflowRoutesCount: 0,
          headerOverlapRoutesCount: 0,
          heapDelta: null,
        };
      }
      if (res.status === 'passed') projectSummary[proj].passed++;
      else if (res.status === 'skipped') projectSummary[proj].skipped++;
      else projectSummary[proj].failed++;

      const anns: Record<string, string> = {};
      for (const a of res.annotations || []) {
        anns[a.type] = a.description;
      }

      if (anns.heapDeltaMB) {
        projectSummary[proj].heapDelta = anns.heapDeltaMB;
      }

      const routeMatch = sp.title.match(/^\[([^\]]+)\]\s+(\S+)\s+\(/);
      if (routeMatch) {
        const routePath = routeMatch[2];
        const overflowPx = anns.overflowPx !== undefined ? Number(anns.overflowPx) : null;
        const headerOverlaps =
          anns.headerOverlaps && anns.headerOverlaps !== 'none'
            ? anns.headerOverlaps
                .split('; ')
                .map((x) => scrubText(x.trim()))
                .filter(Boolean)
            : [];
        const rateLimit429Count = anns.rateLimit429Count
          ? Number(anns.rateLimit429Count)
          : 0;
        const loadDurationMs = anns.loadDurationMs ? Number(anns.loadDurationMs) : null;

        if (overflowPx !== null && overflowPx > 0) {
          projectSummary[proj].overflowRoutesCount++;
        }
        if (headerOverlaps.length > 0) {
          projectSummary[proj].headerOverlapRoutesCount++;
        }

        byRouteAndProject.set(`${routePath}|${proj}`, {
          viewport: proj.includes('375') ? '375x812' : '1440x900',
          testStatus: res.status,
          loadDurationMs,
          overflowPx,
          headerOverlaps,
          rateLimit429Count,
        });
      }
    }
  }

  return { available: true, byRouteAndProject, projectSummary };
}

function main(): void {
  fs.mkdirSync(HANDOFF_DIR, { recursive: true });

  const systemIndexPath = path.join(ROOT_DIR, 'cdp-artifacts', 'system-index.json');
  const systemIndex: SystemIndexFile = JSON.parse(
    fs.readFileSync(systemIndexPath, 'utf-8')
  );
  const detailById = new Map<string, RawRouteDetail>();

  for (const r of systemIndex.routes) {
    const detailPath = path.join(ROOT_DIR, 'cdp-artifacts', r.detailFile);
    const detail: RawRouteDetail = JSON.parse(fs.readFileSync(detailPath, 'utf-8'));
    detailById.set(r.id, detail);
  }

  const routeConfigsById = new Map<string, PmsRouteItem>(
    PMS_ROUTES.map((r) => [r.id, r])
  );

  // 1. Compute frequency maps for Global Shell hoisting
  const buttonFreq = new Map<string, { label: string; testId?: string; count: number }>();
  const inputFreq = new Map<
    string,
    { tag: string; type?: string; placeholder?: string; count: number }
  >();
  const apiFreq = new Map<string, { method: string; endpoint: string; count: number }>();
  let routesWithCapturedApis = 0;

  for (const routeItem of PMS_ROUTES) {
    const d = detailById.get(routeItem.id);
    if (!d) {
      throw new Error(`Missing snapshot detail JSON for route id "${routeItem.id}"`);
    }

    const seenBtns = new Set<string>();
    for (const b of d.dom.buttons || []) {
      const cleanLabel = scrubText(b.label);
      const key = `${cleanLabel}::${b.testId || ''}`;
      if (!seenBtns.has(key)) {
        seenBtns.add(key);
        const cur = buttonFreq.get(key) || {
          label: cleanLabel,
          testId: b.testId,
          count: 0,
        };
        cur.count++;
        buttonFreq.set(key, cur);
      }
    }

    const seenInputs = new Set<string>();
    for (const f of d.dom.formControls || []) {
      const cleanPh = scrubText(f.placeholder || '');
      const key = `${f.tag}|${f.type || ''}|${cleanPh}`;
      if (!seenInputs.has(key)) {
        seenInputs.add(key);
        const cur = inputFreq.get(key) || {
          tag: f.tag,
          type: f.type,
          placeholder: cleanPh,
          count: 0,
        };
        cur.count++;
        inputFreq.set(key, cur);
      }
    }

    const nonSocketApis = (d.apis || []).filter(
      (a) => !a.endpoint.includes('/socket.io/')
    );
    if (nonSocketApis.length > 0) {
      routesWithCapturedApis++;
      const seenApis = new Set<string>();
      for (const a of nonSocketApis) {
        const endpoint = normalizeEndpointUrl(a.endpoint);
        const key = `${a.method.toUpperCase()} ${endpoint}`;
        if (!seenApis.has(key)) {
          seenApis.add(key);
          const cur = apiFreq.get(key) || {
            method: a.method.toUpperCase(),
            endpoint,
            count: 0,
          };
          cur.count++;
          apiFreq.set(key, cur);
        }
      }
    }
  }

  const globalShellButtonKeys = new Set<string>();
  const globalButtons = Array.from(buttonFreq.entries())
    .filter(([, v]) => v.count >= SHELL_THRESHOLD)
    .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
    .map(([key, v]) => {
      globalShellButtonKeys.add(key);
      return {
        label: v.label,
        testId: v.testId || null,
        selector: buildButtonSelector(v.label, v.testId),
        routeCount: v.count,
      };
    });

  const globalShellInputKeys = new Set<string>();
  const globalInputs = Array.from(inputFreq.entries())
    .filter(([, v]) => v.count >= SHELL_THRESHOLD)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([key, v]) => {
      globalShellInputKeys.add(key);
      return {
        tag: v.tag,
        type: v.type || null,
        placeholder: v.placeholder || null,
        selector: v.placeholder
          ? `getByPlaceholder('${escapeQuote(v.placeholder)}')`
          : `locator('${v.tag}')`,
        routeCount: v.count,
      };
    });

  // For APIs: >= 30 across all 43 routes OR >= 75% of the routes where page APIs settled before 3.5s
  const apiShellThreshold = Math.min(
    SHELL_THRESHOLD,
    Math.max(1, Math.ceil(routesWithCapturedApis * 0.75))
  );
  const globalShellApiKeys = new Set<string>();
  const globalApis = Array.from(apiFreq.entries())
    .filter(([, v]) => v.count >= apiShellThreshold)
    .sort((a, b) => b[1].count - a[1].count || a[1].endpoint.localeCompare(b[1].endpoint))
    .map(([key, v]) => {
      globalShellApiKeys.add(key);
      return {
        method: v.method,
        endpoint: v.endpoint,
        routeCount: v.count,
        ofApiCapturedRoutes: routesWithCapturedApis,
      };
    });

  const pwResults = parsePlaywrightResults();

  // 2. Build 43 route schema objects
  let totalLoadMs = 0;
  let maxLoadMs = 0;
  let maxHeapMB = 0;
  let redirectedCount = 0;
  let failedApiRoutesCount = 0;
  let consoleErrorRoutesCount = 0;
  let routesHittingHydrationCap = 0;

  const schemaRoutes = PMS_ROUTES.map((cfg) => {
    const d = detailById.get(cfg.id)!;
    totalLoadMs += d.loadDurationMs;
    if (d.loadDurationMs > maxLoadMs) maxLoadMs = d.loadDurationMs;
    if ((d.dom.heapMB || 0) > maxHeapMB) maxHeapMB = d.dom.heapMB || 0;
    if (d.redirected) redirectedCount++;
    if ((d.failedApis || []).length > 0) failedApiRoutesCount++;
    if ((d.consoleErrors || []).length > 0) consoleErrorRoutesCount++;
    if (d.loadDurationMs >= PMS_CRAWLER_CONFIG.hydrationTimeoutMs) {
      routesHittingHydrationCap++;
    }

    const tabs = (d.dom.tabs || []).map((rawTab) => {
      const label = scrubText(rawTab);
      return {
        label,
        selector: `getByRole('tab', { name: '${escapeQuote(label)}' })`,
      };
    });

    const tables = (d.dom.tables || []).map((t) => ({
      tableIndex: t.tableIndex,
      columns: scrubDeep(t.columns),
      observedRowCount: null as number | null,
    }));

    const pageBtnMap = new Map<
      string,
      { label: string; testId: string | null; selector: string; disabled: boolean | null; occurrenceCount: number }
    >();
    for (const b of d.dom.buttons || []) {
      const label = scrubText(b.label);
      const globalKey = `${label}::${b.testId || ''}`;
      if (globalShellButtonKeys.has(globalKey)) continue;
      const existing = pageBtnMap.get(globalKey);
      if (existing) {
        existing.occurrenceCount++;
      } else {
        pageBtnMap.set(globalKey, {
          label,
          testId: b.testId || null,
          selector: buildButtonSelector(label, b.testId),
          disabled: null,
          occurrenceCount: 1,
        });
      }
    }

    const pageInputs = (d.dom.formControls || [])
      .filter((f) => {
        const cleanPh = scrubText(f.placeholder || '');
        return !globalShellInputKeys.has(`${f.tag}|${f.type || ''}|${cleanPh}`);
      })
      .map((f) => {
        const placeholder = scrubText(f.placeholder || '');
        const selInfo = buildInputSelector(cfg.path, {
          tag: f.tag,
          type: f.type,
          name: f.name,
          placeholder,
        });
        return {
          tag: f.tag,
          type: f.type || null,
          name: f.name || null,
          unstableReactId: selInfo.unstableReactId,
          placeholder: placeholder || null,
          selector: selInfo.selector,
        };
      });

    const socketApis = (d.apis || []).filter((a) => a.endpoint.includes('/socket.io/'));
    const blockedSocketCount = (d.blockedMutations || []).filter((m) =>
      m.includes('/socket.io/')
    ).length;

    const webSockets =
      socketApis.length > 0 || blockedSocketCount > 0
        ? [
            {
              endpoint: normalizeEndpointUrl(
                socketApis[0]?.endpoint || 'https://api-pms.hotel7days.com/socket.io/'
              ),
              transport: 'socket.io',
              getStatus: socketApis[0]?.status ?? null,
              blockedPollingCount: blockedSocketCount,
            },
          ]
        : [];

    const pageApis = (d.apis || [])
      .filter((a) => !a.endpoint.includes('/socket.io/'))
      .map((a) => ({
        method: a.method.toUpperCase(),
        endpoint: normalizeEndpointUrl(a.endpoint),
        status: a.status,
      }))
      .filter((a) => !globalShellApiKeys.has(`${a.method} ${a.endpoint}`));

    const failedApis = (d.failedApis || []).map((a) => ({
      method: a.method.toUpperCase(),
      endpoint: normalizeEndpointUrl(a.endpoint),
      status: a.status,
    }));

    const blockedCounts = new Map<string, number>();
    for (const rawBlocked of d.blockedMutations || []) {
      const normalized = normalizeEndpointUrl(rawBlocked);
      blockedCounts.set(normalized, (blockedCounts.get(normalized) || 0) + 1);
    }
    const blockedMutations = Array.from(blockedCounts.entries()).map(([entry, count]) =>
      count > 1 ? `${entry} (x${count})` : entry
    );

    const consoleErrors = Array.from(
      new Set((d.consoleErrors || []).map((e) => scrubText(e)))
    );

    const desktopObs = pwResults.byRouteAndProject.get(
      `${cfg.path}|desktop-reception-1440`
    ) || {
      viewport: '1440x900',
      testStatus: 'not_run',
      loadDurationMs: null,
      overflowPx: null,
      headerOverlaps: [],
      rateLimit429Count: 0,
    };

    const mobileObs = pwResults.byRouteAndProject.get(
      `${cfg.path}|iphone-11-safari-375`
    ) || {
      viewport: '375x812',
      testStatus: 'not_run',
      loadDurationMs: null,
      overflowPx: null,
      headerOverlaps: [],
      rateLimit429Count: 0,
    };

    return {
      id: cfg.id,
      path: cfg.path,
      finalPath: d.finalPath,
      module: cfg.module,
      risk: cfg.risk,
      redirected: d.redirected,
      loadDurationMs: d.loadDurationMs,
      heapMB: d.dom.heapMB,
      layoutDesktop: desktopObs,
      layoutMobile375: mobileObs,
      title: scrubText(d.dom.title),
      headings: scrubDeep(d.dom.headings || []),
      tabs,
      tables,
      totalDomButtons: d.dom.buttonCount,
      pageButtons: Array.from(pageBtnMap.values()),
      pageInputs,
      mediaSummary: {
        totalImages: null as number | null,
        lazyImageCount: null as number | null,
        brokenImageCount: null as number | null,
        formats: [] as string[],
        note: 'Image DOM elements were not scraped during offline CDP snapshot; PNG screenshots exist locally in cdp-artifacts/modules/.',
      },
      pageApis,
      failedApis,
      webSockets,
      blockedMutations,
      consoleErrors,
    };
  });

  // Group 8 modules metadata
  const moduleSummaryMap = new Map<
    string,
    { id: string; routeCount: number; routeIds: string[]; riskBreakdown: Record<string, number> }
  >();
  for (const r of PMS_ROUTES) {
    if (!moduleSummaryMap.has(r.module)) {
      moduleSummaryMap.set(r.module, {
        id: r.module,
        routeCount: 0,
        routeIds: [],
        riskBreakdown: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
      });
    }
    const mod = moduleSummaryMap.get(r.module)!;
    mod.routeCount++;
    mod.routeIds.push(r.id);
    mod.riskBreakdown[r.risk] = (mod.riskBreakdown[r.risk] || 0) + 1;
  }

  const schemaOutput = scrubDeep({
    meta: {
      generatedAt: new Date().toISOString(),
      sourceSnapshotTimestamp: systemIndex.generatedAt,
      offlineMode: true,
      baseUrl: PMS_CRAWLER_CONFIG.baseUrl,
      totalRoutes: schemaRoutes.length,
      crawlSummary: {
        totalCrawled: systemIndex.totalCrawled,
        redirectedCount,
        failedApiRoutesCount,
        consoleErrorRoutesCount,
        routesWithCapturedApis,
        routesHittingHydrationCap,
        hydrationTimeoutMs: PMS_CRAWLER_CONFIG.hydrationTimeoutMs,
        avgLoadDurationMs: Math.round(totalLoadMs / schemaRoutes.length),
        maxLoadDurationMs: maxLoadMs,
        maxHeapMB,
      },
      responsiveSummary: pwResults.available ? pwResults.projectSummary : null,
      modules: Array.from(moduleSummaryMap.values()),
      notes: [
        'All PII, personal names, emails, phone numbers, credentials, and raw UUIDs are scrubbed; UUID segments in API URLs are normalized to :uuid.',
        'tables[].observedRowCount and mediaSummary numeric counts are null because pms-full-crawler.ts intentionally avoided scraping <td> rows for PII safety and did not scrape <img> tags.',
        'pageButtons[].disabled is null because the crawler snapshot only recorded visible: true/false.',
      ],
    },
    globalShell: {
      thresholdRule:
        'Buttons and inputs appearing on >= 30 of 43 routes; layout bootstrap APIs appearing on >= 75% of API-captured routes (14-16 of 16 routes that settled within 3.5s).',
      buttons: globalButtons,
      inputs: globalInputs,
      apis: globalApis,
    },
    routes: schemaRoutes,
  });

  const jsonContent = JSON.stringify(schemaOutput, null, 2);
  fs.writeFileSync(JSON_OUT_PATH, jsonContent, 'utf-8');

  // 3. Build File 1: ai-handoff/01-pms-audit-and-test-baseline.md
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const safetyGuardPath = path.join(ROOT_DIR, 'tests', 'helpers', 'pms-safety-guard.ts');
  const playwrightConfigText = fs.readFileSync(
    path.join(ROOT_DIR, 'tests', 'config', 'pms.playwright.config.ts'),
    'utf-8'
  );
  const auditReportText = fs.readFileSync(
    path.join(ROOT_DIR, 'docs', 'pms-system-audit-43-routes.md'),
    'utf-8'
  );

  const treeLines = buildWorkspaceTree(ROOT_DIR);
  const exportedSafetySignatures = extractExportedSafetyGuardApi(safetyGuardPath);

  const mdContent = scrubText(`# 7 Days PMS — Baseline Kiểm toán & Hạ tầng Kiểm thử Tự động (AI Handoff)

**Mục tiêu đóng gói:** Cung cấp ngữ cảnh kỹ thuật đầy đủ, sạch PII/Secrets (100% offline) cho hệ thống thiết kế Tool QA Tự Động Test Lỗi & Báo Lỗi cho Developer.  
**Thời điểm đóng gói:** ${new Date().toISOString()}  
**Phạm vi:** ${routeConfigsById.size} routes / ${moduleSummaryMap.size} phân hệ nghiệp vụ tại \`${PMS_CRAWLER_CONFIG.baseUrl}\`

---

## Phần A: Cấu trúc Thư mục Workspace & \`package.json\`

### A.1. Cây thư mục thực tế
\`\`\`text
pms-7days-audit/
${treeLines.join('\n')}
\`\`\`

### A.2. Nội dung \`package.json\`
\`\`\`json
${JSON.stringify(
  {
    name: pkgJson.name,
    version: pkgJson.version,
    type: pkgJson.type,
    scripts: pkgJson.scripts,
    dependencies: pkgJson.dependencies || {},
    devDependencies: pkgJson.devDependencies || {},
  },
  null,
  2
)}
\`\`\`

---

## Phần B: API Export từ \`tests/helpers/pms-safety-guard.ts\` & Cấu hình \`tests/config/pms.playwright.config.ts\`

### B.1. Toàn bộ hằng số, interface, class và chữ ký hàm export trong \`tests/helpers/pms-safety-guard.ts\`
\`\`\`ts
${exportedSafetySignatures.join('\n\n')}
\`\`\`

### B.2. Cấu hình Playwright & Viewport Projects (\`tests/config/pms.playwright.config.ts\`)
\`\`\`ts
${playwrightConfigText.trim()}
\`\`\`

---

## Phần C: Toàn văn Báo cáo Kiểm toán \`docs/pms-system-audit-43-routes.md\` (Đã lọc PII/UUID)

${auditReportText.trim()}

---

## Phần D: Tổng hợp Selector & Điểm đặc thù thực tế đã tinh chỉnh khi chạy Test

Bảng dưới đây ghi lại toàn bộ điểm đặc thù của DOM, mạng, điều hướng và runtime đã phát hiện và xử lý thực tế khi chạy bộ Playwright Read-Only qua cả Desktop (\`1440x900\`) và Mobile (\`375x812\`):

| Hạng mục / Route | Vấn đề thực tế quan sát được | Giải pháp / Quy ước cho Tool QA tự động |
| --- | --- | --- |
| **Input mật khẩu trên \`/admin/ota-agoda\`** | Ant Design Form không gắn \`name="portalPassword"\` / \`name="imapPassword"\` trực tiếp lên thẻ DOM \`<input>\` ổn định để query bằng \`locator('input[name=...]')\`. | Dùng accessible label chuẩn ARIA: \`getByLabel('Mật khẩu Portal')\` và \`getByLabel('Mật khẩu IMAP')\`, tuyệt đối không dùng CSS \`input[name=...]\`. |
| **Rate-limit \`429 ThrottlerException\` & CORS khi \`page.goto()\` liên tiếp** | Gọi \`page.goto()\` qua 43 route với delay ngắn (\`300ms\`) làm mỗi trang nạp lại ~8 API nền, kích hoạt NestJS \`ThrottlerException: Too Many Requests\` (\`429\`) và thiếu header \`Access-Control-Allow-Origin\` ở một số response lỗi. | Ưu tiên điều hướng SPA (\`window.history.pushState\` + \`PopStateEvent('popstate')\`) khi đang ở cùng origin, kèm cooldown \`3500ms\` nếu gặp \`429\` và fallback \`page.goto()\` + delay \`1400ms\`. |
| **Chặn \`POST /socket.io/\` trong chế độ Read-Only** | Khi chặn \`POST /socket.io/\` (Engine.IO HTTP polling), Chromium log console error \`net::ERR_BLOCKED_BY_CLIENT\`. | Tách riêng \`ERR_BLOCKED_BY_CLIENT\` vào \`blockedConsoleErrors\` và \`429 (Too Many Requests)\` vào \`rateLimitConsoleWarnings\` để \`appConsoleErrors\` chỉ bắt lỗi JS/HTTP thực sự của ứng dụng. |
| **7 route không có thẻ Heading (\`h1/h2/h3\`)** | \`/timeline\`, \`/room-map\`, \`/finance\`, \`/inventory\`, \`/admin/airbnb-pricing\`, \`/admin/reports/daily\`, \`/admin/reports/monthly\` không render thẻ heading chuẩn. | Xác minh landmark bằng \`getByRole('tab')\`, \`getByRole('button')\`, \`getByPlaceholder()\` và tiêu đề cột \`<th>\` thay vì \`getByRole('heading')\`. |
| **0 \`data-testid\` & \`name="_r_*"\` động của React \`useId()\`** | Toàn bộ 43 route không có \`data-testid\`; các ô Ant Design \`Select\` mang \`name="_r_d_"\`, \`_r_p_\`, \`_r_q_\` thay đổi theo phiên render. | Tuyệt đối không chọn element theo \`[name="_r_*"]\`; ưu tiên \`getByRole\`, \`getByPlaceholder\`, \`getByLabel\` và tiêu đề cột bảng. |
| **Mật độ DOM lớn & JS Heap cao** | \`/timeline\` dựng đồng thời \`608\` nút bấm (\`117 MB\` Heap); \`/meeting-rooms\` đạt \`148 MB\`, \`/reception-tools\` đạt \`136 MB\` (\`107\` nút), \`/loans\` đạt \`135 MB\`. | Luôn dùng \`.first()\` khi match các nhãn có thể lặp lại trên lưới lịch và kiểm tra hồi phục JS Heap sau GC qua CDP (\`HeapProfiler.collectGarbage\`). |
| **Lỗi i18n lộ key trên \`/hr\`** | Nút chụp selfie chấm công nhanh hiển thị nguyên văn literal \`{t('hr.ui.selfieBtn')}\`. | Tool QA không dùng chuỗi literal này làm selector ổn định dài hạn; đánh dấu cảnh báo hồi quy i18n cho tới khi frontend sửa khóa dịch. |
| **Đo tràn khung Mobile (\`375x812\`) & Chồng lấn Top Bar** | Container gốc dùng \`overflow-x: hidden\` làm \`documentElement.scrollWidth - innerWidth === 0\`, che đi lỗi tràn bảng và sidebar \`80px\` trên Mobile; ô chọn chi nhánh đè nút \`Sổ tay\` trên **42/43** trang Desktop và **43/43** trang Mobile. | Kiểm tra chồng lấn bằng \`getBoundingClientRect()\` giữa các item trong \`<header>\` và đo thêm \`scrollWidth > clientWidth\` trên các container bảng/card bên trong \`<main>\`. |
| **Giả lập iPhone 11 trên phiên CDP 9222** | Không thể chạy nhân WebKit trực tiếp trên kết nối \`connectOverCDP\` tới Chrome 9222. | Dùng CDP \`Emulation.setDeviceMetricsOverride\` (\`375x812\`, \`deviceScaleFactor: 2\`, \`mobile: true\`), \`setTouchEmulationEnabled\`, và \`setUserAgentOverride\` (iPhone 11 UA) khi chạy CDP; chuyển sang WebKit thật khi chạy qua \`PMS_STORAGE_STATE\`. |
| **Lỗi \`tsx\`/\`esbuild\` \`__name is not defined\` trong \`page.evaluate\`** | Khai báo hàm cục bộ \`const helper = () => ...\` bên trong \`page.evaluate()\` bị \`tsx\` chèn \`__name(...)\` gây lỗi runtime trên trình duyệt. | Viết biểu thức inline thuần bên trong mọi callback \`page.evaluate()\`, không định nghĩa arrow function đặt biến ở cấp thân hàm đánh giá. |
`);

  fs.writeFileSync(MD_OUT_PATH, mdContent, 'utf-8');

  const mdKB = (Buffer.byteLength(mdContent, 'utf-8') / 1024).toFixed(2);
  const jsonKB = (Buffer.byteLength(jsonContent, 'utf-8') / 1024).toFixed(2);

  console.log(`Generated ${MD_OUT_PATH} (${mdKB} KB)`);
  console.log(`Generated ${JSON_OUT_PATH} (${jsonKB} KB, routes=${schemaRoutes.length})`);
}

main();
