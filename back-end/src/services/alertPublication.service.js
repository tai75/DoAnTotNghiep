const { randomUUID } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const ApiError = require('../utils/apiError');
const { publicJobEligibility } = require('./publicJobEligibility.service');
const { matchesAlert, alertIntervalMs, buildEventKey } = require('./jobAlert.service');

const transactionOptions = { isolationLevel: 'ReadCommitted' };
const leaseMs = 5 * 60_000;
const pageSize = 50;
const digestSize = 25;
const alertsPerTurn = 20;
const continueWork = () => false;
const jobDetail = { company: { select: { name: true } }, skills: { select: { skillId: true } },
  alertPublication: { select: { publicationSeq: true, audienceHighAlertId: true } } };

async function databaseNow(tx) {
  const [{ now }] = await tx.$queryRaw`SELECT UTC_TIMESTAMP(3) AS now`;
  return now;
}

async function lockPublicationControl(tx) {
  const [control] = await tx.$queryRaw`
    SELECT id, capture_enabled AS captureEnabled, capture_epoch AS captureEpoch,
           last_publication_seq AS lastPublicationSeq
    FROM alert_publication_control WHERE id = 1 FOR UPDATE`;
  if (!control) throw new ApiError(409, 'Trạng thái thông báo việc làm chưa sẵn sàng');
  return control;
}

async function captureJobPublication(tx, control, jobId) {
  if (!control?.captureEnabled || control.captureEpoch < 1) return;
  const publishedAt = await databaseNow(tx);
  const audience = await tx.jobAlert.aggregate({ where: { isActive: true, deletedAt: null }, _max: { id: true } });
  const publicationSeq = control.lastPublicationSeq + 1n;
  await tx.alertPublicationControl.update({ where: { id: control.id },
    data: { lastPublicationSeq: publicationSeq, version: { increment: 1 } } });
  // A unique conflict is an invariant violation here. It rolls back the Job CAS and sequence.
  await tx.jobPublication.create({ data: { jobId, publicationSeq, publishedAt, runnableAt: publishedAt,
    captureEpoch: control.captureEpoch, audienceHighAlertId: audience._max.id ?? 0 } });
}

function runnable(now, captureEpoch) {
  return { captureEpoch: { gt: 0, lte: captureEpoch }, OR: [{ status: 'PENDING', runnableAt: { lte: now } },
    { status: 'FANOUT', leaseExpiresAt: { lte: now } }] };
}

async function claimPublication(db, workerId, { shouldStop = continueWork, excluded = [] } = {}) {
  if (shouldStop()) return null;
  return db.$transaction(async tx => {
    const [control] = await tx.$queryRaw`
      SELECT capture_enabled AS captureEnabled, capture_epoch AS captureEpoch
      FROM alert_publication_control WHERE id = 1 FOR SHARE`;
    if (!control?.captureEnabled || control.captureEpoch < 1) return null;
    const now = await databaseNow(tx);
    const where = runnable(now, control.captureEpoch);
    const found = await tx.jobPublication.findFirst({ where: { ...where, jobId: { notIn: excluded } },
      orderBy: [{ runnableAt: 'asc' }, { publicationSeq: 'asc' }] });
    if (!found || shouldStop()) return null;
    try {
      await tx.$queryRaw`SELECT job_id FROM job_publications WHERE job_id = ${found.jobId} FOR UPDATE NOWAIT`;
      const cutoff = await databaseNow(tx);
      if (shouldStop()) return null;
      const lease = { status: 'FANOUT', leaseOwner: workerId, leaseToken: randomUUID(), leaseExpiresAt: new Date(cutoff.getTime() + leaseMs) };
      const result = await tx.jobPublication.updateMany({ where: { ...runnable(cutoff, control.captureEpoch), jobId: found.jobId, version: found.version },
        data: { ...lease, version: { increment: 1 } } });
      return result.count === 1 ? { ...found, ...lease, version: found.version + 1 } : { skippedJobId: found.jobId };
    } catch (cause) {
      throw Object.assign(new Error('Publication claim failed', { cause }), { publicationJobId: found.jobId });
    }
  }, transactionOptions);
}

