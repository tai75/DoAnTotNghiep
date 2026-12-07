const { createHmac, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { z } = require('zod');
const { databaseNow, lockJobs, lockRecipient } = require('./alertPublication.service');
const { matchesAlert } = require('./jobAlert.service');
const { publicJobEligibility } = require('./publicJobEligibility.service');

const leaseMs = 5 * 60_000;
const mailDeadlineMs = 30_000;
const marginMs = 10_000;
const maxAttempts = 5;
const recipientSchema = z.string().max(191).email();
const txOptions = { isolationLevel: 'ReadCommitted' };
const v2 = { deliveryContractVersion: 2, inAppStatus: 'SENT' };
const clearLease = { leaseOwner: null, leaseToken: null, leaseExpiresAt: null };

function unsubscribeToken(alertId, secret) {
  return createHmac('sha256', secret).update(String(alertId)).digest('hex');
}

function nextRetryAt(now, retryCount) {
  const delay = Math.min(60 * 60_000, 60_000 * (2 ** Math.max(0, retryCount - 1)));
  return new Date(now.getTime() + delay);
}

function emailReady({ alertEmailEnabled, smtp, jwtSecret, frontendUrl, apiPublicUrl }) {
  return alertEmailEnabled === true && Boolean(smtp?.host?.trim() && smtp.user?.trim() && smtp.password &&
    smtp.from?.trim() && jwtSecret && frontendUrl && apiPublicUrl) &&
    Number.isInteger(smtp.port) && smtp.port > 0 && smtp.port <= 65535;
}

function pending(now) {
  return { ...v2, status: 'PENDING', emailStatus: 'PENDING', nextRetryAt: { lte: now }, leaseToken: null,
    leaseExpiresAt: null, dispatchAuthorizedAt: null, retryCount: { lt: maxAttempts } };
}

function expired(now) {
  return { ...v2, status: 'PROCESSING', emailStatus: { in: ['PENDING', 'PROCESSING'] }, leaseExpiresAt: { lte: now } };
}

function held(claim, now, phase) {
  return { ...v2, id: claim.id, alertId: claim.alertId, scopeRevision: claim.scopeRevision, status: 'PROCESSING',
    emailStatus: phase, dispatchAuthorizedAt: claim.dispatchAuthorizedAt, retryCount: claim.retryCount,
    leaseOwner: claim.leaseOwner, leaseToken: claim.leaseToken, leaseExpiresAt: { gt: now } };
}

async function lockEvent(tx, id) {
  const [row] = await tx.$queryRaw`SELECT id FROM job_alert_events WHERE id = ${id} FOR UPDATE NOWAIT`;
  return row;
}

async function findEmailIds(db, recover, limit) {
  const now = await databaseNow(db);
  return db.jobAlertEvent.findMany({ where: recover ? expired(now) : pending(now), take: limit,
    orderBy: [{ [recover ? 'leaseExpiresAt' : 'nextRetryAt']: 'asc' }, { id: 'asc' }], select: { id: true } });
}

async function recoverEmail(db, id, shouldStop) {
  if (shouldStop()) return;
  await db.$transaction(async tx => {
    if (!await lockEvent(tx, id) || shouldStop()) return;
    const now = await databaseNow(tx);
    const where = { id, ...expired(now) };
    const event = await tx.jobAlertEvent.findFirst({ where });
    if (!event || shouldStop()) return;
    const safe = !event.dispatchAuthorizedAt && event.emailStatus === 'PENDING';
    await tx.jobAlertEvent.updateMany({
      where: { ...where, leaseOwner: event.leaseOwner, leaseToken: event.leaseToken, retryCount: event.retryCount },
      data: safe
        ? { ...clearLease, status: 'PENDING', nextRetryAt: event.nextRetryAt ?? now, attemptStartedAt: null }
        : { ...clearLease, status: 'FAILED', emailStatus: 'UNKNOWN', nextRetryAt: null,
          lastErrorCode: 'SMTP_INTERRUPTED', completedAt: now }
    });
  }, txOptions);
}

async function claimEmail(db, id, workerId, shouldStop) {
  if (shouldStop()) return null;
  return db.$transaction(async tx => {
    if (!await lockEvent(tx, id) || shouldStop()) return null;
    const now = await databaseNow(tx);
    const where = { id, ...pending(now) };
    const found = await tx.jobAlertEvent.findFirst({ where });
    if (!found || shouldStop()) return null;
    const data = { status: 'PROCESSING', leaseOwner: workerId, leaseToken: randomUUID(),
      leaseExpiresAt: new Date(now.getTime() + leaseMs), attemptStartedAt: now };
    const result = await tx.jobAlertEvent.updateMany({ where: { ...where, retryCount: found.retryCount }, data });
    return result.count === 1 ? { ...found, ...data } : null;
  }, txOptions);
}

function renderEmail(config, user, alert, jobs) {
  const subject = `${jobs.length} việc làm mới phù hợp với "${alert.name}"`.replace(/[\p{C}]/gu, ' ');
  const link = new URL(`/jobs/${jobs[0].id}`, config.frontendUrl);
  const unsubscribe = new URL('/api/candidates/alerts/unsubscribe', config.apiPublicUrl);
  unsubscribe.search = new URLSearchParams({ id: alert.id, token: unsubscribeToken(alert.id, config.jwtSecret) });
  const content = jobs.slice(0, 5).map(job => `${job.title} - ${job.company.name}`).join('\n');
  return { to: user.email, subject, text: `${content}\nXem việc làm: ${link}\nHủy đăng ký: ${unsubscribe}` };
}

async function authorizeEmail(db, claim, config, shouldStop) {
  if (shouldStop()) return null;
  const ready = emailReady(config);
  const hint = ready ? await db.jobAlert.findUnique({ where: { id: claim.alertId },
    select: { candidateId: true, candidate: { select: { userId: true } } } }) : null;
  const links = hint ? await db.jobAlertEventJob.findMany({ where: { eventId: claim.id, alertId: claim.alertId },
    take: 25, select: { job: { select: { id: true, companyId: true } } } }) : [];
  if (shouldStop()) return null;
  return db.$transaction(async tx => {
    const user = hint ? await lockRecipient(tx, hint) : null;
    const recipientOk = user?.status === 'ACTIVE' && user.role === 'CANDIDATE' && recipientSchema.safeParse(user.email).success;
    const jobs = recipientOk ? await lockJobs(tx, links.map(row => row.job)) : [];
    const [locked] = recipientOk ? await tx.$queryRaw`
      SELECT id FROM job_alerts WHERE id = ${claim.alertId} AND candidate_id = ${hint.candidateId} FOR SHARE` : [];
    if (!await lockEvent(tx, claim.id) || shouldStop()) return null;
    const cutoff = await databaseNow(tx);
    const alert = locked ? await tx.jobAlert.findFirst({ where: { id: claim.alertId, scopeRevision: claim.scopeRevision,
      isActive: true, deletedAt: null } }) : null;
    const eligible = alert && jobs.length ? await tx.job.findMany({ where: { id: { in: jobs }, ...publicJobEligibility(cutoff) },
      orderBy: { id: 'asc' }, include: { company: { select: { name: true } }, skills: { select: { skillId: true } } } }) : [];
    const relevant = eligible.filter(job => matchesAlert(alert, job));
    const now = await databaseNow(tx);
    if (shouldStop()) return null;
    const matches = relevant.filter(job => job.deadline === null || job.deadline >= now);
    const fence = held(claim, now, 'PENDING');
    if (!matches.length) {
      await tx.jobAlertEvent.updateMany({ where: fence, data: { ...clearLease, status: 'COMPLETED', emailStatus: 'SKIPPED',
        skipReason: ready ? 'EMAIL_SCOPE_REVOKED' : 'EMAIL_DISABLED', nextRetryAt: null, completedAt: now } });
      return null;
    }
    const message = renderEmail(config, user, alert, matches);
    const data = { emailStatus: 'PROCESSING', dispatchAuthorizedAt: now, retryCount: claim.retryCount + 1,
      leaseExpiresAt: new Date(now.getTime() + leaseMs) };
    const result = await tx.jobAlertEvent.updateMany({ where: fence, data });
    return result.count === 1 ? { ...claim, ...data, message } : null;
  }, txOptions);
}

function accepted(provider, recipient) {
  return Array.isArray(provider?.accepted) && provider.accepted.length === 1 &&
    provider.accepted[0] === recipient &&
    (provider.rejected === undefined || (Array.isArray(provider.rejected) && provider.rejected.length === 0)) &&
    typeof provider.response === 'string' && /^2\d\d(?:[ \t]|$)/.test(provider.response);
}

function classifyFailure(error) {
  const { code, command, responseCode, response, originalCode, outcomeUnknown } = error || {};
  if (!outcomeUnknown && (error?.accepted === undefined || (Array.isArray(error.accepted) && !error.accepted.length))) {
    if (code === 'EDNS' && originalCode === 'EAI_AGAIN') return 'RETRY';
    // Require a complete negative reply from a known SMTP phase. Socket errors carry no such proof.
    if (['EAUTH', 'EENVELOPE', 'EMESSAGE', 'EPROTOCOL', 'ETLS'].includes(code) &&
        /^(?:EHLO|HELO|STARTTLS|AUTH [A-Z0-9-]+|MAIL FROM|RCPT TO|DATA)$/.test(command || '') &&
        Number.isInteger(responseCode) &&
        typeof response === 'string' && response.match(/^([45]\d\d)(?:[ \t]|$)/)?.[1] === String(responseCode)) {
      return responseCode < 500 ? 'RETRY' : 'FAILED';
    }
  }
  return 'UNKNOWN';
}

async function handoff(mailer, message) {
  let timer;
  try {
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), mailDeadlineMs); });
    const provider = await Promise.race([mailer(message, { deadlineMs: mailDeadlineMs }), timeout]);
    return accepted(provider, message.to) ? 'SENT' : 'UNKNOWN';
  } catch (error) {
    return classifyFailure(error);
  } finally {
    clearTimeout(timer);
  }
}

