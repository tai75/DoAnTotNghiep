'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { lockTalentCandidate } = require('../talentInvitation.service');
const {
  resumePathReferenced: referenced, activeResumeCount, ACTIVE_RESUME_LIMIT,
  clearActiveResumeDefault, ensureActiveResumeDefault, resumeLifecycle
} = require('../resumeWrites');
const { BuilderError } = require('./errors');
const { compactCanonical } = require('./document');
const { dbNow, lockActor } = require('./drafts');
const { operationWindow } = require('./requests');

const HOUR = 3_600_000;
const LEASE_MS = 30_000;
const BATCH_SIZE = 32;
const RECOVERY_PAGE = 20;
// The normal publish input hash is always hex. A fence has no payload or file.
const FENCE = '!' + '0'.repeat(63);
const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const notFound = () => new BuilderError('RESOURCE_NOT_FOUND');
const busy = () => new BuilderError('RATE_LIMITED', undefined, undefined, 1);
const unknown = () => new BuilderError('MUTATION_OUTCOME_UNKNOWN', undefined, undefined, 1);
const scope = row => ({ candidateId: row.candidateId, operationId: row.operationId });
const inputHash = (exportId, input) => createHash('sha256').update(compactCanonical({ exportId, ...input })).digest('hex');
const load = (tx, row) => tx.cvResumePublish.findUnique({ where: { candidateId_operationId: scope(row) } });
const live = (row, now) => row.status === 'PENDING' && row.leaseUntil > now;

function recoveryState(operationId, row, now, resume, canFence = false) {
  if (!row) return { operationId, status: 'UNKNOWN', canFence };
  const identity = { operationId, artifactId: row.exportId, revision: row.revision, retainUntil: row.retainUntil };
  if (row.status === 'COMMITTED') return { ...identity, status: 'COMMITTED', resumeId: resume?.id ?? null,
    resumeDeleted: !resume, resumeLifecycle: resume ? resumeLifecycle(resume) : null };
  if (row.status === 'ABANDONED') return { ...identity, status: 'FAILED', terminal: true };
  if (live(row, now)) return { ...identity, status: 'PENDING' };
  if (row.status === 'RETRYABLE') return { ...identity, status: 'FAILED', terminal: false, canFence: true,
    canRetry: row.retainUntil > now };
  return { ...identity, status: 'UNKNOWN', canFence: true };
}

async function sourceFor(tx, candidateId, exportId, now, pinned = false) {
  const source = await tx.cvPdfExport.findFirst({ where: { id: exportId, candidateId }, select: {
    id: true, draftId: true, revision: true, contentHash: true, sizeBytes: true, pageCount: true, storageKey: true,
    templateVersion: true, rendererVersion: true, status: true, expiresAt: true, failureCode: true
  } });
  if (!source || source.failureCode === 'DRAFT_DELETED' || !await tx.cvDraft.findFirst({
    where: { id: source.draftId, candidateId }, select: { id: true }
  })) throw notFound();
  if (source.status === 'CANCELLED') throw new BuilderError('ARTIFACT_CANCELLED');
  if (source.status === 'EXPIRED' || (source.status === 'READY' && !pinned && source.expiresAt <= now)) {
    throw new BuilderError('ARTIFACT_EXPIRED');
  }
  if (source.status === 'FAILED' && ['ARTIFACT_MISSING', 'ARTIFACT_INTEGRITY_FAILURE'].includes(source.failureCode)) {
    throw new BuilderError(source.failureCode);
  }
  if (source.status !== 'READY') throw new BuilderError('ARTIFACT_NOT_READY');
  if (!source.storageKey || !source.contentHash || !source.sizeBytes || !source.pageCount || !source.expiresAt) {
    throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
  }
  return source;
}

function assertIdentity(row, source, earlier) {
  if (row.exportId !== source.id || row.draftId !== source.draftId || row.revision !== source.revision ||
    row.contentHash !== source.contentHash || row.templateVersion !== source.templateVersion ||
    row.rendererVersion !== source.rendererVersion || (earlier && (earlier.storageKey !== source.storageKey ||
      earlier.sizeBytes !== source.sizeBytes || earlier.pageCount !== source.pageCount))) {
    throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
  }
}

async function quota(tx, candidateId) {
  const used = await activeResumeCount(tx, candidateId);
  if (used >= ACTIVE_RESUME_LIMIT) throw new BuilderError('RESUME_QUOTA_EXCEEDED', { used, limit: ACTIVE_RESUME_LIMIT });
  return used;
}

