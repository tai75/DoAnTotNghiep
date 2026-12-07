'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { BuilderError } = require('./errors');
const { compactCanonical } = require('./document');
const { operationWindow } = require('./requests');
const { dbNow, lockActor, findDraft, checkVersion } = require('./drafts');
const { lockTalentCandidate } = require('../talentInvitation.service');
const { exportSnapshot, verifyVersions } = require('./exportSnapshot');
const { MAX_PDF_BYTES, MAX_SNAPSHOT_BYTES } = require('./pdfDocument');

const QUEUE_MS = 60_000, RENDER_LEASE_MS = 20_000, READY_MS = 3_600_000, GRACE_MS = 3_600_000;
const QUEUE_LIMIT = 4, QUEUE_SNAPSHOT_LIMIT = 1024 * 1024, ARTIFACT_BUDGET = 256 * 1024 * 1024;
const readCommitted = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const running = ['QUEUED', 'RENDERING'];
const terminal = ['FAILED', 'CANCELLED', 'EXPIRED'];
const failedCodes = new Set(['RENDERER_UNAVAILABLE', 'RENDER_TIMEOUT', 'STORAGE_UNAVAILABLE',
  'PDF_TOO_LARGE', 'PDF_PAGE_LIMIT', 'ARTIFACT_MISSING', 'ARTIFACT_INTEGRITY_FAILURE', 'QUEUE_TIMEOUT',
  'DRAFT_DELETED', 'ACCOUNT_INACTIVE']);
const unavailable = () => new BuilderError('SERVICE_UNAVAILABLE', undefined, undefined, 1);
const notFound = () => new BuilderError('RESOURCE_NOT_FOUND');
const queueFull = () => new BuilderError('RESOURCE_QUEUE_FULL', undefined, undefined, 1);
const plus = (date, milliseconds) => new Date(+date + milliseconds);
const boundedSize = snapshot => Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
const scope = row => ({ id: row.id, candidateId: row.candidateId });
const hashInput = (draftId, rev) => createHash('sha256')
  .update(compactCanonical({ kind: 'EXPORT', draftId, expectedRevision: rev })).digest('hex');
const hasDraft = (tx, row) => tx.cvDraft.findFirst({ where: { id: row.draftId, candidateId: row.candidateId }, select: { id: true } });
const operationReceipt = (tx, candidateId, operationId) =>
  tx.cvPdfExport.findUnique({ where: { candidateId_operationId: { candidateId, operationId } } });

function statusDto(row, now) {
  const status = row.status === 'READY' && row.expiresAt <= now ? 'EXPIRED' : row.status;
  return { artifactId: row.id, draftId: row.draftId, operationId: row.operationId, revision: row.revision, status,
    ...(row.expiresAt && { expiresAt: row.expiresAt.toISOString() }),
    ...(status === 'READY' && { sizeBytes: row.sizeBytes, pageCount: row.pageCount }),
    ...(failedCodes.has(row.failureCode) && { failureCode: row.failureCode }) };
}

function checkReceipt(row, inputHash, now) {
  if (!row) return null;
  if (row.inputHash !== inputHash) throw new BuilderError('OPERATION_CONFLICT');
  return statusDto(row, now);
}

function assertAccess(row, now) {
  if (row.failureCode === 'DRAFT_DELETED') throw notFound();
  if (row.status === 'CANCELLED') throw new BuilderError('ARTIFACT_CANCELLED');
  if (row.status === 'EXPIRED' || (row.status === 'READY' && row.expiresAt <= now)) throw new BuilderError('ARTIFACT_EXPIRED');
}

function datedOwner(tx, req, work) {
  return lockActor(tx, req).then(now => work(tx, now));
}

