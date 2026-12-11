import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { ModuleId, PMS_ROUTES } from '../scripts/pms-routes.config';
import {
  RuleId,
  RULES_CONFIG,
  ScanOptions,
  ScanProgressEvent,
  SERVER_CONFIG,
  UI_TEXT,
  WebhookConfig,
} from './config/qa-center.config';
import { checkCdpStatus, runLiveCdpScan } from './core/bug-scanner';
import {
  loadLatestRunOrInitBaseline,
  loadWebhookConfig,
  reconcileAndPersistRun,
  saveWebhookConfig,
  sendBugReportWebhook,
} from './core/bug-tracker-and-exporter';

interface ActiveScanState {
  running: boolean;
  abortController: AbortController | null;
  lastProgress: ScanProgressEvent | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function renderDashboardHtml(): string {
  const modulesList = Array.from(new Set(PMS_ROUTES.map((r) => r.module)));
  const rulesList = Object.values(RULES_CONFIG);

  const moduleOptionsHtml = modulesList
    .map(
      (m) =>
        `<label class="chk"><input type="checkbox" name="mod" value="${escapeHtml(m)}" /> ${escapeHtml(m)}</label>`
    )
    .join('');

  const moduleFilterOptions = modulesList
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
    .join('');

  const rulesHtml = rulesList
    .map(
      (r) =>
        `<label class="chk rule-item" title="${escapeHtml(r.description)}"><input type="checkbox" name="rule" value="${escapeHtml(r.id)}" ${r.enabled ? 'checked' : ''} /> <span>[${escapeHtml(r.defaultSeverity)}] ${escapeHtml(r.id)}</span></label>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(UI_TEXT.appTitle)}</title>
  <style>
    :root {
      --bg: #f8fafc; --surface: #ffffff; --ink: #0f172a; --muted: #475569;
      --line: #cbd5e1; --line-soft: #e2e8f0;
      --p0: #dc2626; --p1: #d97706; --p2: #2563eb; --ok: #15803d;
      --btn-bg: #0f172a; --btn-ink: #ffffff;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; line-height: 1.45; overflow-x: hidden; }
    .container { max-width: 1320px; margin: 0 auto; padding: 18px 16px 48px; }
    .topbar { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; margin-bottom: 16px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
    .topbar h1 { margin: 0 0 4px; font-size: 20px; font-weight: 800; }
    .sub { color: var(--muted); font-size: 13px; }
    .pill-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pill { font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); background: #f1f5f9; }
    .pill.ok { color: var(--ok); background: #f0fdf4; border-color: #86efac; }
    .pill.warn { color: var(--p1); background: #fffbeb; border-color: #fcd34d; }
    .pill.err { color: var(--p0); background: #fef2f2; border-color: #fca5a5; }
    .bento { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
    .tile { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
    .tile .k { font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.02em; }
    .tile .v { font-size: 30px; font-weight: 800; margin-top: 6px; }
    .panel { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; margin-bottom: 16px; }
    .panel h2 { margin: 0 0 12px; font-size: 16px; font-weight: 700; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
    .btn { border: 1px solid var(--btn-bg); background: var(--btn-bg); color: var(--btn-ink); padding: 8px 14px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn.sec { background: #fff; color: var(--ink); border-color: var(--line); }
    .btn.danger { background: var(--p0); border-color: var(--p0); color: #fff; }
    .btn.ok { background: var(--ok); border-color: var(--ok); color: #fff; }
    select, input[type="text"], input[type="search"], input[type="url"] { font-family: inherit; font-size: 13px; border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; background: #fff; color: var(--ink); max-width: 100%; }
    .chk-grid { display: flex; flex-wrap: wrap; gap: 8px 14px; margin: 8px 0 12px; }
    .chk { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink); cursor: pointer; }
    details summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); margin-bottom: 8px; }
    .prog-wrap { border: 1px solid var(--line-soft); background: #f1f5f9; border-radius: 8px; padding: 10px 12px; display: none; }
    .prog-wrap.active { display: block; }
    .bar-track { width: 100%; height: 10px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin-top: 8px; }
    .bar-fill { height: 100%; width: 0%; background: var(--ink); transition: width 0.2s ease; }
    .cards { display: grid; gap: 12px; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
    .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px; border: 1px solid var(--line); background: #f8fafc; }
    .sev-P0 { color: var(--p0); background: #fef2f2; border-color: #fca5a5; }
    .sev-P1 { color: var(--p1); background: #fffbeb; border-color: #fcd34d; }
    .sev-P2 { color: var(--p2); background: #eff6ff; border-color: #93c5fd; }
    .st-NEW { color: #b91c1c; background: #fef2f2; border-color: #fca5a5; }
    .st-REOPENED { color: #9a3412; background: #fff7ed; border-color: #fdba74; }
    .st-OPEN { color: #334155; background: #f1f5f9; }
    .st-FIXED { color: var(--ok); background: #f0fdf4; border-color: #86efac; }
    .card-title { font-size: 16px; font-weight: 700; margin: 4px 0 8px; }
    .card-body { display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: start; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 6px 8px; border-radius: 6px; word-break: break-word; }
    .thumb { width: 220px; border: 2px solid var(--p0); border-radius: 8px; cursor: zoom-in; display: block; }
    .routes { font-size: 12px; color: var(--muted); margin-bottom: 6px; word-break: break-word; }
    .toast { position: fixed; right: 16px; bottom: 16px; background: var(--ink); color: #fff; padding: 10px 14px; border-radius: 8px; font-size: 13px; font-weight: 600; display: none; z-index: 9998; max-width: calc(100vw - 32px); }
    .toast.show { display: block; }
    .modal { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.85); display: none; align-items: center; justify-content: center; padding: 16px; z-index: 9999; }
    .modal.open { display: flex; }
    .modal img { max-width: 96vw; max-height: 92vh; border-radius: 8px; background: #fff; }
    @media (max-width: 760px) {
      .bento { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .card-body { grid-template-columns: 1fr; }
      .thumb { width: 100%; max-width: 340px; }
      .btn { width: 100%; text-align: center; }
      .card-head .btn { width: auto; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="topbar">
      <div>
        <h1>${escapeHtml(UI_TEXT.appTitle)}</h1>
        <div class="sub">${escapeHtml(UI_TEXT.appSubtitle)}</div>
      </div>
      <div class="pill-row">
        <span class="pill ok">${escapeHtml(UI_TEXT.badges.readOnly)}</span>
        <span id="cdpBadge" class="pill warn">[CDP: Dang kiem tra...]</span>
        <span id="runMetaBadge" class="pill">[Run: ...]</span>
      </div>
    </div>

    <div class="bento">
      <div class="tile"><div class="k">${escapeHtml(UI_TEXT.kpiLabels.totalActive)}</div><div id="kpiActive" class="v">0</div></div>
      <div class="tile"><div class="k">${escapeHtml(UI_TEXT.kpiLabels.p0Critical)}</div><div id="kpiP0" class="v" style="color:var(--p0)">0</div></div>
      <div class="tile"><div class="k">${escapeHtml(UI_TEXT.kpiLabels.newOrReopened)}</div><div id="kpiNew" class="v" style="color:var(--p1)">0</div></div>
      <div class="tile"><div class="k">${escapeHtml(UI_TEXT.kpiLabels.fixedCount)}</div><div id="kpiFixed" class="v" style="color:var(--ok)">0</div></div>
    </div>

    <div class="panel">
      <h2>Bang dieu khien Quet loi & Xuat bao cao</h2>
      <div class="row">
        <button id="btnScanAll" class="btn" type="button">${escapeHtml(UI_TEXT.controls.scanAllBtn)}</button>
        <button id="btnScanModule" class="btn sec" type="button">${escapeHtml(UI_TEXT.controls.scanModuleBtn)}</button>
        <button id="btnReverify" class="btn sec" type="button">${escapeHtml(UI_TEXT.controls.reverifyBtn)}</button>
        <button id="btnStopScan" class="btn danger" type="button" disabled>${escapeHtml(UI_TEXT.controls.stopScanBtn)}</button>
      </div>
      <div class="row">
        <label class="chk">Khung nhin:
          <select id="viewportMode">
            <option value="both">Ca Desktop (1440x900) & Mobile (375x812)</option>
            <option value="desktop-only">Chi Desktop (1440x900)</option>
            <option value="mobile-only">Chi Safari iPhone 11 (375x812)</option>
          </select>
        </label>
        <label class="chk"><input id="coldLoadMode" type="checkbox" /> Bat che do Cold-Load (gian cach 2200ms de do Waterfall)</label>
      </div>
      <details>
        <summary>Chon phan he quet & Bat/Tat 10 luat do loi</summary>
        <div style="font-size:12px;font-weight:700;margin-bottom:4px">Phan he (dung cho nut "${escapeHtml(UI_TEXT.controls.scanModuleBtn)}"):</div>
        <div class="chk-grid">${moduleOptionsHtml}</div>
        <div style="font-size:12px;font-weight:700;margin-bottom:4px">10 Luat kiem tra tu dong:</div>
        <div class="chk-grid">${rulesHtml}</div>
      </details>

      <div id="progWrap" class="prog-wrap">
        <div id="progText" style="font-size:13px;font-weight:600">Dang chuan bi...</div>
        <div class="bar-track"><div id="progBar" class="bar-fill"></div></div>
      </div>

      <div class="row" style="margin-top:12px;margin-bottom:0">
        <button id="btnCopySummary" class="btn ok" type="button">${escapeHtml(UI_TEXT.controls.copySummaryBtn)}</button>
        <a class="btn sec" href="/api/export/html" download style="text-decoration:none">${escapeHtml(UI_TEXT.controls.exportHtmlBtn)}</a>
        <a class="btn sec" href="/api/export/csv" download style="text-decoration:none">${escapeHtml(UI_TEXT.controls.exportCsvBtn)}</a>
      </div>
    </div>

    <div class="panel">
      <details>
        <summary>Cau hinh & Gui Webhook tu dong cho nhom Developer (Lark / Telegram / Discord / Generic)</summary>
        <div class="row">
          <select id="whProvider">
            <option value="lark">Lark Bot</option>
            <option value="telegram">Telegram Bot</option>
            <option value="discord">Discord / Slack</option>
            <option value="generic">Generic JSON</option>
          </select>
          <input id="whUrl" type="url" placeholder="https://open.larksuite.com/open-apis/bot/v2/hook/..." style="flex:1;min-width:220px" />
          <input id="whChatId" type="text" placeholder="Telegram Chat ID (neu chon Telegram)" style="min-width:160px" />
          <select id="whMinSev">
            <option value="P0">Tu [P0]</option>
            <option value="P1">Tu [P1] tro len</option>
            <option value="P2">Tat ca [P0/P1/P2]</option>
          </select>
          <label class="chk"><input id="whIncludeFixed" type="checkbox" checked /> Kem tin [FIXED]</label>
        </div>
        <div class="row" style="margin-bottom:0">
          <button id="btnSaveWebhook" class="btn sec" type="button">${escapeHtml(UI_TEXT.controls.saveWebhookBtn)}</button>
          <button id="btnTestWebhook" class="btn sec" type="button">${escapeHtml(UI_TEXT.controls.testWebhookBtn)}</button>
          <button id="btnSendWebhook" class="btn" type="button">${escapeHtml(UI_TEXT.controls.sendWebhookBtn)}</button>
        </div>
      </details>
    </div>

    <div class="panel">
      <div class="row" style="margin-bottom:0">
        <select id="fSev">
          <option value="">Tat ca muc do</option>
          <option value="P0">[P0]</option>
          <option value="P1">[P1]</option>
          <option value="P2">[P2]</option>
        </select>
        <select id="fStatus">
          <option value="">Tat ca trang thai</option>
          <option value="NEW">[NEW]</option>
          <option value="REOPENED">[REOPENED]</option>
          <option value="OPEN">[OPEN]</option>
          <option value="FIXED">[FIXED]</option>
        </select>
        <select id="fModule">
          <option value="">Tat ca phan he</option>
          <option value="global">global (Master Ticket)</option>
          ${moduleFilterOptions}
        </select>
        <input id="fSearch" type="search" placeholder="Tim theo route, ma luat, chi tiet..." style="flex:1;min-width:180px" />
      </div>
    </div>

    <div id="cards" class="cards"></div>
  </div>

  <div id="modal" class="modal"><img id="modalImg" alt="Anh khoanh do phong to" /></div>
  <div id="toast" class="toast"></div>

  <script>
    let currentReport = null;
    let sseSource = null;

    const el = (id) => document.getElementById(id);
    const modal = el('modal');
    const modalImg = el('modalImg');
    modal.addEventListener('click', () => modal.classList.remove('open'));

    function showToast(msg) {
      const t = el('toast');
      t.textContent = msg;
      t.classList.add('show');
      setTimeout(() => t.classList.remove('show'), 2800);
    }

    function esc(s) {
      return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function setScanningState(running) {
      el('btnScanAll').disabled = running;
      el('btnScanModule').disabled = running;
      el('btnReverify').disabled = running;
      el('btnStopScan').disabled = !running;
      el('progWrap').classList.toggle('active', running);
    }

    function collectRuleOverrides() {
      const out = {};
      document.querySelectorAll('input[name="rule"]').forEach((cb) => {
        out[cb.value] = cb.checked;
      });
      return out;
    }

    function collectSelectedModules() {
      const mods = [];
      document.querySelectorAll('input[name="mod"]:checked').forEach((cb) => mods.push(cb.value));
      return mods;
    }

    function renderTickets() {
      if (!currentReport) return;
      const sev = el('fSev').value;
      const st = el('fStatus').value;
      const mod = el('fModule').value;
      const q = (el('fSearch').value || '').toLowerCase();

      const filtered = (currentReport.tickets || []).filter((t) => {
        if (sev && t.severity !== sev) return false;
        if (st && t.status !== st) return false;
        if (mod && t.module !== mod) return false;
        if (q && !(t.title + ' ' + t.ruleId + ' ' + t.detail + ' ' + t.affectedRoutes.join(' ')).toLowerCase().includes(q)) {
          return false;
        }
        return true;
      });

      const cards = el('cards');
      cards.innerHTML = '';
      if (filtered.length === 0) {
        cards.innerHTML = '<div class="card">Khong co phieu loi nao khop voi bo loc hien tai.</div>';
        return;
      }

      for (const t of filtered) {
        const card = document.createElement('div');
        card.className = 'card';
        let imgHtml = '';
        if (t.screenshotFile) {
          imgHtml = '<img class="thumb" src="/api/screenshots/' + encodeURIComponent(t.screenshotFile) + '" alt="Bug screenshot" />';
        } else if (t.screenshotBase64) {
          imgHtml = '<img class="thumb" src="data:image/jpeg;base64,' + t.screenshotBase64 + '" alt="Bug screenshot" />';
        }
        card.innerHTML =
          '<div class="card-head">' +
            '<div class="badges">' +
              '<span class="badge sev-' + t.severity + '">[' + t.severity + ']</span>' +
              '<span class="badge st-' + t.status + '">[' + t.status + ']</span>' +
              '<span class="badge">[' + esc(t.ruleId) + ']</span>' +
              '<span class="badge">' + esc(t.module) + ' | ' + esc(t.viewport) + '</span>' +
              '<span class="badge">Seen: ' + t.seenCount + 'x</span>' +
            '</div>' +
            '<button type="button" class="btn sec copy-ticket">Copy phieu loi</button>' +
          '</div>' +
          '<div class="card-title">' + esc(t.title) + '</div>' +
          '<div class="card-body">' +
            '<div>' +
              '<div class="routes"><strong>Route (' + t.affectedCount + '):</strong> ' + esc(t.affectedRoutes.join(', ')) + '</div>' +
              '<p style="margin:6px 0"><strong>Chi tiet:</strong> ' + esc(t.detail) + '</p>' +
              '<p style="margin:6px 0"><strong>De xuat sua:</strong> ' + esc(t.suggestedFix) + '</p>' +
              '<div class="mono">Selector / API: ' + esc(t.selectorOrApi) + '</div>' +
            '</div>' +
            imgHtml +
          '</div>';
        card.querySelector('.copy-ticket').addEventListener('click', async () => {
          await navigator.clipboard.writeText(t.devTicketText);
          showToast('Da copy phieu [' + t.severity + '] [' + t.ruleId + '] cho Developer.');
        });
        const thumb = card.querySelector('.thumb');
        if (thumb) {
          thumb.addEventListener('click', () => {
            modalImg.src = thumb.src;
            modal.classList.add('open');
          });
        }
        cards.appendChild(card);
      }
    }

    async function refreshStatus() {
      const res = await fetch('/api/status');
      const data = await res.json();
      currentReport = data.report;

      const cdpBadge = el('cdpBadge');
      if (data.cdp && data.cdp.connected) {
        cdpBadge.className = 'pill ok';
        cdpBadge.textContent = '[CDP 9222: SAN SANG]';
      } else {
        cdpBadge.className = 'pill err';
        cdpBadge.textContent = '[CDP 9222: CHUA MO]';
      }

      el('runMetaBadge').textContent = '[' + currentReport.runId + ' | ' + currentReport.sourceMode + ']';
      el('kpiActive').textContent = String(currentReport.stats.activeTickets);
      el('kpiP0').textContent = String(currentReport.stats.bySeverity.P0);
      el('kpiNew').textContent = String(currentReport.stats.byStatus.NEW + currentReport.stats.byStatus.REOPENED);
      el('kpiFixed').textContent = String(currentReport.stats.byStatus.FIXED);

      if (data.webhook) {
        el('whProvider').value = data.webhook.provider || 'lark';
        el('whUrl').value = data.webhook.webhookUrl || '';
        el('whChatId').value = data.webhook.telegramChatId || '';
        el('whMinSev').value = data.webhook.minSeverity || 'P1';
        el('whIncludeFixed').checked = data.webhook.includeFixed !== false;
      }

      setScanningState(Boolean(data.scanRunning));
      renderTickets();
    }

    function connectProgressStream() {
      if (sseSource) sseSource.close();
      sseSource = new EventSource('/api/scan/stream');
      sseSource.onmessage = (ev) => {
        const data = JSON.parse(ev.data);
        const pct = data.totalRoutes > 0 ? Math.round((data.currentIndex / data.totalRoutes) * 100) : 0;
        el('progText').textContent = data.message + ' (' + data.issuesFoundSoFar + ' phat hien)';
        el('progBar').style.width = pct + '%';
        if (data.type === 'complete' || data.type === 'stopped' || data.type === 'error') {
          setScanningState(false);
          refreshStatus();
          showToast(data.message);
        }
      };
    }

    async function startScan(scope) {
      const moduleIds = collectSelectedModules();
      if (scope === 'modules' && moduleIds.length === 0) {
        showToast('Hay mo muc chon phan he va tick it nhat 1 phan he.');
        return;
      }
      setScanningState(true);
      el('progText').textContent = 'Dang ket noi Chrome CDP 9222...';
      el('progBar').style.width = '2%';
      const res = await fetch('/api/scan/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          moduleIds,
          viewportMode: el('viewportMode').value,
          coldLoadMode: el('coldLoadMode').checked,
          enabledRules: collectRuleOverrides(),
        }),
      });
      const out = await res.json();
      if (!res.ok) {
        setScanningState(false);
        showToast(out.error || 'Khong bat dau quet duoc.');
      }
    }

    async function submitWebhook(action) {
      const res = await fetch('/api/webhook/test-or-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          config: {
            provider: el('whProvider').value,
            webhookUrl: el('whUrl').value.trim(),
            telegramChatId: el('whChatId').value.trim(),
            minSeverity: el('whMinSev').value,
            includeFixed: el('whIncludeFixed').checked,
          },
        }),
      });
      const out = await res.json();
      showToast(out.message || 'Da xu ly Webhook.');
    }

    el('btnScanAll').addEventListener('click', () => startScan('all'));
    el('btnScanModule').addEventListener('click', () => startScan('modules'));
    el('btnReverify').addEventListener('click', () => startScan('reverify-open'));
    el('btnStopScan').addEventListener('click', async () => {
      await fetch('/api/scan/stop', { method: 'POST' });
      showToast('Da gui lenh dung quet an toan...');
    });
    el('btnCopySummary').addEventListener('click', async () => {
      if (!currentReport) return;
      await navigator.clipboard.writeText(currentReport.summaryReportText);
      showToast('Da copy bao cao tong hop.');
    });
    el('btnSaveWebhook').addEventListener('click', () => submitWebhook('save'));
    el('btnTestWebhook').addEventListener('click', () => submitWebhook('test'));
    el('btnSendWebhook').addEventListener('click', () => submitWebhook('send'));

    ['fSev', 'fStatus', 'fModule'].forEach((id) => el(id).addEventListener('change', renderTickets));
    el('fSearch').addEventListener('input', renderTickets);

    connectProgressStream();
    refreshStatus();
  </script>
</body>
</html>`;
}

export function createQaServer(): {
  server: http.Server;
  closeAll: () => Promise<void>;
} {
  const scanState: ActiveScanState = {
    running: false,
    abortController: null,
    lastProgress: null,
  };
  const sseClients = new Set<http.ServerResponse>();

  const broadcastProgress = (ev: ScanProgressEvent) => {
    scanState.lastProgress = ev;
    const chunk = `data: ${JSON.stringify(ev)}\n\n`;
    for (const client of sseClients) {
      client.write(chunk);
    }
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/') {
        const html = renderDashboardHtml();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const [cdp, report] = await Promise.all([
          checkCdpStatus(),
          Promise.resolve(loadLatestRunOrInitBaseline()),
        ]);
        const webhook = loadWebhookConfig();
        sendJson(res, 200, {
          cdp,
          scanRunning: scanState.running,
          lastProgress: scanState.lastProgress,
          report,
          webhook,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/scan/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        if (scanState.lastProgress) {
          res.write(`data: ${JSON.stringify(scanState.lastProgress)}\n\n`);
        }
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/scan/start') {
        if (scanState.running) {
          sendJson(res, 409, { error: 'Tien trinh quet dang chay.' });
          return;
        }
        const body = await readJsonBody(req);
        const options: ScanOptions = {
          scope:
            body.scope === 'modules' ||
            body.scope === 'routes' ||
            body.scope === 'reverify-open'
              ? body.scope
              : 'all',
          moduleIds: Array.isArray(body.moduleIds)
            ? (body.moduleIds as ModuleId[])
            : undefined,
          routeIds: Array.isArray(body.routeIds)
            ? (body.routeIds as string[])
            : undefined,
          viewportMode:
            body.viewportMode === 'desktop-only' || body.viewportMode === 'mobile-only'
              ? body.viewportMode
              : 'both',
          coldLoadMode: Boolean(body.coldLoadMode),
          enabledRules:
            body.enabledRules && typeof body.enabledRules === 'object'
              ? (body.enabledRules as Partial<Record<RuleId, boolean>>)
              : undefined,
        };

        const cdp = await checkCdpStatus();
        if (!cdp.connected) {
          sendJson(res, 503, {
            error: `Chua ket noi duoc Chrome CDP tai ${SERVER_CONFIG.cdpEndpoint}. Hay mo Chrome --remote-debugging-port=9222 truoc.`,
          });
          return;
        }

        const latest = loadLatestRunOrInitBaseline();
        const openRoutePaths = Array.from(
          new Set(
            latest.tickets
              .filter((t) => t.status !== 'FIXED')
              .flatMap((t) => t.affectedRoutes)
          )
        );

        const controller = new AbortController();
        scanState.running = true;
        scanState.abortController = controller;
        const startedAt = new Date().toISOString();

        sendJson(res, 202, { started: true });

        void runLiveCdpScan(options, {
          openRoutePaths,
          signal: controller.signal,
          onProgress: broadcastProgress,
        })
          .then((result) => {
            const finishedAt = new Date().toISOString();
            const persisted = reconcileAndPersistRun({
              sourceMode: 'live-cdp',
              startedAt,
              finishedAt,
              viewportMode: options.viewportMode,
              coldLoadMode: options.coldLoadMode,
              scannedRoutePaths: result.scannedRoutePaths,
              enabledRuleIds: result.enabledRuleIds,
              issues: result.issues,
              blockedMutationsCount: result.blockedMutationsCount,
              blockedSocketConsoleCount: result.blockedSocketConsoleCount,
            });
            broadcastProgress({
              type: result.aborted ? 'stopped' : 'complete',
              currentIndex: result.scannedRoutePaths.length,
              totalRoutes: result.scannedRoutePaths.length,
              issuesFoundSoFar: persisted.stats.activeTickets,
              message: result.aborted
                ? `Da dung quet an toan sau ${result.scannedRoutePaths.length} trang.`
                : `Hoan tat quet ${result.scannedRoutePaths.length} trang: Active=${persisted.stats.activeTickets}, FIXED=${persisted.stats.byStatus.FIXED}.`,
              timestamp: finishedAt,
            });
          })
          .catch((err) => {
            broadcastProgress({
              type: 'error',
              currentIndex: 0,
              totalRoutes: 0,
              issuesFoundSoFar: 0,
              message: `Loi quet CDP: ${(err as Error).message}`,
              timestamp: new Date().toISOString(),
            });
          })
          .finally(() => {
            scanState.running = false;
            scanState.abortController = null;
          });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/scan/stop') {
        if (scanState.running && scanState.abortController) {
          scanState.abortController.abort();
          sendJson(res, 200, { stopping: true });
        } else {
          sendJson(res, 200, { stopping: false });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/webhook/test-or-send') {
        const body = await readJsonBody(req);
        const cfg = saveWebhookConfig((body.config || {}) as WebhookConfig);
        const action = String(body.action || 'save');
        if (action === 'save') {
          sendJson(res, 200, { ok: true, message: 'Da luu cau hinh Webhook cuc bo.', config: cfg });
          return;
        }
        const report = loadLatestRunOrInitBaseline();
        const result = await sendBugReportWebhook(cfg, report, action === 'test');
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/export/html') {
        loadLatestRunOrInitBaseline();
        const filePath = path.resolve(
          process.cwd(),
          SERVER_CONFIG.reportsDir,
          SERVER_CONFIG.exportHtmlFile
        );
        const content = fs.readFileSync(filePath, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="${SERVER_CONFIG.exportHtmlFile}"`,
        });
        res.end(content);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/export/csv') {
        loadLatestRunOrInitBaseline();
        const filePath = path.resolve(
          process.cwd(),
          SERVER_CONFIG.reportsDir,
          SERVER_CONFIG.exportCsvFile
        );
        const content = fs.readFileSync(filePath, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${SERVER_CONFIG.exportCsvFile}"`,
        });
        res.end(content);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/screenshots/')) {
        const rawName = decodeURIComponent(pathname.slice('/api/screenshots/'.length));
        const safeBase = path.basename(rawName);
        if (!safeBase || safeBase !== rawName || !/^[a-z0-9._-]+$/i.test(safeBase)) {
          sendJson(res, 400, { error: 'Invalid screenshot filename' });
          return;
        }
        const shotPath = path.resolve(
          process.cwd(),
          SERVER_CONFIG.screenshotsDir,
          safeBase
        );
        if (!fs.existsSync(shotPath)) {
          sendJson(res, 404, { error: 'Screenshot not found' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(fs.readFileSync(shotPath));
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
  });

  const closeAll = async () => {
    if (scanState.abortController) {
      scanState.abortController.abort();
    }
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { server, closeAll };
}

if (require.main === module) {
  loadLatestRunOrInitBaseline();
  const { server } = createQaServer();
  server.listen(SERVER_CONFIG.port, SERVER_CONFIG.host, () => {
    console.log(
      `${UI_TEXT.appTitle} dang chay tai http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port} (READ_ONLY_MODE=true)`
    );
  });
}
