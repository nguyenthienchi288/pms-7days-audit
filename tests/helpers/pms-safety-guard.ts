import * as crypto from 'crypto';
import {
  test as base,
  expect,
  Browser,
  BrowserContext,
  CDPSession,
  chromium,
  devices,
  Page,
  Request,
  Response,
  Route,
  webkit,
} from '@playwright/test';
import { PMS_CRAWLER_CONFIG } from '../../scripts/pms-routes.config';

export interface SandboxScope {
  tenantId: string;
  propertyId: string;
  roomId: string;
  bookingId: string;
}

export const PMS_SAFETY_CONFIG = {
  readOnlyMode: process.env.READ_ONLY_MODE !== 'false',
  allowSandboxWrite: process.env.ALLOW_SANDBOX_WRITE === 'true',
  sandboxScope: {
    tenantId: process.env.TEST_TENANT_ID || '',
    propertyId: process.env.TEST_PROPERTY_ID || '',
    roomId: process.env.TEST_ROOM_ID || '',
    bookingId: process.env.TEST_BOOKING_ID || '',
  } as SandboxScope,
  cdpEndpoint: process.env.PMS_CDP_ENDPOINT || PMS_CRAWLER_CONFIG.cdpEndpoint,
  storageStatePath: process.env.PMS_STORAGE_STATE || '',
  useCdp: process.env.PMS_USE_CDP !== 'false' && !process.env.PMS_STORAGE_STATE,
  baseUrl: process.env.PMS_BASE_URL || PMS_CRAWLER_CONFIG.baseUrl,
};

export function canExecuteSandboxWrite(): boolean {
  const { tenantId, propertyId, roomId, bookingId } = PMS_SAFETY_CONFIG.sandboxScope;
  return (
    !PMS_SAFETY_CONFIG.readOnlyMode &&
    PMS_SAFETY_CONFIG.allowSandboxWrite &&
    Boolean(tenantId && propertyId && roomId && bookingId)
  );
}

export const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const HARD_LOCKED_ROUTES = [
  '/bca',
  '/admin/channel-manager',
  '/admin/ota-agoda',
  '/admin/airbnb-pricing',
  '/finance',
  '/invoices',
] as const;

export const HARD_LOCKED_API_PATTERNS = [
  '/kbtt',
  '/bca',
  '/channel-manager',
  '/ota-agoda',
  '/airbnb-pricing',
  '/channex',
  '/finance',
  '/invoices',
  '/misa',
] as const;

export interface CapturedApiCall {
  method: string;
  endpoint: string;
  status: number;
}

export interface DryRunMockRule {
  name: string;
  urlPattern: string | RegExp;
  method?: string;
  status?: number;
  responseBody: Record<string, unknown>;
}

export interface SafetyGuardOptions {
  dryRunMocks?: DryRunMockRule[];
}

export interface SafetyGuardHandle {
  apis: CapturedApiCall[];
  serverErrors5xx: CapturedApiCall[];
  clientErrors4xx: CapturedApiCall[];
  rateLimitErrors429: CapturedApiCall[];
  blockedMutations: string[];
  executedMutations: string[];
  mockedDryRunRequests: Array<{ rule: string; method: string; url: string; payload?: string }>;
  pageErrors: string[];
  appConsoleErrors: string[];
  rateLimitConsoleWarnings: string[];
  blockedConsoleErrors: string[];
  addDryRunMock: (rule: DryRunMockRule) => void;
  dispose: () => Promise<void>;
}

let lastRateLimit429At = 0;

function isHardLockedTarget(pageUrl: string, requestUrl: string): boolean {
  let currentPath = '';
  try {
    currentPath = new URL(pageUrl).pathname.toLowerCase();
  } catch {
    currentPath = pageUrl.toLowerCase();
  }
  const reqLower = requestUrl.toLowerCase();
  return (
    HARD_LOCKED_ROUTES.some((r) => currentPath.startsWith(r)) ||
    HARD_LOCKED_API_PATTERNS.some((p) => reqLower.includes(p))
  );
}

