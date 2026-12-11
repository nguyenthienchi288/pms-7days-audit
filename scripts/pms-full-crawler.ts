import { chromium, Page, Route } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { PMS_CRAWLER_CONFIG, PMS_ROUTES, PmsRouteItem } from './pms-routes.config';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseCliFilter(): { moduleFilter?: string; dryRun: boolean } {
  const args = process.argv.slice(2);
  const modArg = args.find((a) => a.startsWith('--module='));
  const dryRun = args.includes('--dry-run');
  return {
    moduleFilter: modArg ? modArg.split('=')[1] : undefined,
    dryRun,
  };
}

function redactPII(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL]')
    .replace(/\b(0|\+84)[0-9]{8,10}\b/g, '[PHONE]')
    .replace(/\b[0-9]{9,12}\b/g, '[ID_NUMBER]');
}

function isAllowedReadOnlyPost(url: string): boolean {
  return PMS_CRAWLER_CONFIG.allowedReadOnlyPostPatterns.some((pattern) =>
    url.toLowerCase().includes(pattern.toLowerCase())
  );
}

async function preCheckCdp(): Promise<void> {
  const res = await fetch(`${PMS_CRAWLER_CONFIG.cdpEndpoint}/json/version`).catch(() => null);
  if (!res || !res.ok) {
    throw new Error(
      `Khong ket noi duoc CDP tai ${PMS_CRAWLER_CONFIG.cdpEndpoint}. Hay mo Chrome voi --remote-debugging-port=9222.`
    );
  }
}