function publishRecords(database) {
  const actor = (req, work) => database.$transaction(async tx => work(tx, await lockActor(tx, req)), transactionOptions);
  const system = (entry, work) => database.$transaction(async tx => {
    if (!await lockTalentCandidate(tx, entry.candidateId)) return null;
    const row = await load(tx, entry);
    if (!row) return null;
    return work(tx, row, await dbNow(tx));
  }, transactionOptions);

  async function receipt(tx, row, hash, now, plannedLease) {
    if (!row) return null;
    if (row.inputHash === FENCE) return null;
    if (row.inputHash !== hash) throw new BuilderError('OPERATION_CONFLICT');
    if (row.status === 'COMMITTED') {
      const existing = row.resumeId && await tx.candidateResume.findFirst({
        where: { id: row.resumeId, candidateId: row.candidateId }, select: { id: true, archivedAt: true }
      });
      if (!existing) throw new BuilderError('RESUME_GONE');
      return { operationId: row.operationId, resumeId: existing.id, resumeLifecycle: resumeLifecycle(existing) };
    }
    if (live(row, now) && row.leaseId !== plannedLease) return { operationId: row.operationId, status: 'PENDING' };
    return null;
  }

  async function reserve(req, operationId, exportId, input, plan, ownerBusy) {
    return actor(req, async (tx, now) => {
      const retainUntil = operationWindow(operationId, now);
      const candidateId = req.cvOwnerId;
      const hash = inputHash(exportId, input);
      const earlier = await load(tx, { candidateId, operationId });
      if (earlier?.inputHash === FENCE) {
        if (earlier.exportId !== exportId) throw notFound();
        throw new BuilderError('OPERATION_CONFLICT');
      }
      const saved = await receipt(tx, earlier, hash, now);
      if (saved) return saved;
      const source = await sourceFor(tx, candidateId, exportId, now);
      if (earlier?.status === 'ABANDONED') throw new BuilderError('STORAGE_UNAVAILABLE');
      if (ownerBusy() || await tx.cvResumePublish.count({ where: { candidateId, status: 'PENDING', leaseUntil: { gt: now } } })) {
        throw busy();
      }
      await quota(tx, candidateId);
      const lease = { status: 'PENDING', leaseId: plan.leaseId, leaseUntil: new Date(Math.min(+now + LEASE_MS, +retainUntil)) };
      if (earlier) {
        assertIdentity(earlier, source);
        const result = await tx.cvResumePublish.updateMany({ where: { ...scope(earlier), status: earlier.status,
          leaseId: earlier.leaseId }, data: lease });
        if (result.count !== 1) throw unknown();
        return { job: { ...earlier, ...lease }, retry: true, source };
      }
      const recent = await tx.cvResumePublish.count({ where: { candidateId, createdAt: { gt: new Date(+now - HOUR) } } });
      if (recent >= 20) throw new BuilderError('RATE_LIMITED', undefined, undefined, 60);
      if (await referenced(tx, plan.storageKey)) throw new BuilderError('STORAGE_UNAVAILABLE');
      const job = await tx.cvResumePublish.create({ data: {
        candidateId, operationId, exportId, draftId: source.draftId, revision: source.revision,
        inputHash: hash, templateVersion: source.templateVersion, rendererVersion: source.rendererVersion,
        contentHash: source.contentHash, storageKey: plan.storageKey, createdAt: now, retainUntil, ...lease
      } });
      return { job, retry: false, source };
    });
  }

  async function ownedArtifact(tx, candidateId, draftId, exportId) {
    return tx.cvPdfExport.findFirst({ where: { candidateId, draftId, ...(exportId && { id: exportId }) },
      select: { id: true, draftId: true, revision: true, templateVersion: true, rendererVersion: true, contentHash: true } });
  }

  async function assertOwnedDraft(tx, candidateId, draftId) {
    if (await tx.cvDraft.findFirst({ where: { id: draftId, candidateId }, select: { id: true } })) return;
    if (await tx.cvResumePublish.findFirst({ where: { candidateId, draftId }, select: { operationId: true } })) return;
    if (await ownedArtifact(tx, candidateId, draftId)) return;
    throw notFound();
  }

  async function readState(tx, now, row) {
    const resume = row.status === 'COMMITTED' && row.resumeId !== null && await tx.candidateResume.findFirst({
      where: { id: row.resumeId, candidateId: row.candidateId }, select: { id: true, archivedAt: true }
    });
    return recoveryState(row.operationId, row, now, resume);
  }

  function admissionEnd(key, now) {
    try { return operationWindow(key, now); }
    catch (error) {
      if (['OPERATION_EXPIRED', 'OPERATION_KEY_INVALID'].includes(error.code)) return null;
      throw error;
    }
  }

  function recovery(req, draftId, { key, before, exportId }) {
    return actor(req, async (tx, now) => {
      const candidateId = req.cvOwnerId;
      if (key) {
        const row = await load(tx, { candidateId, operationId: key });
        if (row) {
          if (row.draftId !== draftId || (exportId && row.exportId !== exportId)) throw notFound();
          return readState(tx, now, row);
        }
        await assertOwnedDraft(tx, candidateId, draftId);
        const canFence = exportId && admissionEnd(key, now) && await ownedArtifact(tx, candidateId, draftId, exportId);
        return recoveryState(key, null, now, null, Boolean(canFence));
      }
      await assertOwnedDraft(tx, candidateId, draftId);
      const rows = await tx.cvResumePublish.findMany({ where: { candidateId, draftId,
        ...(before && { operationId: { lt: before } }) }, orderBy: { operationId: 'desc' }, take: RECOVERY_PAGE + 1 });
      const items = [];
      for (const row of rows.slice(0, RECOVERY_PAGE)) items.push(await readState(tx, now, row));
      return { items, nextCursor: rows.length > RECOVERY_PAGE ? items.at(-1).operationId : null };
    });
  }

  function fence(req, draftId, exportId, operationId) {
    return actor(req, async (tx, now) => {
      const candidateId = req.cvOwnerId;
      const row = await load(tx, { candidateId, operationId });
      if (row) {
        if (row.draftId !== draftId || row.exportId !== exportId) throw notFound();
        if (row.status === 'COMMITTED' || row.status === 'ABANDONED' || live(row, now)) return readState(tx, now, row);
        // Revoke the lease under the same lock used to finalize, retaining the filesystem cleanup deadline.
        const result = await tx.cvResumePublish.updateMany({ where: { ...scope(row), status: row.status, leaseId: row.leaseId },
          data: { status: 'ABANDONED', leaseId: null } });
        if (result.count !== 1) throw unknown();
        return readState(tx, now, { ...row, status: 'ABANDONED' });
      }
      const retainUntil = admissionEnd(operationId, now);
      // Once receipts may have been purged, absence cannot establish prior outcome.
      if (!retainUntil) {
        await assertOwnedDraft(tx, candidateId, draftId);
        return recoveryState(operationId, null, now);
      }
      const artifact = await ownedArtifact(tx, candidateId, draftId, exportId);
      if (!artifact) throw notFound();
      const recent = await tx.cvResumePublish.count({ where: { candidateId, createdAt: { gt: new Date(+now - HOUR) } } });
      if (recent >= 20) throw new BuilderError('RATE_LIMITED', undefined, undefined, 60);
      const inserted = await tx.cvResumePublish.create({ data: { candidateId, operationId, exportId, draftId,
        revision: artifact.revision, templateVersion: artifact.templateVersion, rendererVersion: artifact.rendererVersion,
        contentHash: artifact.contentHash ?? '0'.repeat(64), inputHash: FENCE, storageKey: '!' + randomUUID(),
        createdAt: now, retainUntil, status: 'ABANDONED' } });
      return readState(tx, now, inserted);
    });
  }

  async function reconcile(req, operationId, exportId, input, plannedLease) {
    try {
      const result = await actor(req, async (tx, now) => {
        operationWindow(operationId, now);
        const row = await load(tx, { candidateId: req.cvOwnerId, operationId });
        const saved = await receipt(tx, row, inputHash(exportId, input), now, plannedLease);
        if (saved) return saved;
        if (row && plannedLease && row.leaseId === plannedLease && live(row, now)) {
          const source = await sourceFor(tx, req.cvOwnerId, exportId, now, true);
          assertIdentity(row, source);
          return { job: row, retry: true, source };
        }
        return null;
      });
      if (result) return result;
    } catch (error) {
      if (error instanceof BuilderError && error.code !== 'SERVICE_UNAVAILABLE') throw error;
    }
    throw unknown();
  }

  async function checkClaim(tx, req, job, earlier, now) {
    const row = await load(tx, job);
    if (!row || !live(row, now) || row.leaseId !== job.leaseId || row.storageKey !== job.storageKey) {
      // Preserve the owner-scoped draft/expiry envelope when the source itself is gone.
      await sourceFor(tx, req.cvOwnerId, job.exportId, now);
      throw unknown();
    }
    const source = await sourceFor(tx, req.cvOwnerId, job.exportId, now, true);
    assertIdentity(row, source, earlier);
    return row;
  }

  function authorizeCopy(req, job, earlier) {
    return actor(req, async (tx, now) => +(await checkClaim(tx, req, job, earlier, now)).leaseUntil - +now);
  }

  function finalize(req, job, earlier, input, bytes) {
    return actor(req, async (tx, now) => {
      await checkClaim(tx, req, job, earlier, now);
      if (bytes.sizeBytes !== earlier.sizeBytes || bytes.contentHash !== job.contentHash) throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
      const candidateId = req.cvOwnerId;
      const count = await quota(tx, candidateId);
      if (await referenced(tx, job.storageKey)) throw Object.assign(new BuilderError('STORAGE_UNAVAILABLE'), { collision: true });
      const isDefault = count === 0 || input.makeDefault;
      if (isDefault) await clearActiveResumeDefault(tx, candidateId);
      const resume = await tx.candidateResume.create({ data: { candidateId, fileName: input.fileName, path: job.storageKey,
        mimeType: 'application/pdf', size: bytes.sizeBytes, isDefault }, select: { id: true } });
      if (!isDefault) await ensureActiveResumeDefault(tx, candidateId);
      const finishTime = await dbNow(tx);
      const finished = await tx.cvResumePublish.updateMany({ where: { ...scope(job), status: 'PENDING', leaseId: job.leaseId,
        leaseUntil: { gt: finishTime } }, data: { status: 'COMMITTED', resumeId: resume.id, leaseId: null, leaseUntil: null } });
      if (finished.count !== 1) throw unknown();
      return { operationId: job.operationId, resumeId: resume.id, resumeLifecycle: 'ACTIVE' };
    });
  }

  async function fail(job, { abandoned, collision }) {
    // Called only after I/O settled or a known application-level transaction rollback.
    return system(job, async (tx, row) => {
      if (row.status !== 'PENDING' || row.leaseId !== job.leaseId) return;
      await tx.cvResumePublish.updateMany({ where: { ...scope(row), status: 'PENDING', leaseId: job.leaseId },
        data: { status: abandoned ? 'ABANDONED' : 'RETRYABLE', leaseId: collision ? row.leaseId : null } });
    });
  }

  function cleanupProof(entry, active) {
    return system(entry, async (tx, row, now) => {
      if (active(row.candidateId) || live(row, now)) return null;
      if (row.inputHash === FENCE) return row.retainUntil <= now ? row : null;
      // A terminal row retaining its former token is quarantined after a confirmed collision.
      if (row.status === 'ABANDONED' && row.leaseId) return null;
      if (row.status === 'COMMITTED' && (row.resumeId !== null || row.retainUntil > now)) return null;
      if (row.status === 'RETRYABLE' || row.status === 'PENDING') {
        let sourceAlive = false;
        if (row.retainUntil > now) {
          try { await sourceFor(tx, row.candidateId, row.exportId, now); sourceAlive = true; }
          catch (error) { if (!(error instanceof BuilderError)) throw error; }
        }
        const status = sourceAlive ? 'RETRYABLE' : 'ABANDONED';
        if (row.status !== status) {
          const updated = await tx.cvResumePublish.updateMany({ where: { ...scope(row), status: row.status, leaseId: row.leaseId },
            data: { status, leaseId: null } });
          if (updated.count !== 1) return null;
          row.status = status;
        }
        if (sourceAlive) return null;
      }
      if (row.leaseUntil && +row.leaseUntil + HOUR > now) return null;
      if (await referenced(tx, row.storageKey)) return null;
      return row;
    });
  }

  function purge(row) {
    return system(row, async (tx, current, now) => {
      if (current.retainUntil > now || now - current.createdAt < HOUR || current.storageKey !== row.storageKey ||
        !(current.status === 'ABANDONED' || (current.status === 'COMMITTED' && current.resumeId === null)) ||
        await referenced(tx, row.storageKey)) return;
      await tx.cvResumePublish.deleteMany({ where: { ...scope(current), status: current.status, resumeId: null } });
    });
  }

  return { reserve, reconcile, authorizeCopy, finalize, fail, recovery, fence, cleanupProof, purge };
}

module.exports = { publishRecords, referenced, BATCH_SIZE, FENCE, unknown };