function isWhitelistedReadOnlyPost(url: string): boolean {
  const lower = url.toLowerCase();
  return PMS_CRAWLER_CONFIG.allowedReadOnlyPostPatterns.some((pattern) =>
    lower.includes(pattern.toLowerCase())
  );
}

function isWithinSandboxScope(url: string, postData: string | null): boolean {
  const { tenantId, propertyId, roomId, bookingId } = PMS_SAFETY_CONFIG.sandboxScope;
  const hay = `${url}\n${postData || ''}`;
  return [tenantId, propertyId, roomId, bookingId].some(
    (id) => id.length > 0 && hay.includes(id)
  );
}

export async function attachPmsSafetyGuard(
  page: Page,
  options: SafetyGuardOptions = {}
): Promise<SafetyGuardHandle> {
  const apis: CapturedApiCall[] = [];
  const serverErrors5xx: CapturedApiCall[] = [];
  const clientErrors4xx: CapturedApiCall[] = [];
  const rateLimitErrors429: CapturedApiCall[] = [];
  const blockedMutations: string[] = [];
  const executedMutations: string[] = [];
  const mockedDryRunRequests: Array<{
    rule: string;
    method: string;
    url: string;
    payload?: string;
  }> = [];
  const pageErrors: string[] = [];
  const appConsoleErrors: string[] = [];
  const rateLimitConsoleWarnings: string[] = [];
  const blockedConsoleErrors: string[] = [];
  const dryRunMocks: DryRunMockRule[] = [...(options.dryRunMocks || [])];

  const routeHandler = async (route: Route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    const url = req.url();
    const cleanUrl = url.split('?')[0];

    const matchedMock = dryRunMocks.find((rule) => {
      if (rule.method && rule.method.toUpperCase() !== method) return false;
      return typeof rule.urlPattern === 'string'
        ? url.includes(rule.urlPattern)
        : rule.urlPattern.test(url);
    });

    if (matchedMock) {
      mockedDryRunRequests.push({
        rule: matchedMock.name,
        method,
        url: cleanUrl,
        payload: req.postData() || undefined,
      });
      await route.fulfill({
        status: matchedMock.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify({ dryRun: true, ...matchedMock.responseBody }),
      });
      return;
    }

    if (!MUTATING_METHODS.has(method)) {
      await route.continue();
      return;
    }

    if (method === 'POST' && isWhitelistedReadOnlyPost(url)) {
      await route.continue();
      return;
    }

    if (isHardLockedTarget(page.url(), url)) {
      blockedMutations.push(`${method} ${cleanUrl} [HARD_LOCKED]`);
      await route.abort('blockedbyclient');
      return;
    }

    if (PMS_SAFETY_CONFIG.readOnlyMode || !canExecuteSandboxWrite()) {
      blockedMutations.push(`${method} ${cleanUrl} [READ_ONLY]`);
      await route.abort('blockedbyclient');
      return;
    }

    if (!isWithinSandboxScope(url, req.postData())) {
      blockedMutations.push(`${method} ${cleanUrl} [OUT_OF_SANDBOX_SCOPE]`);
      await route.abort('blockedbyclient');
      return;
    }

    executedMutations.push(`${method} ${cleanUrl}`);
    await route.continue();
  };

  const onResponse = (res: Response) => {
    const req: Request = res.request();
    if (!['fetch', 'xhr'].includes(req.resourceType())) return;
    const entry: CapturedApiCall = {
      method: req.method().toUpperCase(),
      endpoint: req.url().split('?')[0],
      status: res.status(),
    };
    apis.push(entry);
    if (entry.status >= 500) {
      serverErrors5xx.push(entry);
    } else if (entry.status >= 400) {
      clientErrors4xx.push(entry);
      if (entry.status === 429) {
        rateLimitErrors429.push(entry);
        lastRateLimit429At = Date.now();
      }
    }
  };

  const onPageError = (err: Error) => {
    pageErrors.push(err.message.slice(0, 300));
  };

  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() !== 'error') return;
    const text = msg.text().slice(0, 300);
    if (text.includes('ERR_BLOCKED_BY_CLIENT')) {
      blockedConsoleErrors.push(text);
    } else if (text.includes('429 (Too Many Requests)')) {
      rateLimitConsoleWarnings.push(text);
      lastRateLimit429At = Date.now();
    } else {
      appConsoleErrors.push(text);
    }
  };

  await page.route('**/*', routeHandler);
  page.on('response', onResponse);
  page.on('pageerror', onPageError);
  page.on('console', onConsole);

  return {
    apis,
    serverErrors5xx,
    clientErrors4xx,
    rateLimitErrors429,
    blockedMutations,
    executedMutations,
    mockedDryRunRequests,
    pageErrors,
    appConsoleErrors,
    rateLimitConsoleWarnings,
    blockedConsoleErrors,
    addDryRunMock: (rule: DryRunMockRule) => {
      dryRunMocks.push(rule);
    },
    dispose: async () => {
      page.off('response', onResponse);
      page.off('pageerror', onPageError);
      page.off('console', onConsole);
      await page.unroute('**/*', routeHandler).catch(() => {});
    },
  };
}