function exportRecords(database) {
  const actor = (req, work) => database.$transaction(tx => datedOwner(tx, req, work), readCommitted);
  const system = (job, work) => database.$transaction(async tx => {
    if (!await lockTalentCandidate(tx, job.candidateId)) return null;
    const owner = await tx.candidate.findUnique({ where: { id: job.candidateId }, select: { userId: true } });
    if (!owner) return null;
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${owner.userId} FOR SHARE`;
    const user = await tx.user.findUnique({ where: { id: owner.userId }, select: { status: true, role: true } });
    const now = await dbNow(tx);
    const row = await tx.cvPdfExport.findFirst({ where: scope(job) });
    if (!row) return null;
    return work(tx, row, now, user?.role === 'CANDIDATE' && user.status === 'ACTIVE');
  }, readCommitted);

  function findForRead(tx, req, id) {
    return tx.cvPdfExport.findFirst({ where: { id, candidateId: req.cvOwnerId } }).then(async row => {
      if (!row || !await hasDraft(tx, row)) throw notFound();
      return row;
    });
  }
  const recordTerminal = (tx, row, state, failureCode = null) => tx.cvPdfExport.updateMany({
    where: { ...scope(row), status: row.status, leaseId: row.leaseId },
    data: { status: state, failureCode, snapshot: Prisma.DbNull, leaseId: null }
  });

  async function replay(req, key, draftId, revision) {
    return actor(req, async (tx, now) => {
      operationWindow(key, now);
      return checkReceipt(await operationReceipt(tx, req.cvOwnerId, key), hashInput(draftId, revision), now);
    });
  }

  async function reserve(req, key, draftId, revision, files) {
    try {
      return await actor(req, async (tx, now) => {
        const retainUntil = operationWindow(key, now);
        const candidateId = req.cvOwnerId;
        const inputHash = hashInput(draftId, revision);
        const previous = checkReceipt(await operationReceipt(tx, candidateId, key), inputHash, now);
        if (previous) return previous;
        const draft = await findDraft(tx, candidateId, draftId);
        if (draft.revision !== revision) throw new BuilderError('REVISION_CONFLICT', { currentRevision: draft.revision });
        checkVersion(draft);
        const snapshot = exportSnapshot(draft, now);
        const queued = await tx.cvPdfExport.findMany({ where: { status: 'QUEUED' }, take: QUEUE_LIMIT,
          select: { candidateId: true, snapshot: true } });
        if (queued.length >= QUEUE_LIMIT || queued.some(row => row.candidateId === candidateId) ||
          boundedSize(snapshot) > MAX_SNAPSHOT_BYTES ||
          queued.reduce((sum, row) => sum + boundedSize(row.snapshot), boundedSize(snapshot)) > QUEUE_SNAPSHOT_LIMIT) throw queueFull();
        const used = await tx.cvPdfExport.count({ where: { candidateId, createdAt: { gt: plus(now, -READY_MS) } } });
        if (used >= 10) throw new BuilderError('RATE_LIMITED', undefined, undefined, 60);
        const plans = await tx.cvPdfExport.count({ where: { candidateId, OR: [
          { status: { in: running } }, { status: 'READY', expiresAt: { gt: now } }
        ] } });
        if (plans >= 3) throw queueFull();
        const existingKeys = files.filter(entry => entry.name === entry.key).map(entry => entry.key);
        const reservations = await tx.cvPdfExport.count({ where: { OR: [
          { status: { in: running } }, { storageKey: { not: null, notIn: existingKeys } }
        ] } });
        const actualBytes = files.reduce((sum, f) => sum + f.size, 0);
        if (actualBytes + (reservations + 1) * MAX_PDF_BYTES > ARTIFACT_BUDGET) throw queueFull();
        const row = await tx.cvPdfExport.create({ data: { id: randomUUID(), candidateId, operationId: key, draftId, revision,
          inputHash, snapshot, ...snapshot.versions, status: 'QUEUED', createdAt: now, retainUntil } });
        return statusDto(row, now);
      });
    } catch (error) {
      if (error instanceof BuilderError) throw error;
      // An unavailable primary or absent receipt preserves unknown outcome. There is no second write.
      let previous;
      try { previous = await replay(req, key, draftId, revision); }
      catch (cause) {
        if (cause instanceof BuilderError && cause.code !== 'SERVICE_UNAVAILABLE') throw cause;
      }
      if (previous) return previous;
      throw new BuilderError('MUTATION_OUTCOME_UNKNOWN', undefined, undefined, 1);
    }
  }

  const status = (req, id) => actor(req, async (tx, now) => {
    const row = await findForRead(tx, req, id);
    assertAccess(row, now);
    return statusDto(row, now);
  });

  const cancel = (req, id) => actor(req, async (tx, now) => {
    const row = await findForRead(tx, req, id);
    if (row.status === 'CANCELLED') return;
    assertAccess(row, now);
    if (!running.includes(row.status)) throw new BuilderError('CANNOT_CANCEL');
    await recordTerminal(tx, row, 'CANCELLED');
  });

  const readable = (req, id, earlier) => actor(req, async (tx, now) => {
    const row = await findForRead(tx, req, id);
    assertAccess(row, now);
    if (row.status === 'FAILED' && ['ARTIFACT_MISSING', 'ARTIFACT_INTEGRITY_FAILURE'].includes(row.failureCode)) {
      throw new BuilderError(row.failureCode);
    }
    if (row.status !== 'READY') throw new BuilderError('ARTIFACT_NOT_READY');
    if (earlier && (earlier.storageKey !== row.storageKey || earlier.contentHash !== row.contentHash ||
      earlier.sizeBytes !== row.sizeBytes || earlier.pageCount !== row.pageCount)) throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
    return row;
  });

  const failedRead = (req, earlier, code) => actor(req, async (tx, now) => {
    const row = await findForRead(tx, req, earlier.id);
    assertAccess(row, now);
    if (row.status === 'READY' && row.storageKey === earlier.storageKey) await recordTerminal(tx, row, 'FAILED', code);
  });

  const leaseMatch = (row, job, now) => row.status === 'RENDERING' && row.leaseId === job.leaseId &&
    row.storageKey === job.storageKey && row.leaseUntil > now;

  const claim = job => system(job, async (tx, row, now, active) => {
    if (row.status !== 'QUEUED') return null;
    if (!active || !await hasDraft(tx, row) || now - row.createdAt >= QUEUE_MS) {
      await recordTerminal(tx, row, 'FAILED', !active ? 'ACCOUNT_INACTIVE' :
        now - row.createdAt >= QUEUE_MS ? 'QUEUE_TIMEOUT' : 'DRAFT_DELETED');
      return null;
    }
    try {
      verifyVersions(row);
      if (Object.entries(row.snapshot.versions).some(([key, value]) => row[key] !== value)) {
        throw new BuilderError('RENDERER_UNAVAILABLE');
      }
    } catch {
      await recordTerminal(tx, row, 'FAILED', 'RENDERER_UNAVAILABLE');
      return null;
    }
    const claimed = { status: 'RENDERING', leaseId: randomUUID(), leaseUntil: plus(now, RENDER_LEASE_MS),
      storageKey: randomUUID() + '.pdf' };
    const updated = await tx.cvPdfExport.updateMany({ where: { ...scope(row), status: 'QUEUED' }, data: claimed });
    return updated.count === 1 ? { ...row, ...claimed } : null;
  });

  const canWrite = job => system(job, async (tx, row, now, active) =>
    Boolean(active && leaseMatch(row, job, now) && await hasDraft(tx, row)));

  const ready = (job, metadata) => system(job, async (tx, row, now, active) => {
    if (!active || !leaseMatch(row, job, now) || !await hasDraft(tx, row)) return false;
    return (await tx.cvPdfExport.updateMany({
      where: { ...scope(row), status: 'RENDERING', leaseId: job.leaseId, leaseUntil: { gt: now } },
      data: { ...metadata, status: 'READY', expiresAt: plus(now, READY_MS), snapshot: Prisma.DbNull,
        leaseId: null, leaseUntil: null }
    })).count === 1;
  });

  const fail = (job, code) => system(job, async (tx, row) => {
    if (row.status === 'RENDERING' && row.leaseId === job.leaseId) {
      await recordTerminal(tx, row, 'FAILED', failedCodes.has(code) ? code : 'RENDERER_UNAVAILABLE');
    }
  });

  async function pinned(tx, row, now) {
    return (await tx.cvResumePublish.count({ where: { candidateId: row.candidateId, exportId: row.id,
      status: { in: ['PENDING', 'ABANDONED'] }, leaseUntil: { gt: now } } })) > 0;
  }
  const reconcileState = (job, existingKeys) => system(job, async (tx, row, now) => {
    if (row.status === 'RENDERING' && row.leaseUntil <= now) await recordTerminal(tx, row, 'FAILED', 'RENDER_TIMEOUT');
    else if (row.status === 'QUEUED' && now - row.createdAt >= QUEUE_MS) await recordTerminal(tx, row, 'FAILED', 'QUEUE_TIMEOUT');
    else if (row.status === 'READY' && !await pinned(tx, row, now)) {
      if (row.expiresAt <= now) await recordTerminal(tx, row, 'EXPIRED');
      else if (existingKeys && !existingKeys.has(row.storageKey)) await recordTerminal(tx, row, 'FAILED', 'ARTIFACT_MISSING');
    }
  });

  const cleanupProof = (job, active) => system(job, async (tx, row, now) => {
    if (active() || !terminal.includes(row.status) || row.storageKey !== job.storageKey ||
      (row.leaseUntil && +row.leaseUntil + GRACE_MS > now) || await pinned(tx, row, now)) return false;
    return true;
  });
  const clearKey = job => system(job, async (tx, row) => {
    if (terminal.includes(row.status) && row.storageKey === job.storageKey) {
      await tx.cvPdfExport.updateMany({ where: { ...scope(row), status: row.status, storageKey: row.storageKey },
        data: { storageKey: null } });
    }
  });
  const purge = job => system(job, async (tx, row, now) => {
    if (!terminal.includes(row.status) || row.storageKey || row.retainUntil > now || now - row.createdAt < READY_MS ||
      await pinned(tx, row, now)) return;
    await tx.cvPdfExport.deleteMany({ where: { ...scope(row), status: row.status, storageKey: null } });
  });

  return { replay, reserve, status, cancel, readable, failedRead, claim, canWrite, ready, fail, reconcileState,
    cleanupProof, clearKey, purge };
}

module.exports = { exportRecords, unavailable, QUEUE_MS, RENDER_LEASE_MS, READY_MS, GRACE_MS, QUEUE_LIMIT, terminal };
