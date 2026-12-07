const cron = require('node-cron');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const config = require('../config/env');
const prisma = require('../config/prisma');
const { sendEmail } = require('../services/mail.service');
const { renderWelcomeEmail } = require('../services/welcomeEmailTemplate');
const { nextRetryAt } = require('./alertWorker');

const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 20;
const LEASE_MS = 5 * 60 * 1000;
const SEND_DEADLINE_MS = 30_000;
const SCHEDULE = '* * * * *';
const EMAIL = z.string().max(191).email();
const replyErrors = new Set(['EAUTH', 'EENVELOPE', 'EMESSAGE', 'EPROTOCOL', 'ETLS']);
const smtpCommand = /^(?:EHLO|HELO|STARTTLS|AUTH [A-Z0-9-]+|MAIL FROM|RCPT TO|DATA)$/;
let scheduledWorker;

function ready(env, smtp) {
  return env.GOOGLE_OAUTH_ENABLED === 'true' && env.WELCOME_EMAIL_WORKER_ENABLED === 'true' &&
    Boolean(smtp.host && smtp.user && smtp.password && smtp.from) &&
    Number.isInteger(smtp.port) && smtp.port > 0 && smtp.port <= 65535;
}

function publicRole(role) {
  return ['CANDIDATE', 'RECRUITER'].includes(role) ? role : null;
}

function logOutcome(logger, event, role, outcome, attempts, errorCategory = null, retryEligible = false) {
  logger.info('[welcome-email-worker]', {
    eventId: event.id, role: publicRole(role), outcome, attempts, errorCategory, retryEligible
  });
}

function claimable(now) {
  return {
    status: 'PENDING', attempts: { lt: MAX_ATTEMPTS },
    AND: [
      { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }
    ]
  };
}

function held(id, status, workerId, now) {
  return { id, status, leaseOwner: workerId, leaseExpiresAt: { gt: now } };
}

const clearLease = { leaseOwner: null, leaseExpiresAt: null };

async function recoverInterruptedEvents(table, now, logger) {
  const expired = { status: 'SENDING', leaseExpiresAt: { lte: now } };
  const rows = await table.findMany({
    where: expired, take: BATCH_SIZE, orderBy: { leaseExpiresAt: 'asc' },
    select: { id: true, attempts: true, user: { select: { role: true } } }
  });
  for (const event of rows) {
    const result = await table.updateMany({
      where: { id: event.id, ...expired },
      data: { status: 'UNKNOWN', nextAttemptAt: null, ...clearLease, lastErrorCode: 'SMTP_INTERRUPTED' }
    });
    if (result.count === 1) logOutcome(logger, event, event.user?.role, 'UNKNOWN', event.attempts, 'SMTP_INTERRUPTED');
  }
}

function classifyFailure(error) {
  if (error?.outcomeUnknown) return { kind: 'unknown', code: 'SMTP_OUTCOME_UNKNOWN' };
  const { code, command, responseCode, response, originalCode } = error || {};
  // Match a complete SMTP rejection in a known command context. A socket error can
  // carry a CONN label even after DATA, so socket errors never enter this branch.
  if (replyErrors.has(code) && smtpCommand.test(command || '') &&
      Number.isInteger(responseCode) && responseCode >= 400 && responseCode < 600 &&
      typeof response === 'string' && response.match(/^([45]\d\d)(?:[ \t]|$)/)?.[1] === String(responseCode)) {
    return responseCode < 500
      ? { kind: 'transient', code: 'SMTP_TEMPORARILY_REJECTED' }
      : { kind: 'permanent', code: 'SMTP_PERMANENTLY_REJECTED' };
  }
  if (code === 'EDNS' && originalCode === 'EAI_AGAIN') {
    return { kind: 'transient', code: 'SMTP_DNS_TEMPORARY' };
  }
  if (code === 'EAUTH' && !responseCode) return { kind: 'permanent', code: 'SMTP_AUTH_FAILED' };
  return { kind: 'unknown', code: 'SMTP_OUTCOME_UNKNOWN' };
}

function confirmedAcceptance(provider, email) {
  return Array.isArray(provider?.accepted) && provider.accepted.length === 1 &&
    typeof provider.accepted[0] === 'string' && provider.accepted[0].toLowerCase() === email.toLowerCase() &&
    (!provider.rejected || provider.rejected.length === 0) &&
    typeof provider.response === 'string' && /^2\d\d(?:[ \t]|$)/.test(provider.response);
}

async function attemptDelivery(mailer, email, message) {
  try {
    const provider = await mailer({ to: email, ...message }, { deadlineMs: SEND_DEADLINE_MS });
    return confirmedAcceptance(provider, email)
      ? { kind: 'accepted', code: null }
      : { kind: 'unknown', code: 'SMTP_ACCEPTANCE_UNCONFIRMED' };
  } catch (error) {
    return classifyFailure(error);
  }
}