// ============================================================================
// Domain Helpers: Currency, Tiered Pricing, Surcharges, Reconciliation
// ============================================================================

export function toMinorUnits(amount: number, decimals = 0): number {
  const factor = 10 ** decimals;
  return Math.round(amount * factor);
}

export function fromMinorUnits(minor: number, decimals = 0): number {
  const factor = 10 ** decimals;
  return minor / factor;
}

export function assertNoFloatDrift(partsMinor: number[], expectedTotalMinor: number): void {
  const sum = partsMinor.reduce((acc, v) => acc + v, 0);
  if (sum !== expectedTotalMinor) {
    throw new Error(`Float/rounding drift detected: sum=${sum}, expected=${expectedTotalMinor}`);
  }
}

export type CustomerTier = 'walk-in' | '7club' | 'corporate';

export interface TieredStayPricingInput {
  baseRateVnd: number;
  nights: number;
  tier: CustomerTier;
  discountBps: number; // e.g., 1000 = 10.00%
  earlyCheckinMinutes: number;
  lateCheckoutMinutes: number;
  freeMinutes: number;
  hourlySurchargeVnd: number;
  fullDayThresholdHours: number;
  foreignCurrency?: {
    code: 'USD' | 'KRW' | 'EUR';
    rateVndPerUnit: number;
  };
}

export interface TieredStayPricingResult {
  roomGrossVnd: number;
  tierDiscountVnd: number;
  roomNetVnd: number;
  earlySurchargeVnd: number;
  lateSurchargeVnd: number;
  totalSurchargeVnd: number;
  grandTotalVnd: number;
  foreignEquivalentMinor?: number;
}

function computeExtensionSurchargeVnd(
  minutes: number,
  freeMinutes: number,
  hourlySurchargeVnd: number,
  fullDayThresholdHours: number,
  nightlyRateVnd: number
): number {
  if (minutes <= freeMinutes) return 0;
  const billableMinutes = minutes - freeMinutes;
  const billableHours = Math.ceil(billableMinutes / 60);
  if (billableHours >= fullDayThresholdHours) {
    return Math.round(nightlyRateVnd);
  }
  return billableHours * Math.round(hourlySurchargeVnd);
}

