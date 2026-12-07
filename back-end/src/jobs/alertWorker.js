const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const cron = require('node-cron');
const prisma = require('../config/prisma');
const config = require('../config/env');
const publications = require('../services/alertPublication.service');
const delivery = require('../services/alertDelivery.service');
const { sendEmail } = require('../services/mail.service');

const publicationTurns = 20;
const digestTurns = 20;
const emailTurns = 20;
const tickMs = 45_000;

function createAlertWorker({
  db = prisma, appConfig = config, mailer = sendEmail, publication = publications,
  mail = delivery, workerId = randomUUID(), clock = () => performance.now(), logger = console
} = {}) {
  let active = null;
  let stopping = false;
  let firstPhase = 0;
  let afterAlertId = 0;

  async function runTick() {
    const until = clock() + tickMs;
    const shouldStop = () => stopping || clock() >= until;
    const summary = { publicationPages: 0, digests: 0, notifications: 0, emailTurns: 0, errors: 0 };
    const excluded = new Set();
    let alertIds;
    let recoverIds;
    let emailIds;
    let publicationLeft = publicationTurns;

    async function page() {
      if (publicationLeft-- <= 0) return false;
      let jobId;
      try {
        const claim = await publication.claimPublication(db, workerId, { shouldStop, excluded: [...excluded] });
        if (!claim) return false;
        if (claim.skippedJobId) {
          excluded.add(claim.skippedJobId);
          return true;
        }
        jobId = claim.jobId;
        if (!shouldStop()) {
          const result = await publication.fanOutPublicationPage(db, claim, { shouldStop, yieldPage: true });
          if (result.status !== 'STALE' && result.status !== 'STOPPED') summary.publicationPages++;
        }
      } catch (error) {
        const failed = jobId ?? error.publicationJobId;
        if (failed) excluded.add(failed);
        throw error;
      }
      return true;
    }

    async function digest() {
      if (!alertIds) {
        alertIds = await publication.findDueAlertIds(db, { afterId: afterAlertId, limit: digestTurns });
        if (!alertIds.length && afterAlertId && !shouldStop()) {
          afterAlertId = 0;
          alertIds = await publication.findDueAlertIds(db, { limit: digestTurns });
        }
      }
      if (shouldStop() || !alertIds.length) return false;
      const { id } = alertIds.shift();
      afterAlertId = id;
      summary.digests++;
      const result = await publication.reserveInAppDigest(db, id, { shouldStop, emailReady: mail.emailReady(appConfig) });
      if (result?.notificationId) summary.notifications++;
      return true;
    }

    async function email() {
      if (!recoverIds) recoverIds = await mail.findEmailIds(db, true, emailTurns);
      if (shouldStop()) return false;
      if (recoverIds.length) await guarded('email-recovery', async () => {
        await mail.recoverEmail(db, recoverIds.shift().id, shouldStop);
        return true;
      });
      if (shouldStop()) return false;
      if (!emailIds) emailIds = await mail.findEmailIds(db, false, emailTurns);
      if (shouldStop()) return false;
      if (emailIds.length) {
        summary.emailTurns++;
        await mail.dispatchEmail(db, emailIds.shift().id, workerId, appConfig, mailer, shouldStop);
        return true;
      }
      return recoverIds.length > 0;
    }

    async function guarded(phase, attempt) {
      try {
        return await attempt();
      } catch {
        summary.errors++;
        logger.warn({ component: 'alert-worker', phase, code: 'ALERT_WORK_FAILED' });
        return true;
      }
    }

    const phases = [['publication', page], ['reservation', digest], ['email', email]];
    const start = firstPhase;
    firstPhase = (firstPhase + 1) % phases.length;
    // Each round gives every phase a turn and every phase's work is independently bounded.
    for (let round = 0; round < publicationTurns && !shouldStop(); round++) {
      let work = false;
      for (let offset = 0; offset < phases.length && !shouldStop(); offset++) {
        const [name, attempt] = phases[(start + offset) % phases.length];
        if (await guarded(name, attempt)) work = true;
      }
      if (!work) break;
    }
    return summary;
  }

  function run() {
    if (!appConfig.alertWorkerEnabled || stopping) return Promise.resolve(null);
    if (!active) active = runTick().finally(() => { active = null; });
    return active;
  }

  function stop() {
    stopping = true;
    return active ?? Promise.resolve(null);
  }

  return { run, stop };
}

const sharedWorker = createAlertWorker();
let schedulerHandle;

function startAlertWorker(scheduler = cron) {
  if (!config.alertWorkerEnabled) return null;
  if (!schedulerHandle) {
    const task = scheduler.schedule(config.alertWorkerCron, () => sharedWorker.run().catch(() => {
      console.warn({ component: 'alert-worker', code: 'ALERT_TICK_FAILED' });
    }));
    schedulerHandle = {
      stop() {
        const drain = sharedWorker.stop();
        task.stop();
        return drain;
      }
    };
  }
  return schedulerHandle;
}

module.exports = { createAlertWorker, startAlertWorker, runAlertWorker: sharedWorker.run,
  stopAlertWorker: sharedWorker.stop, nextRetryAt: delivery.nextRetryAt };
