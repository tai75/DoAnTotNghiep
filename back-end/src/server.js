const { createShutdown } = require('./services/shutdown.service');

let prisma;
let gateError;
let gatePassed = false;
let runtime;
let server;
let alertWorker;
let welcomeEmailWorker;
let stopping = false;
let httpClosed;

async function start() {
  const config = require('./config/env');
  const { verifyCvStartup, CvStartupGateError } = require('./services/cvStartupGate');
  gateError = CvStartupGateError;
  prisma = require('./config/prisma');
  await verifyCvStartup(config, prisma);
  await require('./services/batchDemoPublication.service').initializeBatchDemoPublication(prisma, config);
  require('./services/demoApplicationLocal.service').loadDemoApplicationProfile(config);
  gatePassed = true;
  if (stopping) return;

  const app = require('./app');
  const storage = require('./storage/localStorage');
  const { startAlertWorker } = require('./jobs/alertWorker');
  const { startWelcomeEmailWorker } = require('./jobs/welcomeEmailWorker');
  const { assertSupportedAiTopology, recoverAiPermits, shutdownAiPermits } = require('./services/aiConsent.service');
  const { startCvExports, stopCvExports } = require('./services/cvBuilder/exportService');
  runtime = { config, shutdownAiPermits, stopCvExports };
  if (config.aiChatEnabled) assertSupportedAiTopology();
  await storage.initialize();
  if (stopping) return;
  await recoverAiPermits();
  if (stopping) return;
  await startCvExports().catch(() => console.warn({ component: 'cv-builder-export', code: 'RENDERER_UNAVAILABLE' }));
  if (stopping) return;
  server = app.listen(config.port, config.bindHost, () => {
    console.log(`Job Connect API listening on http://${config.bindHost || 'localhost'}:${config.port}`);
  });
  alertWorker = startAlertWorker();
  welcomeEmailWorker = startWelcomeEmailWorker();
}

const startup = start();
async function drainAi() {
  const { config, shutdownAiPermits } = runtime;
  let active = await shutdownAiPermits();
  while (active > 0) {
    active = await shutdownAiPermits({ waitMs: Math.max(50, config.aiShutdownWaitMs || 0) });
  }
}

const shutdown = createShutdown({
  stopIngress() {
    stopping = true;
    if (!server) return undefined;
    httpClosed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeIdleConnections?.();
    return httpClosed;
  },
  async drain() {
    const workers = [alertWorker?.stop(), welcomeEmailWorker?.stop()];
    const services = startup.catch(() => {}).then(async () => {
      if (runtime) await Promise.all([drainAi(), runtime.stopCvExports()]);
    });
    await Promise.all([...workers, services, httpClosed]);
    if (runtime) await drainAi();
  },
  disconnect: () => prisma?.$disconnect(),
  exit: code => process.exit(code || process.exitCode || 0)
});

startup.catch(error => {
  let code = gatePassed ? 'STARTUP_FAILED' : 'CV_ACTIVATION_CONFIGURATION_UNVERIFIED';
  if (gateError && error instanceof gateError) code = error.code;
  if (gatePassed && error?.code === 'ai_multi_process_unsupported') code = 'AI_TOPOLOGY_UNSUPPORTED';
  console.error({ component: 'server-startup', code });
  process.exitCode = 1;
  void shutdown('STARTUP_FAILED');
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