export function calculateTieredStayPricing(input: TieredStayPricingInput): TieredStayPricingResult {
  const roomGrossVnd = Math.round(input.baseRateVnd) * input.nights;
  const tierDiscountVnd = Math.round((roomGrossVnd * input.discountBps) / 10_000);
  const roomNetVnd = roomGrossVnd - tierDiscountVnd;

  const earlySurchargeVnd = computeExtensionSurchargeVnd(
    input.earlyCheckinMinutes,
    input.freeMinutes,
    input.hourlySurchargeVnd,
    input.fullDayThresholdHours,
    input.baseRateVnd
  );
  const lateSurchargeVnd = computeExtensionSurchargeVnd(
    input.lateCheckoutMinutes,
    input.freeMinutes,
    input.hourlySurchargeVnd,
    input.fullDayThresholdHours,
    input.baseRateVnd
  );
  const totalSurchargeVnd = earlySurchargeVnd + lateSurchargeVnd;
  const grandTotalVnd = roomNetVnd + totalSurchargeVnd;

  let foreignEquivalentMinor: number | undefined;
  if (input.foreignCurrency) {
    const decimals = input.foreignCurrency.code === 'KRW' ? 0 : 2;
    const scale = 10 ** decimals;
    foreignEquivalentMinor = Math.round(
      (grandTotalVnd * scale) / input.foreignCurrency.rateVndPerUnit
    );
  }

  return {
    roomGrossVnd,
    tierDiscountVnd,
    roomNetVnd,
    earlySurchargeVnd,
    lateSurchargeVnd,
    totalSurchargeVnd,
    grandTotalVnd,
    foreignEquivalentMinor,
  };
}

export function reconcileFinanceChain(params: {
  roomTotalVnd: number;
  ordersTotalVnd: number;
  surchargeVnd: number;
  invoiceTotalVnd: number;
  financeReceiptVnd: number;
  dailyReportRevenueVnd: number;
}): { balanced: boolean; expectedVnd: number; deltas: Record<string, number> } {
  const expectedVnd =
    Math.round(params.roomTotalVnd) +
    Math.round(params.ordersTotalVnd) +
    Math.round(params.surchargeVnd);
  const deltas = {
    invoiceDelta: Math.round(params.invoiceTotalVnd) - expectedVnd,
    financeDelta: Math.round(params.financeReceiptVnd) - expectedVnd,
    dailyReportDelta: Math.round(params.dailyReportRevenueVnd) - expectedVnd,
  };
  return {
    balanced:
      deltas.invoiceDelta === 0 &&
      deltas.financeDelta === 0 &&
      deltas.dailyReportDelta === 0,
    expectedVnd,
    deltas,
  };
}

export interface BookingInterval {
  bookingId: string;
  roomId: string;
  checkInIso: string;
  checkOutIso: string;
  status: 'CONFIRMED' | 'CHECKED_IN' | 'CANCELLED' | 'CHECKED_OUT';
}

export function hasBookingIntervalOverlap(
  existing: BookingInterval[],
  candidate: Omit<BookingInterval, 'status'>
): { conflict: boolean; conflictingBookingId?: string } {
  const candStart = Date.parse(candidate.checkInIso);
  const candEnd = Date.parse(candidate.checkOutIso);
  if (!(candStart < candEnd)) {
    throw new Error('Invalid booking interval: checkIn must precede checkOut.');
  }
  for (const item of existing) {
    if (item.roomId !== candidate.roomId) continue;
    if (item.bookingId === candidate.bookingId) continue;
    if (item.status === 'CANCELLED' || item.status === 'CHECKED_OUT') continue;
    const itemStart = Date.parse(item.checkInIso);
    const itemEnd = Date.parse(item.checkOutIso);
    if (candStart < itemEnd && itemStart < candEnd) {
      return { conflict: true, conflictingBookingId: item.bookingId };
    }
  }
  return { conflict: false };
}

// ============================================================================
// Domain Helpers: Media Suite & OTA Rate-Limit Queue
// ============================================================================

export type ImageMagicFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'unknown';

