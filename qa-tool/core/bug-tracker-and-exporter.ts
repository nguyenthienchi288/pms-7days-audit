import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  BugLedger,
  BugStatus,
  BugTicket,
  DEFAULT_WEBHOOK_CONFIG,
  DetectedIssue,
  RuleId,
  RunSummaryStats,
  ScanRunReport,
  scrubObjectDeep,
  scrubPiiAndSecrets,
  SERVER_CONFIG,
  Severity,
  TICKET_TEMPLATES,
  UI_TEXT,
  ViewportMode,
  WebhookConfig,
} from '../config/qa-center.config';
import { buildOfflineBaselineIssues } from './bug-scanner';

export interface ReconcileInput {
  sourceMode: 'live-cdp' | 'offline-baseline';
  startedAt: string;
  finishedAt: string;
  viewportMode: ViewportMode;
  coldLoadMode: boolean;
  scannedRoutePaths: string[];
  enabledRuleIds: RuleId[];
  issues: DetectedIssue[];
  blockedMutationsCount: number;
  blockedSocketConsoleCount: number;
}

function getReportsDir(): string {
  const dir = path.resolve(process.cwd(), SERVER_CONFIG.reportsDir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function computeFingerprint(ruleId: RuleId, scopeKey: string): string {
  return crypto
    .createHash('sha256')
    .update(`${ruleId}::${scopeKey}`)
    .digest('hex')
    .slice(0, 12);
}

function renderTemplate(tpl: string, vars: Record<string, string | number>): string {
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{{${k}}}`).join(String(v));
  }
  return scrubPiiAndSecrets(out);
}

function formatDevTicketText(ticket: Omit<BugTicket, 'devTicketText'>): string {
  const routesDisplay =
    ticket.affectedRoutes.length <= 8
      ? ticket.affectedRoutes.join(', ')
      : `${ticket.affectedRoutes.slice(0, 8).join(', ')} (+${ticket.affectedRoutes.length - 8} trang khac)`;
  return renderTemplate(TICKET_TEMPLATES.devTicketBody, {
    severity: ticket.severity,
    status: ticket.status,
    ruleId: ticket.ruleId,
    title: ticket.title,
    module: ticket.module,
    viewport: ticket.viewport,
    affectedCount: ticket.affectedCount,
    affectedRoutes: routesDisplay,
    selectorOrApi: ticket.selectorOrApi,
    detail: ticket.detail,
    suggestedFix: ticket.suggestedFix,
    fingerprint: ticket.fingerprint,
    firstSeenAt: ticket.firstSeenAt,
    lastSeenAt: ticket.lastSeenAt,
  });
}

function buildSummaryReportText(report: Omit<ScanRunReport, 'summaryReportText'>): string {
  const header = renderTemplate(TICKET_TEMPLATES.summaryHeader, { runId: report.runId });
  const lines: string[] = [
    header,
    `Che do: ${report.sourceMode} | READ_ONLY_MODE=true | Khung nhin: ${report.viewportMode}`,
    `Thoi diem: ${report.finishedAt} | So trang quet: ${report.stats.routesScanned}/43 | Thoi gian: ${report.durationMs}ms`,
    `Tong ket: Active=${report.stats.activeTickets} (P0=${report.stats.bySeverity.P0}, P1=${report.stats.bySeverity.P1}, P2=${report.stats.bySeverity.P2}) | NEW=${report.stats.byStatus.NEW} | OPEN=${report.stats.byStatus.OPEN} | REOPENED=${report.stats.byStatus.REOPENED} | FIXED=${report.stats.byStatus.FIXED}`,
    `An toan 24/7: Da chan ${report.stats.blockedMutationsCount} request ghi | Bo qua ${report.stats.blockedSocketConsoleCount} Socket.IO abort`,
    '',
    'DANH SACH PHIEU LOI CAN XU LY:',
  ];

  const active = report.tickets.filter((t) => t.status !== 'FIXED');
  if (active.length === 0) {
    lines.push('- Khong ghi nhan loi dang mo nao trong pham vi quet.');
  } else {
    for (let i = 0; i < active.length; i++) {
      const t = active[i];
      lines.push(
        `${i + 1}. [${t.severity}] [${t.status}] [${t.ruleId}] ${t.title} (${t.affectedCount} trang: ${t.affectedRoutes.slice(0, 4).join(', ')}${t.affectedRoutes.length > 4 ? '...' : ''})`
      );
      lines.push(`   Chi tiet: ${t.detail}`);
      lines.push(`   De xuat: ${t.suggestedFix}`);
    }
  }

  const fixed = report.tickets.filter((t) => t.status === 'FIXED');
  if (fixed.length > 0) {
    lines.push('');
    lines.push('LOI DA DUOC SUA TRONG DOT QUET NAY (FIXED):');
    for (const f of fixed) {
      lines.push(`- [FIXED] [${f.severity}] [${f.ruleId}] ${f.title} (Fixed luc ${f.fixedAt})`);
    }
  }

  return scrubPiiAndSecrets(lines.join('\n'));
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeCsvCell(raw: string | number | null | undefined): string {
  const s = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildCsvContent(report: ScanRunReport): string {
  const headerLine = UI_TEXT.csvHeaders.map((h) => escapeCsvCell(h)).join(',');
  const rows = report.tickets.map((t) =>
    [
      t.fingerprint,
      t.status,
      t.severity,
      t.ruleId,
      t.module,
      t.viewport,
      t.affectedCount,
      t.affectedRoutes.join(' ; '),
      t.title,
      t.detail,
      t.selectorOrApi,
      t.suggestedFix,
      t.firstSeenAt,
      t.lastSeenAt,
      t.fixedAt || '',
    ]
      .map((cell) => escapeCsvCell(cell))
      .join(',')
  );
  // UTF-8 BOM for clean Vietnamese rendering in Microsoft Excel
  return `\uFEFF${[headerLine, ...rows].join('\r\n')}\r\n`;
}

export function buildMarkdownReport(report: ScanRunReport): string {
  const lines: string[] = [
    `# ${UI_TEXT.appTitle} - Bao cao Kiem thu (${report.runId})`,
    '',
    `- **Thoi diem:** ${report.finishedAt}`,
    `- **Che do:** \`${report.sourceMode}\` | \`READ_ONLY_MODE=true\` | Viewport: \`${report.viewportMode}\``,
    `- **Pham vi quet:** ${report.stats.routesScanned}/43 routes | Thoi gian: ${report.durationMs} ms`,
    `- **Tong ket:** Active=${report.stats.activeTickets} (P0=${report.stats.bySeverity.P0}, P1=${report.stats.bySeverity.P1}, P2=${report.stats.bySeverity.P2}) | NEW=${report.stats.byStatus.NEW} | OPEN=${report.stats.byStatus.OPEN} | REOPENED=${report.stats.byStatus.REOPENED} | FIXED=${report.stats.byStatus.FIXED}`,
    '',
    '## Bang tong hop Phieu loi',
    '',
    '| Muc do | Trang thai | Ma luat | Phan he | So trang | Tieu de | Selector / API |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const t of report.tickets) {
    lines.push(
      `| [${t.severity}] | [${t.status}] | \`${t.ruleId}\` | \`${t.module}\` | ${t.affectedCount} | ${t.title.replace(/\|/g, '/')} | \`${t.selectorOrApi.replace(/\|/g, '/')}\` |`
    );
  }

  lines.push('', '## Chi tiet Phieu gui Developer', '');
  for (const t of report.tickets) {
    lines.push(`### [${t.severity}] [${t.status}] ${t.title}`);
    lines.push('```text');
    lines.push(t.devTicketText);
    lines.push('```');
    lines.push('');
  }

  return scrubPiiAndSecrets(lines.join('\n'));
}

export function buildStandaloneHtmlReport(report: ScanRunReport): string {
  const ticketsPayload = JSON.stringify(
    report.tickets.map((t) => ({
      fingerprint: t.fingerprint,
      severity: t.severity,
      status: t.status,
      ruleId: t.ruleId,
      module: t.module,
      viewport: t.viewport,
      title: t.title,
      summary: t.summary,
      detail: t.detail,
      suggestedFix: t.suggestedFix,
      affectedRoutes: t.affectedRoutes,
      affectedCount: t.affectedCount,
      selectorOrApi: t.selectorOrApi,
      devTicketText: t.devTicketText,
      screenshotBase64: t.screenshotBase64,
      firstSeenAt: t.firstSeenAt,
      lastSeenAt: t.lastSeenAt,
      fixedAt: t.fixedAt,
    }))
  ).replace(/</g, '\\u003c');

  const summaryTextJson = JSON.stringify(report.summaryReportText).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(UI_TEXT.appTitle)} - ${escapeHtml(report.runId)}</title>
  <style>
    :root {
      --bg: #f8fafc; --card: #ffffff; --text: #0f172a; --muted: #475569;
      --border: #cbd5e1; --p0: #dc2626; --p1: #d97706; --p2: #2563eb;
      --fixed: #15803d; --accent: #0f172a;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 20px 16px 48px; }
    .header { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
    .header h1 { margin: 0 0 6px; font-size: 20px; }
    .meta { color: var(--muted); font-size: 13px; }
    .bento { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
    .tile { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }
    .tile .lbl { font-size: 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; }
    .tile .val { font-size: 28px; font-weight: 800; margin-top: 4px; }
    .toolbar { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px; display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; align-items: center; }
    select, input, button { font-family: inherit; font-size: 13px; border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; background: #fff; color: var(--text); }
    button { cursor: pointer; font-weight: 600; background: var(--accent); color: #fff; border-color: var(--accent); }
    button.sec { background: #fff; color: var(--text); }
    .cards { display: grid; gap: 12px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
    .card-top { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: center; margin-bottom: 8px; }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px; border: 1px solid currentColor; }
    .sev-P0 { color: var(--p0); background: #fef2f2; }
    .sev-P1 { color: var(--p1); background: #fffbeb; }
    .sev-P2 { color: var(--p2); background: #eff6ff; }
    .st-FIXED { color: var(--fixed); background: #f0fdf4; }
    .st-NEW { color: #b91c1c; background: #fef2f2; }
    .st-REOPENED { color: #9a3412; background: #fff7ed; }
    .st-OPEN { color: #334155; background: #f1f5f9; }
    .title { font-size: 16px; font-weight: 700; margin: 4px 0 8px; }
    .grid-info { display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: start; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 6px 8px; border-radius: 6px; word-break: break-word; }
    .thumb { width: 220px; border: 2px solid var(--p0); border-radius: 6px; cursor: zoom-in; display: block; }
    .routes { font-size: 12px; color: var(--muted); margin: 6px 0; word-break: break-word; }
    .modal { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.85); display: none; align-items: center; justify-content: center; padding: 16px; z-index: 9999; }
    .modal.open { display: flex; }
    .modal img { max-width: 96vw; max-height: 92vh; border-radius: 8px; background: #fff; }
    @media (max-width: 760px) {
      .bento { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-info { grid-template-columns: 1fr; }
      .thumb { width: 100%; max-width: 340px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <h1>${escapeHtml(UI_TEXT.appTitle)} - Bao cao Doc lap</h1>
      <div class="meta">Run ID: ${escapeHtml(report.runId)} | Che do: ${escapeHtml(report.sourceMode)} | READ_ONLY_MODE=true | Thoi diem: ${escapeHtml(report.finishedAt)} | Trang quet: ${report.stats.routesScanned}/43</div>
    </div>
    <div class="bento">
      <div class="tile"><div class="lbl">${escapeHtml(UI_TEXT.kpiLabels.totalActive)}</div><div class="val">${report.stats.activeTickets}</div></div>
      <div class="tile"><div class="lbl">${escapeHtml(UI_TEXT.kpiLabels.p0Critical)}</div><div class="val" style="color:var(--p0)">${report.stats.bySeverity.P0}</div></div>
      <div class="tile"><div class="lbl">${escapeHtml(UI_TEXT.kpiLabels.newOrReopened)}</div><div class="val">${report.stats.byStatus.NEW + report.stats.byStatus.REOPENED}</div></div>
      <div class="tile"><div class="lbl">${escapeHtml(UI_TEXT.kpiLabels.fixedCount)}</div><div class="val" style="color:var(--fixed)">${report.stats.byStatus.FIXED}</div></div>
    </div>
    <div class="toolbar">
      <select id="fSev"><option value="">Tat ca muc do</option><option value="P0">[P0]</option><option value="P1">[P1]</option><option value="P2">[P2]</option></select>
      <select id="fStatus"><option value="">Tat ca trang thai</option><option value="NEW">[NEW]</option><option value="OPEN">[OPEN]</option><option value="REOPENED">[REOPENED]</option><option value="FIXED">[FIXED]</option></select>
      <input id="fSearch" type="search" placeholder="Loc theo route, ma luat, tieu de..." style="flex:1;min-width:180px" />
      <button type="button" id="copyAllBtn">${escapeHtml(UI_TEXT.controls.copySummaryBtn)}</button>
    </div>
    <div id="cards" class="cards"></div>
  </div>
  <div id="modal" class="modal"><img id="modalImg" alt="Screenshot phong to" /></div>
  <script>
    const TICKETS = ${ticketsPayload};
    const SUMMARY_TEXT = ${summaryTextJson};
    const fSev = document.getElementById('fSev');
    const fStatus = document.getElementById('fStatus');
    const fSearch = document.getElementById('fSearch');
    const cardsEl = document.getElementById('cards');
    const modal = document.getElementById('modal');
    const modalImg = document.getElementById('modalImg');

    modal.addEventListener('click', () => modal.classList.remove('open'));
    document.getElementById('copyAllBtn').addEventListener('click', async () => {
      await navigator.clipboard.writeText(SUMMARY_TEXT);
      alert('Da copy bao cao tong hop vao clipboard.');
    });

    function esc(s) {
      return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    function render() {
      const sev = fSev.value;
      const st = fStatus.value;
      const q = (fSearch.value || '').toLowerCase();
      const list = TICKETS.filter(t => {
        if (sev && t.severity !== sev) return false;
        if (st && t.status !== st) return false;
        if (q && !(t.title + ' ' + t.ruleId + ' ' + t.detail + ' ' + t.affectedRoutes.join(' ')).toLowerCase().includes(q)) return false;
        return true;
      });
      cardsEl.innerHTML = '';
      for (const t of list) {
        const div = document.createElement('div');
        div.className = 'card';
        const imgHtml = t.screenshotBase64
          ? '<img class="thumb" src="data:image/jpeg;base64,' + t.screenshotBase64 + '" data-zoom="1" alt="Bug screenshot" />'
          : '';
        div.innerHTML =
          '<div class="card-top">' +
            '<div class="badges">' +
              '<span class="badge sev-' + t.severity + '">[' + t.severity + ']</span>' +
              '<span class="badge st-' + t.status + '">[' + t.status + ']</span>' +
              '<span class="badge">[' + esc(t.ruleId) + ']</span>' +
              '<span class="badge">' + esc(t.module) + ' | ' + esc(t.viewport) + '</span>' +
            '</div>' +
            '<button type="button" class="sec copy-btn">Copy phieu loi</button>' +
          '</div>' +
          '<div class="title">' + esc(t.title) + '</div>' +
          '<div class="grid-info">' +
            '<div>' +
              '<div class="routes"><strong>Trang anh huong (' + t.affectedCount + '):</strong> ' + esc(t.affectedRoutes.join(', ')) + '</div>' +
              '<p style="margin:6px 0"><strong>Chi tiet:</strong> ' + esc(t.detail) + '</p>' +
              '<p style="margin:6px 0"><strong>De xuat sua:</strong> ' + esc(t.suggestedFix) + '</p>' +
              '<div class="mono">Selector / API: ' + esc(t.selectorOrApi) + '</div>' +
            '</div>' +
            imgHtml +
          '</div>';
        div.querySelector('.copy-btn').addEventListener('click', async () => {
          await navigator.clipboard.writeText(t.devTicketText);
        });
        const thumb = div.querySelector('.thumb');
        if (thumb) {
          thumb.addEventListener('click', () => {
            modalImg.src = thumb.src;
            modal.classList.add('open');
          });
        }
        cardsEl.appendChild(div);
      }
    }
    fSev.addEventListener('change', render);
    fStatus.addEventListener('change', render);
    fSearch.addEventListener('input', render);
    render();
  </script>
</body>
</html>
`;
}

export function reconcileAndPersistRun(input: ReconcileInput): ScanRunReport {
  const reportsDir = getReportsDir();
  const ledgerPath = path.join(reportsDir, SERVER_CONFIG.ledgerFile);
  const latestRunPath = path.join(reportsDir, SERVER_CONFIG.latestRunFile);
  const htmlPath = path.join(reportsDir, SERVER_CONFIG.exportHtmlFile);
  const csvPath = path.join(reportsDir, SERVER_CONFIG.exportCsvFile);
  const mdPath = path.join(reportsDir, SERVER_CONFIG.exportMdFile);

  const prevLedger: BugLedger = fs.existsSync(ledgerPath)
    ? (JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as BugLedger)
    : { updatedAt: input.finishedAt, lastRunId: '', ticketsByFingerprint: {} };

  const scannedSet = new Set(input.scannedRoutePaths);
  const enabledSet = new Set(input.enabledRuleIds);
  const nowIso = input.finishedAt;
  const runId = `QA-${nowIso.replace(/[-:T]/g, '').slice(0, 14)}`;

  const nextMap: Record<string, BugTicket> = { ...prevLedger.ticketsByFingerprint };
  const currentFingerprints = new Set<string>();

  for (const rawIssue of input.issues) {
    const issue = scrubObjectDeep(rawIssue);
    const fp = computeFingerprint(issue.ruleId, issue.scopeKey);
    currentFingerprints.add(fp);
    const prev = prevLedger.ticketsByFingerprint[fp];

    let status: BugStatus;
    let firstSeenAt = nowIso;
    let seenCount = 1;
    if (!prev) {
      status = 'NEW';
    } else if (prev.status === 'FIXED') {
      status = 'REOPENED';
      firstSeenAt = prev.firstSeenAt;
      seenCount = prev.seenCount + 1;
    } else {
      status = 'OPEN';
      firstSeenAt = prev.firstSeenAt;
      seenCount = prev.seenCount + 1;
    }

    const baseTicket: Omit<BugTicket, 'devTicketText'> = {
      ...issue,
      fingerprint: fp,
      status,
      firstSeenAt,
      lastSeenAt: nowIso,
      fixedAt: null,
      seenCount,
    };

    nextMap[fp] = {
      ...baseTicket,
      devTicketText: formatDevTicketText(baseTicket),
    };
  }

  // Mark previously active tickets as FIXED if all their affected routes were re-scanned with rule enabled
  for (const [fp, prev] of Object.entries(prevLedger.ticketsByFingerprint)) {
    if (currentFingerprints.has(fp)) continue;
    const ruleWasEnabled = enabledSet.has(prev.ruleId);
    const allRoutesRescanned =
      prev.affectedRoutes.length > 0 &&
      prev.affectedRoutes.every((rp) => scannedSet.has(rp));

    if (
      ruleWasEnabled &&
      allRoutesRescanned &&
      (prev.status === 'NEW' || prev.status === 'OPEN' || prev.status === 'REOPENED')
    ) {
      const updatedBase: Omit<BugTicket, 'devTicketText'> = {
        ...prev,
        status: 'FIXED',
        fixedAt: nowIso,
      };
      nextMap[fp] = {
        ...updatedBase,
        devTicketText: formatDevTicketText(updatedBase),
      };
    }
  }

  const sevRank: Record<Severity, number> = { P0: 0, P1: 1, P2: 2 };
  const statusRank: Record<BugStatus, number> = {
    NEW: 0,
    REOPENED: 1,
    OPEN: 2,
    FIXED: 3,
  };

  const allTickets = Object.values(nextMap).sort((a, b) => {
    const stDiff = statusRank[a.status] - statusRank[b.status];
    if (stDiff !== 0) return stDiff;
    const svDiff = sevRank[a.severity] - sevRank[b.severity];
    if (svDiff !== 0) return svDiff;
    return b.affectedCount - a.affectedCount;
  });

  const stats: RunSummaryStats = {
    totalTickets: allTickets.length,
    activeTickets: allTickets.filter((t) => t.status !== 'FIXED').length,
    bySeverity: { P0: 0, P1: 0, P2: 0 },
    byStatus: { NEW: 0, OPEN: 0, REOPENED: 0, FIXED: 0 },
    routesScanned: input.scannedRoutePaths.length,
    blockedMutationsCount: input.blockedMutationsCount,
    blockedSocketConsoleCount: input.blockedSocketConsoleCount,
  };

  for (const t of allTickets) {
    stats.byStatus[t.status]++;
    if (t.status !== 'FIXED') {
      stats.bySeverity[t.severity]++;
    }
  }

  const durationMs = Math.max(
    0,
    Date.parse(input.finishedAt) - Date.parse(input.startedAt)
  );

  const partialReport: Omit<ScanRunReport, 'summaryReportText'> = {
    runId,
    sourceMode: input.sourceMode,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    durationMs,
    viewportMode: input.viewportMode,
    coldLoadMode: input.coldLoadMode,
    readOnlyVerified: true,
    scannedRoutePaths: input.scannedRoutePaths,
    enabledRuleIds: input.enabledRuleIds,
    stats,
    tickets: allTickets,
  };

  const report: ScanRunReport = scrubObjectDeep({
    ...partialReport,
    summaryReportText: buildSummaryReportText(partialReport),
  });

  const nextLedger: BugLedger = {
    updatedAt: nowIso,
    lastRunId: runId,
    ticketsByFingerprint: nextMap,
  };

  fs.writeFileSync(ledgerPath, JSON.stringify(nextLedger, null, 2), 'utf-8');
  fs.writeFileSync(latestRunPath, JSON.stringify(report, null, 2), 'utf-8');
  fs.writeFileSync(htmlPath, buildStandaloneHtmlReport(report), 'utf-8');
  fs.writeFileSync(csvPath, buildCsvContent(report), 'utf-8');
  fs.writeFileSync(mdPath, buildMarkdownReport(report), 'utf-8');

  return report;
}

export function loadLatestRunOrInitBaseline(): ScanRunReport {
  const latestRunPath = path.join(getReportsDir(), SERVER_CONFIG.latestRunFile);
  if (fs.existsSync(latestRunPath)) {
    return JSON.parse(fs.readFileSync(latestRunPath, 'utf-8')) as ScanRunReport;
  }
  const now = new Date().toISOString();
  const baseline = buildOfflineBaselineIssues();
  return reconcileAndPersistRun({
    sourceMode: 'offline-baseline',
    startedAt: now,
    finishedAt: now,
    viewportMode: 'both',
    coldLoadMode: false,
    scannedRoutePaths: baseline.scannedRoutePaths,
    enabledRuleIds: baseline.enabledRuleIds,
    issues: baseline.issues,
    blockedMutationsCount: 0,
    blockedSocketConsoleCount: 0,
  });
}

export function loadWebhookConfig(): WebhookConfig {
  const cfgPath = path.join(getReportsDir(), SERVER_CONFIG.webhookConfigFile);
  if (!fs.existsSync(cfgPath)) {
    return { ...DEFAULT_WEBHOOK_CONFIG };
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as WebhookConfig;
}

export function saveWebhookConfig(cfg: WebhookConfig): WebhookConfig {
  const cfgPath = path.join(getReportsDir(), SERVER_CONFIG.webhookConfigFile);
  const next: WebhookConfig = {
    ...DEFAULT_WEBHOOK_CONFIG,
    ...cfg,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export async function sendBugReportWebhook(
  config: WebhookConfig,
  report: ScanRunReport,
  isTest = false
): Promise<{ ok: boolean; status: number; message: string }> {
  if (!config.webhookUrl || !/^https?:\/\//i.test(config.webhookUrl)) {
    return {
      ok: false,
      status: 0,
      message: 'URL Webhook khong hop le (phai bat dau bang http:// hoac https://).',
    };
  }

  const sevRank: Record<Severity, number> = { P0: 0, P1: 1, P2: 2 };
  const maxRank = sevRank[config.minSeverity];
  const filtered = report.tickets.filter((t) => {
    if (t.status === 'FIXED') return config.includeFixed;
    return sevRank[t.severity] <= maxRank;
  });

  const title = isTest
    ? `[TEST] ${UI_TEXT.appTitle} - Ket noi Webhook thanh cong`
    : `[${report.runId}] ${UI_TEXT.appTitle}: Active=${report.stats.activeTickets} (P0=${report.stats.bySeverity.P0}, P1=${report.stats.bySeverity.P1}, FIXED=${report.stats.byStatus.FIXED})`;

  const lines = isTest
    ? [
        title,
        `Thoi diem: ${new Date().toISOString()}`,
        `So trang baseline: ${report.stats.routesScanned}/43 | READ_ONLY_MODE=true`,
      ]
    : [
        title,
        ...filtered.slice(0, 12).map(
          (t, i) =>
            `${i + 1}. [${t.severity}] [${t.status}] ${t.title} (${t.affectedCount} trang: ${t.affectedRoutes.slice(0, 3).join(', ')})`
        ),
      ];

  const plainMessage = scrubPiiAndSecrets(lines.join('\n'));
  let payload: Record<string, unknown>;

  if (config.provider === 'lark') {
    payload = {
      msg_type: 'text',
      content: { text: plainMessage },
    };
  } else if (config.provider === 'telegram') {
    payload = {
      chat_id: config.telegramChatId || '',
      text: plainMessage,
    };
  } else if (config.provider === 'discord') {
    payload = {
      content: plainMessage.slice(0, 1900),
    };
  } else {
    payload = {
      title,
      runId: report.runId,
      stats: report.stats,
      message: plainMessage,
      tickets: isTest
        ? []
        : filtered.map((t) => ({
            fingerprint: t.fingerprint,
            severity: t.severity,
            status: t.status,
            ruleId: t.ruleId,
            title: t.title,
            affectedRoutes: t.affectedRoutes,
            detail: t.detail,
            suggestedFix: t.suggestedFix,
          })),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(config.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(scrubObjectDeep(payload)),
      signal: controller.signal,
    });
    return {
      ok: res.ok,
      status: res.status,
      message: res.ok
        ? `Da gui Webhook (${config.provider}) thanh cong (HTTP ${res.status}).`
        : `Webhook tra ve ma loi HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: `Loi gui Webhook: ${(err as Error).message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