async function finishDelivery(table, event, role, workerId, now, outcome, logger) {
  const attempts = event.attempts + 1;
  const retry = outcome.kind === 'transient' && attempts < MAX_ATTEMPTS;
  const status = retry ? 'PENDING' : { accepted: 'ACCEPTED', permanent: 'FAILED', transient: 'FAILED', unknown: 'UNKNOWN' }[outcome.kind];
  const currentTime = now();
  const data = {
    status, ...clearLease, nextAttemptAt: retry ? nextRetryAt(currentTime, attempts) : null,
    lastErrorCode: outcome.code, ...(status === 'ACCEPTED' ? { acceptedAt: currentTime } : {})
  };
  try {
    const committed = await table.updateMany({ where: held(event.id, 'SENDING', workerId, currentTime), data });
    if (committed.count === 1) logOutcome(logger, event, role, status, attempts, outcome.code, retry);
    else logOutcome(logger, event, role, 'UNKNOWN', attempts, 'SMTP_LEASE_LOST');
  } catch {
    try {
      await table.updateMany({
        where: held(event.id, 'SENDING', workerId, now()),
        data: { status: 'UNKNOWN', ...clearLease, nextAttemptAt: null, lastErrorCode: 'SMTP_RESULT_WRITE_UNCONFIRMED' }
      });
    } catch {
      // Leave the lease in place so a later scan quarantines the interrupted send.
    }
    logOutcome(logger, event, role, 'UNKNOWN', attempts, 'SMTP_RESULT_WRITE_UNCONFIRMED');
  }
}

async function runWelcomeEmailWorker({
  database = prisma, mailer = sendEmail, env = process.env, appConfig = config, now = () => new Date(),
  logger = console, shouldStop = () => false
} = {}) {
  if (!ready(env, appConfig.smtp)) return;
  const table = database.welcomeEmailEvent;
  const workerId = randomUUID();
  await recoverInterruptedEvents(table, now(), logger);
  const due = await table.findMany({
    where: claimable(now()), take: BATCH_SIZE, orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    select: { id: true, attempts: true }
  });
  for (const event of due) {
    if (shouldStop()) break;
    const claimedAt = now();
    const reserved = await table.updateMany({
      where: { id: event.id, ...claimable(claimedAt), attempts: { equals: event.attempts, lt: MAX_ATTEMPTS } },
      data: { leaseOwner: workerId, leaseExpiresAt: new Date(claimedAt.getTime() + LEASE_MS) }
    });
    if (reserved.count !== 1) continue;

    const record = await table.findUnique({
      where: { id: event.id },
      select: { user: { select: { email: true, fullName: true, role: true, status: true,
        oauthIdentities: { where: { provider: 'GOOGLE' }, take: 1, select: { id: true } }
      } } }
    });
    const user = record?.user;
    if (shouldStop()) break;
    if (!publicRole(user?.role) || user.status !== 'ACTIVE' || !user.oauthIdentities?.length ||
        !EMAIL.safeParse(user.email).success || typeof user.fullName !== 'string' || !user.fullName.trim()) {
      const invalid = await table.updateMany({
        where: held(event.id, 'PENDING', workerId, now()),
        data: { status: 'FAILED', ...clearLease, nextAttemptAt: null, lastErrorCode: 'WELCOME_RECIPIENT_INELIGIBLE' }
      });
      if (invalid.count === 1) logOutcome(logger, event, user?.role, 'FAILED', event.attempts, 'WELCOME_RECIPIENT_INELIGIBLE');
      continue;
    }

    const message = renderWelcomeEmail(user, appConfig.frontendUrl);
    const dispatchAt = now();
    const started = await table.updateMany({
      where: held(event.id, 'PENDING', workerId, dispatchAt),
      data: { status: 'SENDING', attempts: { increment: 1 }, leaseExpiresAt: new Date(dispatchAt.getTime() + LEASE_MS) }
    });
    if (started.count !== 1) continue;
    const outcome = await attemptDelivery(mailer, user.email, message);
    await finishDelivery(table, event, user.role, workerId, now, outcome, logger);
  }
}

function startWelcomeEmailWorker(scheduler = cron, options = {}) {
  const { env = process.env, appConfig = config, logger = console } = options;
  if (!ready(env, appConfig.smtp)) {
    if (env.WELCOME_EMAIL_WORKER_ENABLED === 'true') logger.info('[welcome-email-worker]', { outcome: 'DISPATCH_DISABLED' });
    return null;
  }
  if (scheduledWorker) return scheduledWorker;
  let active;
  let stopping = false;
  let task;
  try {
    task = scheduler.schedule(SCHEDULE, () => {
      if (active || stopping) return active;
      active = runWelcomeEmailWorker({ ...options, shouldStop: () => stopping })
        .catch(() => logger.error('[welcome-email-worker]', { errorCategory: 'WELCOME_WORKER_FAILED' }))
        .finally(() => { active = null; });
      return active;
    });
  } catch {
    logger.error('[welcome-email-worker]', { errorCategory: 'WELCOME_SCHEDULE_FAILED' });
    return null;
  }
  scheduledWorker = {
    async stop() {
      if (!stopping) {
        stopping = true;
        task.stop();
      }
      await active;
      if (scheduledWorker === this) scheduledWorker = null;
    }
  };
  return scheduledWorker;
}

module.exports = { runWelcomeEmailWorker, startWelcomeEmailWorker };