export function detectImageFormatByMagicBytes(buf: Uint8Array): ImageMagicFormat {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'webp';
  }
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return 'gif';
  }
  return 'unknown';
}

export function computeSha256Hex(buf: Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export interface MediaCandidate {
  filename: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export function deduplicateMediaBatch(files: MediaCandidate[]): {
  accepted: Array<MediaCandidate & { format: ImageMagicFormat; sha256: string }>;
  duplicates: string[];
  invalidFormat: string[];
} {
  const seenHashes = new Set<string>();
  const accepted: Array<MediaCandidate & { format: ImageMagicFormat; sha256: string }> = [];
  const duplicates: string[] = [];
  const invalidFormat: string[] = [];

  for (const file of files) {
    const format = detectImageFormatByMagicBytes(file.bytes);
    if (format === 'unknown') {
      invalidFormat.push(file.filename);
      continue;
    }
    const sha256 = computeSha256Hex(file.bytes);
    if (seenHashes.has(sha256)) {
      duplicates.push(file.filename);
      continue;
    }
    seenHashes.add(sha256);
    accepted.push({ ...file, format, sha256 });
  }

  return { accepted, duplicates, invalidFormat };
}

export function validateAspect16By9(
  width: number,
  height: number,
  minWidth = 1280
): { valid: boolean; ratio: number; reason?: string } {
  if (width <= 0 || height <= 0) {
    return { valid: false, ratio: 0, reason: 'Invalid non-positive dimensions' };
  }
  const ratio = width / height;
  const target = 16 / 9;
  const withinTolerance = Math.abs(ratio - target) <= 0.03;
  if (!withinTolerance) {
    return {
      valid: false,
      ratio,
      reason: `Aspect ratio ${ratio.toFixed(3)} deviates from 16:9 (${target.toFixed(3)})`,
    };
  }
  if (width < minWidth) {
    return {
      valid: false,
      ratio,
      reason: `Width ${width}px is below HD 16:9 minimum ${minWidth}px`,
    };
  }
  return { valid: true, ratio };
}

export async function runRateLimitedBatchQueue<T>(
  tasks: Array<() => Promise<T>>,
  options: { concurrency: number; minIntervalMs: number }
): Promise<{ results: T[]; timestamps: number[] }> {
  const results: T[] = new Array(tasks.length);
  const timestamps: number[] = [];
  let cursor = 0;
  let lastStartAt = 0;

  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= tasks.length) return;
      const now = Date.now();
      const waitMs = Math.max(0, lastStartAt + options.minIntervalMs - now);
      lastStartAt = now + waitMs;
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      timestamps[index] = Date.now();
      results[index] = await tasks[index]();
    }
  };

  const count = Math.max(1, Math.min(options.concurrency, tasks.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return { results, timestamps };
}

// ============================================================================
// Domain Helpers: JS Heap Monitoring, Responsive Layout, Rollback Manager
// ============================================================================

export async function sampleJsHeapMB(page: Page): Promise<number | null> {
  try {
    const client = await page.context().newCDPSession(page);
    try {
      await client.send('Performance.enable').catch(() => {});
      await client.send('HeapProfiler.collectGarbage').catch(() => {});
      const res = (await client.send('Performance.getMetrics')) as {
        metrics?: Array<{ name: string; value: number }>;
      };
      const used = res.metrics?.find((m) => m.name === 'JSHeapUsedSize');
      if (used && Number.isFinite(used.value)) {
        return Math.round(used.value / 1048576);
      }
    } finally {
      await client.detach().catch(() => {});
    }
  } catch {
    // Fallback for non-CDP browsers (e.g. WebKit)
  }

  return page.evaluate(() => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return mem ? Math.round(mem.usedJSHeapSize / 1048576) : null;
  });
}