function settlement(now, claim, outcome) {
  const retry = outcome === 'RETRY' && claim.retryCount < maxAttempts;
  const phase = outcome === 'RETRY' ? (retry ? 'PENDING' : 'FAILED') : outcome;
  return { ...clearLease, emailStatus: phase, status: retry ? 'PENDING' : ['SENT', 'SKIPPED'].includes(phase) ? 'COMPLETED' : 'FAILED',
    ...(retry ? { nextRetryAt: nextRetryAt(now, claim.retryCount), dispatchAuthorizedAt: null, attemptStartedAt: null }
      : { nextRetryAt: null, completedAt: now }),
    lastErrorCode: { RETRY: 'SMTP_TEMPORARILY_REJECTED', FAILED: 'SMTP_PERMANENTLY_REJECTED',
      UNKNOWN: 'SMTP_OUTCOME_UNKNOWN' }[outcome] ?? null,
    ...(outcome === 'SKIPPED' ? { skipReason: 'EMAIL_HANDOFF_STOPPED' } : {})
  };
}

async function settleEmail(db, claim, outcome) {
  const commit = result => db.$transaction(async tx => {
    if (!await lockEvent(tx, claim.id)) return null;
    const now = await databaseNow(tx);
    const data = settlement(now, claim, result);
    const change = await tx.jobAlertEvent.updateMany({ where: held(claim, now, 'PROCESSING'), data });
    return change.count === 1 ? data.emailStatus : null;
  }, txOptions);
  try {
    const settled = await commit(outcome);
    if (settled) return settled;
  } catch {
    // An unacknowledged settlement must never send again. A terminal commit wins over quarantine.
    try {
      const settled = await commit('UNKNOWN');
      if (settled) return settled;
    } catch { /* Expiry recovery retains the no-replay fence. */ }
  }
  const row = await db.jobAlertEvent.findUnique({ where: { id: claim.id },
    select: { retryCount: true, emailStatus: true } });
  return row?.retryCount === claim.retryCount ? row.emailStatus : 'STALE';
}

async function dispatchEmail(db, id, workerId, config, mailer, shouldStop) {
  const claim = await claimEmail(db, id, workerId, shouldStop);
  if (!claim || shouldStop()) return null;
  // Await the authorization commit. Unknown commit outcomes escape to the scheduler without invoking the mailer.
  const authorized = await authorizeEmail(db, claim, config, shouldStop);
  if (!authorized) return null;
  const checkedAt = performance.now();
  const now = await databaseNow(db);
  const remainingMs = authorized.leaseExpiresAt - now - (performance.now() - checkedAt);
  const canSend = remainingMs >= mailDeadlineMs + marginMs;
  const outcome = !shouldStop() && canSend ? await handoff(mailer, authorized.message) : 'SKIPPED';
  return settleEmail(db, authorized, outcome);
}

module.exports = { emailReady, findEmailIds, recoverEmail, dispatchEmail, unsubscribeToken, nextRetryAt, classifyFailure };
