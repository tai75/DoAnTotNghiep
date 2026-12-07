require('dotenv').config();

const prisma = require('../src/config/prisma');
const config = require('../src/config/env');
const { runAlertWorker, stopAlertWorker } = require('../src/jobs/alertWorker');

async function main() {
  if (process.env.DEPLOY_ENV !== 'staging') throw new Error('This one-off command is restricted to DEPLOY_ENV=staging');
  if (!config.alertWorkerEnabled) throw new Error('Job alert worker is disabled; set ALERT_WORKER_ENABLED=true explicitly');
  const summary = await runAlertWorker();
  console.log(JSON.stringify({ status: summary.errors ? 'partial' : 'completed', ...summary }));
  if (summary.errors) process.exitCode = 1;
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  process.exitCode = 1;
  void stopAlertWorker();
});

main().finally(() => prisma.$disconnect()).catch(() => {
  console.error('Job Alert one-off runner failed or activation was refused');
  process.exitCode = 1;
});
