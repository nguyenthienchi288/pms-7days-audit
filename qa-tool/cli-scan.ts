import * as path from 'path';
import { ModuleId } from '../scripts/pms-routes.config';
import { ScanOptions, SERVER_CONFIG, ViewportMode } from './config/qa-center.config';
import { runLiveCdpScan } from './core/bug-scanner';
import {
  loadLatestRunOrInitBaseline,
  loadWebhookConfig,
  reconcileAndPersistRun,
  sendBugReportWebhook,
} from './core/bug-tracker-and-exporter';

function parseCliArgs(): {
  initBaseline: boolean;
  reverify: boolean;
  moduleIds?: ModuleId[];
  viewportMode: ViewportMode;
  coldLoadMode: boolean;
  sendWebhook: boolean;
} {
  const args = process.argv.slice(2);
  const modArg = args.find((a) => a.startsWith('--module='));
  const vpArg = args.find((a) => a.startsWith('--viewport='));

  const vpVal = vpArg ? vpArg.split('=')[1] : 'both';
  const viewportMode: ViewportMode =
    vpVal === 'desktop-only' || vpVal === 'mobile-only' ? vpVal : 'both';

  return {
    initBaseline: args.includes('--init-baseline'),
    reverify: args.includes('--reverify'),
    moduleIds: modArg
      ? (modArg
          .split('=')[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean) as ModuleId[])
      : undefined,
    viewportMode,
    coldLoadMode: args.includes('--cold-load'),
    sendWebhook: args.includes('--webhook'),
  };
}

async function main(): Promise<void> {
  const cli = parseCliArgs();
  const reportsDir = path.resolve(process.cwd(), SERVER_CONFIG.reportsDir);

  if (cli.initBaseline) {
    const report = loadLatestRunOrInitBaseline();
    console.log(
      `[OFFLINE_BASELINE] Run ${report.runId}: Active=${report.stats.activeTickets} (P0=${report.stats.bySeverity.P0}, P1=${report.stats.bySeverity.P1}, P2=${report.stats.bySeverity.P2})`
    );
    console.log(`HTML: ${path.join(reportsDir, SERVER_CONFIG.exportHtmlFile)}`);
    console.log(`CSV:  ${path.join(reportsDir, SERVER_CONFIG.exportCsvFile)}`);
    console.log(`MD:   ${path.join(reportsDir, SERVER_CONFIG.exportMdFile)}`);
    return;
  }

  const prevReport = loadLatestRunOrInitBaseline();
  const openRoutePaths = Array.from(
    new Set(
      prevReport.tickets
        .filter((t) => t.status !== 'FIXED')
        .flatMap((t) => t.affectedRoutes)
    )
  );

  const options: ScanOptions = {
    scope: cli.reverify
      ? 'reverify-open'
      : cli.moduleIds && cli.moduleIds.length > 0
        ? 'modules'
        : 'all',
    moduleIds: cli.moduleIds,
    viewportMode: cli.viewportMode,
    coldLoadMode: cli.coldLoadMode,
  };

  const startedAt = new Date().toISOString();
  const result = await runLiveCdpScan(options, {
    openRoutePaths,
    onProgress: (ev) => {
      console.log(ev.message);
    },
  });
  const finishedAt = new Date().toISOString();

  const report = reconcileAndPersistRun({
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

  console.log(report.summaryReportText);
  console.log(`HTML: ${path.join(reportsDir, SERVER_CONFIG.exportHtmlFile)}`);
  console.log(`CSV:  ${path.join(reportsDir, SERVER_CONFIG.exportCsvFile)}`);
  console.log(`MD:   ${path.join(reportsDir, SERVER_CONFIG.exportMdFile)}`);

  if (cli.sendWebhook) {
    const whCfg = loadWebhookConfig();
    const whRes = await sendBugReportWebhook(whCfg, report, false);
    console.log(whRes.message);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`Loi chay qa:scan: ${(err as Error).message}`);
    process.exit(1);
  });