function liveLease(claim, now) {
  return { jobId: claim.jobId, captureEpoch: claim.captureEpoch, publicationSeq: claim.publicationSeq, status: 'FANOUT',
    version: claim.version, fanoutAfterAlertId: claim.fanoutAfterAlertId, leaseOwner: claim.leaseOwner,
    leaseToken: claim.leaseToken, leaseExpiresAt: { gt: now } };
}

function admitted(alert, seq, highId) {
  return alert.isActive && !alert.deletedAt && alert.id <= highId && seq > (alert.startAfterPublicationSeq ?? 0n);
}

async function lockJobs(tx, hints) {
  const companies = [...new Set(hints.map(job => job.companyId))].sort((a, b) => a - b);
  for (const id of companies) await tx.$queryRaw`SELECT id FROM companies WHERE id = ${id} FOR SHARE`;
  const held = [];
  for (const { id, companyId } of [...hints].sort((a, b) => a.id - b.id)) {
    const [row] = await tx.$queryRaw`SELECT id FROM jobs WHERE id = ${id} AND company_id = ${companyId} FOR SHARE`;
    if (row) held.push(id);
  }
  return held;
}

async function fanOutPublicationPage(db, claim, { shouldStop = continueWork, yieldPage = false } = {}) {
  if (shouldStop()) return { status: 'STOPPED' };
  const jobHint = await db.job.findUnique({ where: { id: claim.jobId }, select: { id: true, companyId: true } });
  const page = await db.jobAlert.findMany({ where: { id: { gt: claim.fanoutAfterAlertId, lte: claim.audienceHighAlertId } },
    orderBy: { id: 'asc' }, take: pageSize, select: { id: true } });
  const ids = page.map(row => row.id);
  if (shouldStop()) return { status: 'STOPPED' };
  return db.$transaction(async tx => {
    const jobs = await lockJobs(tx, jobHint ? [jobHint] : []);
    if (ids.length) await tx.$queryRaw`SELECT id FROM job_alerts WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`;
    const [locked] = await tx.$queryRaw`SELECT job_id FROM job_publications WHERE job_id = ${claim.jobId} FOR UPDATE`;
    if (!locked || shouldStop()) return { status: 'STALE' };
    const now = await databaseNow(tx);
    const current = await tx.jobPublication.findFirst({ where: liveLease(claim, now) });
    if (!current) return { status: 'STALE' };
    const job = jobs.length ? await tx.job.findFirst({ where: { id: claim.jobId, ...publicJobEligibility(now) }, include: jobDetail }) : null;
    const alerts = job && ids.length ? await tx.jobAlert.findMany({ where: { id: { in: ids }, isActive: true, deletedAt: null,
      candidate: { user: { status: 'ACTIVE', role: 'CANDIDATE' } } } }) : [];
    const matches = alerts.filter(alert => admitted(alert, current.publicationSeq, current.audienceHighAlertId) && matchesAlert(alert, job));
    const existing = matches.length ? await tx.jobAlertMatchWork.findMany({ where: { jobId: claim.jobId,
      alertId: { in: matches.map(alert => alert.id) } }, select: { alertId: true } }) : [];
    const seen = new Set(existing.map(work => work.alertId));
    const work = matches.filter(alert => !seen.has(alert.id)).map(alert => ({ alertId: alert.id, jobId: claim.jobId,
      publicationSeq: current.publicationSeq, scopeRevision: alert.scopeRevision }));
    if (shouldStop()) return { status: 'STOPPED' };
    if (work.length) await tx.jobAlertMatchWork.createMany({ data: work });
    const status = !job ? 'SUPPRESSED' : ids.length < pageSize || ids.at(-1) === current.audienceHighAlertId ? 'DONE' : 'FANOUT';
    const cutoff = await databaseNow(tx);
    const yielded = status === 'FANOUT' && yieldPage;
    const data = { status: yielded ? 'PENDING' : status, version: { increment: 1 },
      fanoutAfterAlertId: ids.at(-1) ?? current.fanoutAfterAlertId };
    if (yielded) data.runnableAt = cutoff;
    if (data.status !== 'FANOUT') Object.assign(data, { leaseOwner: null, leaseToken: null, leaseExpiresAt: null });
    const fenced = await tx.jobPublication.updateMany({ where: liveLease(claim, cutoff), data });
    if (fenced.count !== 1) throw new ApiError(409, 'Lượt quét thông báo đã thay đổi');
    return { status: data.status, inserted: work.length, nextClaim: data.status === 'FANOUT'
      ? { ...claim, fanoutAfterAlertId: data.fanoutAfterAlertId, version: claim.version + 1 } : null };
  }, transactionOptions);
}