export async function measureHeapDeltaMB(
  page: Page,
  action: () => Promise<void>,
  options: { maxGrowthMB: number }
): Promise<{ beforeMB: number | null; afterMB: number | null; deltaMB: number | null }> {
  const beforeMB = await sampleJsHeapMB(page);
  await action();
  const afterMB = await sampleJsHeapMB(page);
  const deltaMB =
    beforeMB !== null && afterMB !== null ? afterMB - beforeMB : null;
  if (deltaMB !== null && deltaMB > options.maxGrowthMB) {
    throw new Error(
      `JS Heap growth ${deltaMB}MB exceeded threshold ${options.maxGrowthMB}MB (before=${beforeMB}MB, after=${afterMB}MB)`
    );
  }
  return { beforeMB, afterMB, deltaMB };
}

export interface ResponsiveLayoutReport {
  innerWidth: number;
  scrollWidth: number;
  overflowPx: number;
  bodyTextLength: number;
  headerOverlaps: string[];
}

export async function inspectResponsiveLayout(
  page: Page
): Promise<ResponsiveLayoutReport> {
  return page.evaluate(() => {
    const innerWidth = window.innerWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    const overflowPx = Math.max(0, scrollWidth - innerWidth);
    const bodyTextLength = (document.body.innerText || '').trim().length;

    const headerOverlaps: string[] = [];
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
            .slice(0, 40);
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
          }
        }
      }
    }

    return {
      innerWidth,
      scrollWidth,
      overflowPx,
      bodyTextLength,
      headerOverlaps,
    };
  });
}

export class RollbackManager {
  private readonly stack: Array<{ name: string; fn: () => Promise<void> }> = [];

  register(name: string, fn: () => Promise<void>): void {
    this.stack.push({ name, fn });
  }

  async rollbackAll(): Promise<string[]> {
    const executed: string[] = [];
    if (PMS_SAFETY_CONFIG.readOnlyMode) {
      this.stack.length = 0;
      return executed;
    }
    while (this.stack.length > 0) {
      const item = this.stack.pop()!;
      await item.fn();
      executed.push(item.name);
    }
    return executed;
  }
}

// ============================================================================
// Playwright Fixtures (CDP 9222 + StorageState Support, 1440x900 & 375x812)
// ============================================================================

interface PmsWorkerFixtures {
  pmsWorkerContext: {
    browser: Browser;
    context: BrowserContext;
    page: Page;
    isCdp: boolean;
  };
}

interface PmsTestFixtures {
  pmsPage: Page;
  safetyGuard: SafetyGuardHandle;
  rollbackManager: RollbackManager;
  navigateSafely: (routePath: string, timeoutMs?: number) => Promise<number>;
}