async function crawlRoutes(): Promise<void> {
  const { moduleFilter, dryRun } = parseCliFilter();
  const targetRoutes: PmsRouteItem[] = PMS_ROUTES.filter(
    (r) => r.enabled && (!moduleFilter || r.module === moduleFilter)
  );

  if (targetRoutes.length === 0) {
    throw new Error(`Khong co route nao khop voi bo loc --module=${moduleFilter || 'all'}`);
  }

  console.log(`Danh sach se quet: ${targetRoutes.length} trang.`);
  if (dryRun) {
    targetRoutes.forEach((r, idx) =>
      console.log(`${idx + 1}. [${r.module}] ${r.path} (Risk: ${r.risk})`)
    );
    return;
  }

  await preCheckCdp();

  const outRoot = path.resolve(process.cwd(), PMS_CRAWLER_CONFIG.outputDir);
  fs.mkdirSync(outRoot, { recursive: true });

  const browser = await chromium.connectOverCDP(PMS_CRAWLER_CONFIG.cdpEndpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error('Khong tim thay Browser Context dang mo.');

  const page: Page =
    context.pages().find((p) => p.url().startsWith(PMS_CRAWLER_CONFIG.baseUrl)) ||
    context.pages()[0];

  if (!page) throw new Error('Khong tim thay tab nao tren cua so Chrome 9222.');

  const initialUrl = page.url();
  let currentRouteApis: Array<{ method: string; endpoint: string; status: number }> = [];
  let currentConsoleErrors: string[] = [];
  let currentBlockedMutations: string[] = [];

  const readOnlyInterceptor = async (route: Route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    if (MUTATING_METHODS.has(method)) {
      if (method === 'POST' && isAllowedReadOnlyPost(req.url())) {
        await route.continue();
        return;
      }
      currentBlockedMutations.push(`${method} ${req.url().split('?')[0]}`);
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  };

  const onResponse = (res: any) => {
    const req = res.request();
    if (['fetch', 'xhr'].includes(req.resourceType())) {
      currentRouteApis.push({
        method: req.method(),
        endpoint: req.url().split('?')[0],
        status: res.status(),
      });
    }
  };

  const onConsole = (msg: any) => {
    if (msg.type() === 'error') {
      currentConsoleErrors.push(msg.text().slice(0, 200));
    }
  };

  await page.route('**/*', readOnlyInterceptor);
  page.on('response', onResponse);
  page.on('console', onConsole);

  const systemIndex: Array<Record<string, any>> = [];

  try {
    for (let i = 0; i < targetRoutes.length; i++) {
      const item = targetRoutes[i];
      const fullUrl = `${PMS_CRAWLER_CONFIG.baseUrl}${item.path}`;
      currentRouteApis = [];
      currentConsoleErrors = [];
      currentBlockedMutations = [];

      console.log(`[${i + 1}/${targetRoutes.length}] Dang khao sat ${item.path} ...`);
      const startTime = Date.now();

      await page.goto(fullUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      // Gioi han thoi gian cho hydration de khong treo tren cac trang co WebSocket nhu /timeline, /room-map, /admin/chat
      await Promise.race([
        page.waitForLoadState('networkidle').catch(() => {}),
        page.waitForTimeout(PMS_CRAWLER_CONFIG.hydrationTimeoutMs),
      ]);

      const finalUrl = page.url();
      const loadDurationMs = Date.now() - startTime;

      // Phat hien neu het phien dang nhap bi day ve trang login
      if (finalUrl.includes('/login') || finalUrl.includes('/sign-in')) {
        throw new Error(
          `Phien dang nhap da het han (bi chuyen huong toi ${finalUrl}). Hay dang nhap lai tren Chrome 9222 roi chay tiep.`
        );
      }

      // Kich hoat nhe lazy-load roi tra ve dau trang
      await page.evaluate(async () => {
        window.scrollTo(0, Math.min(document.body.scrollHeight, 1200));
        await new Promise((r) => setTimeout(r, 300));
        window.scrollTo(0, 0);
      });

      const pageDom = await page.evaluate(() => {
        const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .map((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120))
          .filter(Boolean);

        const tabs = Array.from(document.querySelectorAll('[role="tab"]'))
          .map((el) => ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120))
          .filter(Boolean);

        // Chi trich xuat tieu de cot (th), KHONG trich xuat du lieu dong (td) de bao mat PII va tiet kiem context
        const tables = Array.from(document.querySelectorAll('table, [role="table"], [role="grid"]'))
          .map((tbl, idx) => {
            const headers = Array.from(
              tbl.querySelectorAll('th, [role="columnheader"]')
            )
              .map((th) => ((th as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120))
              .filter(Boolean);
            return { tableIndex: idx, columns: headers };
          })
          .filter((t) => t.columns.length > 0);

        const buttons = Array.from(
          document.querySelectorAll('button, [role="button"]')
        )
          .map((el) => {
            const htmlEl = el as HTMLElement;
            const rect = htmlEl.getBoundingClientRect();
            return {
              label: (
                el.getAttribute('aria-label') ||
                el.getAttribute('title') ||
                htmlEl.innerText ||
                ''
              ).replace(/\s+/g, ' ').trim().slice(0, 120),
              testId: el.getAttribute('data-testid') || undefined,
              visible: rect.width > 0 && rect.height > 0,
            };
          })
          .filter((b) => b.visible && b.label);

        const formControls = Array.from(
          document.querySelectorAll('input, select, textarea, [role="combobox"]')
        )
          .map((el) => {
            const inp = el as HTMLInputElement;
            const rect = inp.getBoundingClientRect();
            return {
              tag: el.tagName.toLowerCase(),
              type: inp.type || undefined,
              name: inp.name || inp.id || undefined,
              placeholder: (inp.placeholder || el.getAttribute('aria-label') || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 120),
              visible: rect.width > 0 && rect.height > 0,
            };
          })
          .filter((f) => f.visible);

        const heapMB = (performance as any).memory
          ? Math.round((performance as any).memory.usedJSHeapSize / 1048576)
          : null;

        return {
          title: document.title,
          headings,
          tabs,
          tables,
          buttonCount: buttons.length,
          buttons: buttons.slice(0, 60),
          formControlCount: formControls.length,
          formControls: formControls.slice(0, 50),
          heapMB,
        };
      });

      const uniqueApis = Array.from(
        new Map(
          currentRouteApis.map((a) => [`${a.method} ${a.endpoint} [${a.status}]`, a])
        ).values()
      );

      const failedApis = uniqueApis.filter((a) => a.status >= 400);

      const moduleDir = path.join(outRoot, 'modules', item.module);
      fs.mkdirSync(moduleDir, { recursive: true });

      const detailPayload = {
        id: item.id,
        module: item.module,
        risk: item.risk,
        requestedPath: item.path,
        finalPath: new URL(finalUrl).pathname,
        redirected: new URL(finalUrl).pathname !== item.path,
        loadDurationMs,
        dom: JSON.parse(redactPII(JSON.stringify(pageDom))),
        apis: uniqueApis,
        failedApis,
        consoleErrors: currentConsoleErrors.map(redactPII),
        blockedMutations: currentBlockedMutations,
      };

      const detailFile = path.join(moduleDir, `${item.id}.json`);
      fs.writeFileSync(detailFile, JSON.stringify(detailPayload, null, 2), 'utf-8');

      if (PMS_CRAWLER_CONFIG.captureScreenshots) {
        const shotFile = path.join(moduleDir, `${item.id}.png`);
        await page.screenshot({ path: shotFile, fullPage: false });
      }

      // Ghi ban tom tat nhe vao file chi muc tong the (Tang 1)
      systemIndex.push({
        id: item.id,
        path: item.path,
        module: item.module,
        risk: item.risk,
        finalPath: detailPayload.finalPath,
        redirected: detailPayload.redirected,
        loadDurationMs,
        heapMB: pageDom.heapMB,
        headings: pageDom.headings.slice(0, 3),
        tableCount: pageDom.tables.length,
        buttonCount: pageDom.buttonCount,
        formControlCount: pageDom.formControlCount,
        apiCount: uniqueApis.length,
        failedApiCount: failedApis.length,
        consoleErrorCount: currentConsoleErrors.length,
        detailFile: `modules/${item.module}/${item.id}.json`,
      });

      // Dieu tiet toc do (Rate-limit throttling) bao ve he thong van hanh 24/7
      await page.waitForTimeout(PMS_CRAWLER_CONFIG.throttleDelayMs);
    }

    const indexPath = path.join(outRoot, 'system-index.json');
    fs.writeFileSync(
      indexPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          totalCrawled: systemIndex.length,
          routes: systemIndex,
        },
        null,
        2
      ),
      'utf-8'
    );

    console.log(`Hoan tat! File chi muc tong the: ${indexPath}`);
  } finally {
    page.off('response', onResponse);
    page.off('console', onConsole);
    await page.unroute('**/*', readOnlyInterceptor).catch(() => {});
    if (initialUrl && initialUrl.startsWith(PMS_CRAWLER_CONFIG.baseUrl)) {
      await page.goto(initialUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    }
  }
}

crawlRoutes()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Loi khi quet he thong PMS:', err.message);
    process.exit(1);
  });