function dueWhere(now) {
  return { isActive: true, deletedAt: null, OR: [{ nextDigestAt: null }, { nextDigestAt: { lte: now } }] };
}

async function findDueAlertIds(db, { afterId = 0, limit = alertsPerTurn } = {}) {
  const now = await databaseNow(db);
  return db.jobAlert.findMany({ where: { ...dueWhere(now), id: { gt: afterId }, matchWork: { some: {} } },
    orderBy: { id: 'asc' }, take: limit, select: { id: true } });
}

async function lockRecipient(tx, hint) {
  const userId = hint.candidate.userId;
  const [user] = await tx.$queryRaw`SELECT id, status, role, email FROM users WHERE id = ${userId} FOR SHARE`;
  if (!user) return null;
  const [owner] = await tx.$queryRaw`
    SELECT id FROM candidates WHERE id = ${hint.candidateId} AND user_id = ${userId} FOR SHARE NOWAIT`;
  return owner ? user : null;
}

async function writeDigest(tx, alert, matches, userId, emailReady, shouldStop) {
  const previous = await tx.jobAlertEvent.findFirst({ where: { alertId: alert.id }, orderBy: { windowEnd: 'desc' }, select: { windowEnd: true } });
  // Company and Job locks protect eligibility fields. The clock is the one field that can still change.
  const now = await databaseNow(tx);
  if (shouldStop()) return null;
  const eligible = matches.filter(job => job.deadline === null || job.deadline >= now);
  const jobIds = eligible.map(job => job.id);
  if (!jobIds.length) return { notificationId: null, reserved: 0, cutoff: now };
  const windowEnd = previous && previous.windowEnd >= now ? new Date(previous.windowEnd.getTime() + 1) : now;
  const note = await tx.notification.create({ data: { userId, type: 'JOB_ALERT', isRead: false,
    title: `${eligible.length} việc làm mới phù hợp với "${alert.name}"`,
    content: eligible.slice(0, 5).map(job => `${job.title} - ${job.company.name}`).join('; '), link: `/jobs/${jobIds[0]}` } });
  const email = emailReady
    ? { status: 'PENDING', emailStatus: 'PENDING', nextRetryAt: now }
    : { status: 'COMPLETED', emailStatus: 'SKIPPED', skipReason: 'EMAIL_DISABLED', completedAt: now };
  const event = await tx.jobAlertEvent.create({ data: { ...email, notificationId: note.id, inAppStatus: 'SENT',
    alertId: alert.id, eventKey: buildEventKey(alert.id, jobIds), windowStart: alert.nextDigestAt ?? now, windowEnd,
    deliveryContractVersion: 2, scopeRevision: alert.scopeRevision } });
  await tx.jobAlertEventJob.createMany({ data: jobIds.map(jobId => ({ eventId: event.id, alertId: alert.id, jobId })) });
  return { notificationId: note.id, reserved: jobIds.length, cutoff: now };
}