async function applyProjectEmulation(page: Page, projectName: string): Promise<void> {
  const isMobile375 = projectName.includes('375');
  const viewport = isMobile375
    ? { width: 375, height: 812 }
    : { width: 1440, height: 900 };

  await page.setViewportSize(viewport);

  if (PMS_SAFETY_CONFIG.useCdp) {
    let client: CDPSession | null = null;
    try {
      client = await page.context().newCDPSession(page);
      if (isMobile375) {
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
}

export const test = base.extend<PmsTestFixtures, PmsWorkerFixtures>({
  pmsWorkerContext: [
    async ({}, use, workerInfo) => {
      if (PMS_SAFETY_CONFIG.useCdp) {
        const res = await fetch(`${PMS_SAFETY_CONFIG.cdpEndpoint}/json/version`).catch(() => null);
        if (!res || !res.ok) {
          throw new Error(
            `Cannot connect to Chrome CDP at ${PMS_SAFETY_CONFIG.cdpEndpoint}. Launch isolated Chrome with --remote-debugging-port=9222 or set PMS_STORAGE_STATE.`
          );
        }
        const browser = await chromium.connectOverCDP(PMS_SAFETY_CONFIG.cdpEndpoint);
        const context = browser.contexts()[0];
        if (!context) {
          throw new Error('No open BrowserContext found on Chrome CDP 9222.');
        }
        const workerPage = await context.newPage();
        await use({ browser, context, page: workerPage, isCdp: true });
        await workerPage.close().catch(() => {});
        await browser.close().catch(() => {});
      } else {
        const useWebkit = workerInfo.project.use.browserName === 'webkit';
        const launcher = useWebkit ? webkit : chromium;
        const browser = await launcher.launch({ headless: true });
        const context = await browser.newContext({
          storageState: PMS_SAFETY_CONFIG.storageStatePath || undefined,
          viewport: workerInfo.project.use.viewport,
          userAgent: workerInfo.project.use.userAgent,
          isMobile: workerInfo.project.use.isMobile,
          hasTouch: workerInfo.project.use.hasTouch,
          deviceScaleFactor: workerInfo.project.use.deviceScaleFactor,
        });
        const workerPage = await context.newPage();
        await use({ browser, context, page: workerPage, isCdp: false });
        await workerPage.close().catch(() => {});
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      }
    },
    { scope: 'worker' },
  ],

  pmsPage: async ({ pmsWorkerContext }, use, testInfo) => {
    await applyProjectEmulation(pmsWorkerContext.page, testInfo.project.name);
    await use(pmsWorkerContext.page);
  },

  rollbackManager: async ({}, use) => {
    const manager = new RollbackManager();
    await use(manager);
    await manager.rollbackAll();
  },

  safetyGuard: async ({ pmsPage, rollbackManager }, use) => {
    const guard = await attachPmsSafetyGuard(pmsPage);
    await use(guard);
    await rollbackManager.rollbackAll();
    await guard.dispose();
    if (PMS_SAFETY_CONFIG.readOnlyMode) {
      expect(
        guard.executedMutations,
        'READ_ONLY_MODE=true must allow 0 real mutating requests'
      ).toEqual([]);
    }
  },

  navigateSafely: async ({ pmsPage, safetyGuard }, use) => {
    const fn = async (routePath: string, timeoutMs = 25_000): Promise<number> => {
      const targetUrl = `${PMS_SAFETY_CONFIG.baseUrl}${routePath}`;
      const start = Date.now();

      if (
        safetyGuard.rateLimitErrors429.length > 0 ||
        Date.now() - lastRateLimit429At < 5_000
      ) {
        await pmsPage.waitForTimeout(3500);
      }

      const currentUrl = pmsPage.url();
      let usedSpaNav = false;

      if (currentUrl.startsWith(PMS_SAFETY_CONFIG.baseUrl)) {
        const currentPath = new URL(currentUrl).pathname;
        if (currentPath !== routePath) {
          const beforeMain = await pmsPage
            .evaluate(() => (document.querySelector('main')?.innerText || '').slice(0, 120))
            .catch(() => '');
          await pmsPage.evaluate((nextPath: string) => {
            window.history.pushState({}, '', nextPath);
            window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
          }, routePath);
          await pmsPage.waitForTimeout(450);
          const afterMain = await pmsPage
            .evaluate(() => (document.querySelector('main')?.innerText || '').slice(0, 120))
            .catch(() => '');
          const afterPath = new URL(pmsPage.url()).pathname;
          if (afterPath === routePath && afterMain !== beforeMain && afterMain.length > 0) {
            usedSpaNav = true;
            await pmsPage.waitForTimeout(450);
          }
        }
      }

      if (!usedSpaNav) {
        await pmsPage.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        await pmsPage.waitForTimeout(
          currentUrl.startsWith(PMS_SAFETY_CONFIG.baseUrl) ? 1400 : 800
        );
      }

      const finalUrl = pmsPage.url();
      if (finalUrl.includes('/login') || finalUrl.includes('/sign-in')) {
        throw new Error(
          `Session redirected to login (${finalUrl}) while navigating to ${routePath}. Sign in again on Chrome 9222.`
        );
      }
      return Date.now() - start;
    };
    await use(fn);
  },
});

export { expect };