async function reserveInAppDigest(db, alertId, { shouldStop = continueWork, emailReady = false } = {}) {
  if (shouldStop()) return null;
  const hint = await db.jobAlert.findUnique({ where: { id: alertId },
    select: { candidateId: true, candidate: { select: { userId: true } } } });
  if (!hint) return null;
  const workOrder = [{ publicationSeq: 'asc' }, { jobId: 'asc' }];
  const page = await db.jobAlertMatchWork.findMany({ where: { alertId }, orderBy: workOrder, take: digestSize, select: { jobId: true } });
  const ids = page.map(work => work.jobId);
  if (!ids.length) return null;
  const jobHints = await db.job.findMany({ where: { id: { in: ids } }, select: { id: true, companyId: true } });
  if (shouldStop()) return null;
  return db.$transaction(async tx => {
    const user = await lockRecipient(tx, hint);
    if (!user) return null;
    const allowed = user.status === 'ACTIVE' && user.role === 'CANDIDATE';
    const held = allowed ? await lockJobs(tx, jobHints) : [];
    const [locked] = await tx.$queryRaw`
      SELECT id FROM job_alerts WHERE id = ${alertId} AND candidate_id = ${hint.candidateId} FOR UPDATE`;
    if (!locked || shouldStop()) return null;
    const now = await databaseNow(tx);
    const alert = await tx.jobAlert.findFirst({ where: { id: alertId, ...dueWhere(now) } });
    if (!alert || shouldStop()) return null;
    const consumed = { alertId, jobId: { in: ids } };
    if (!allowed) {
      await tx.jobAlertMatchWork.deleteMany({ where: consumed });
      return { notificationId: null, reserved: 0 };
    }
    const work = await tx.jobAlertMatchWork.findMany({ where: consumed, orderBy: workOrder });
    if (!work.length) return null;
    const dedupe = await tx.jobAlertEventJob.findMany({ where: consumed, select: { jobId: true } });
    const seen = new Set(dedupe.map(row => row.jobId));
    const cutoff = await databaseNow(tx);
    const jobs = await tx.job.findMany({ where: { id: { in: held }, ...publicJobEligibility(cutoff) }, include: jobDetail });
    const byId = new Map(jobs.map(job => [job.id, job]));
    const matches = [];
    for (const item of work) {
      const job = byId.get(item.jobId);
      const pub = job?.alertPublication;
      if (item.scopeRevision === alert.scopeRevision && !seen.has(item.jobId) && pub &&
          pub.publicationSeq === item.publicationSeq && admitted(alert, item.publicationSeq, pub.audienceHighAlertId) && matchesAlert(alert, job)) {
        matches.push(job);
      }
    }
    if (shouldStop()) return null;
    const digest = matches.length
      ? await writeDigest(tx, alert, matches, user.id, emailReady, shouldStop)
      : { notificationId: null, reserved: 0, cutoff };
    if (!digest) return null;
    const data = { scanVersion: { increment: 1 } };
    // Stale revisions do not consume the new scope's cadence.
    if (work.some(item => item.scopeRevision === alert.scopeRevision)) {
      data.nextDigestAt = new Date(digest.cutoff.getTime() + alertIntervalMs(alert.frequency));
    }
    if (digest.notificationId) data.lastSentAt = digest.cutoff;
    const changed = await tx.jobAlert.updateMany({ where: { id: alertId, scopeRevision: alert.scopeRevision,
      scanVersion: alert.scanVersion, nextDigestAt: alert.nextDigestAt, isActive: true, deletedAt: null }, data });
    if (changed.count !== 1) throw new ApiError(409, 'Lịch thông báo đã thay đổi');
    await tx.jobAlertMatchWork.deleteMany({ where: consumed });
    return { notificationId: digest.notificationId, reserved: digest.reserved };
  }, transactionOptions);
}

module.exports = { databaseNow, lockPublicationControl, captureJobPublication, claimPublication, fanOutPublicationPage,
  findDueAlertIds, reserveInAppDigest, lockRecipient, lockJobs };
