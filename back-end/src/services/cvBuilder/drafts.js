'use strict';

const { createHash, randomUUID, randomInt } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Prisma } = require('@prisma/client');
const prisma = require('../../config/prisma');
const { accessSessionUser } = require('../../middleware/auth');
const { lockTalentCandidate } = require('../talentInvitation.service');
const { BuilderError } = require('./errors');
const { compactCanonical, emptyDocument, validateDraft, settings } = require('./document');
const { MAX_REVISION, operationWindow } = require('./requests');
const { profileSelect, mapProfile, createPreview, tokenParts, assertPreviewCurrent, allocateRecordIds } = require('./profile');

const DRAFT_LIMIT = 10;
const RECEIPT_LIMIT = 5000;
const MUTATIONS_PER_MINUTE = 30;
const MINUTE = 60_000;
const readCommitted = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const readSnapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const metadataSelect = {
  id: true, name: true, revision: true, schemaVersion: true, createdAt: true, updatedAt: true,
  templateId: true, fontId: true, paletteId: true
};
const draftSelect = { ...metadataSelect, document: true };
const notFound = () => new BuilderError('RESOURCE_NOT_FOUND');

async function dbNow(database) {
  const [result] = await database.$queryRaw`SELECT UTC_TIMESTAMP(3) AS now`;
  if (!(result?.now instanceof Date) || !Number.isFinite(+result.now)) throw new BuilderError('SERVICE_UNAVAILABLE');
  return result.now;
}

async function resolveOwner(userId, database = prisma) {
  const candidate = await database.candidate.findUnique({ where: { userId }, select: { id: true } });
  if (!candidate) throw notFound();
  return candidate.id;
}

async function checkActor(database, req, now) {
  const authorized = await accessSessionUser({
    sid: req.authSession.id, userId: req.user.id, tokenVersion: req.user.tokenVersion
  }, database, now);
  if (!authorized) throw new BuilderError('UNAUTHENTICATED');
  if (authorized.user.role !== 'CANDIDATE') throw new BuilderError('ROLE_FORBIDDEN');
}

async function lockActor(tx, req) {
  if (!(await lockTalentCandidate(tx, req.cvOwnerId))) throw notFound();
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${req.user.id} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${req.authSession.id} FOR SHARE`;
  const now = await dbNow(tx);
  await checkActor(tx, req, now);
  if (await resolveOwner(req.user.id, tx) !== req.cvOwnerId) throw notFound();
  return now;
}

function storedSettings(draft) {
  return settings({ templateId: draft.templateId, fontId: draft.fontId, paletteId: draft.paletteId });
}

function metadata(draft) {
  return { id: draft.id, name: draft.name, revision: draft.revision, schemaVersion: draft.schemaVersion,
    settings: storedSettings(draft), createdAt: draft.createdAt.toISOString(), updatedAt: draft.updatedAt.toISOString() };
}

async function findDraft(database, candidateId, id) {
  const draft = await database.cvDraft.findFirst({ where: { id, candidateId }, select: draftSelect });
  if (!draft) throw notFound();
  return draft;
}

function checkVersion(draft) {
  if (draft.schemaVersion !== 1 || draft.document?.schemaVersion !== 1) throw new BuilderError('SCHEMA_VERSION_UNSUPPORTED');
}

async function readDraft(candidateId, id) {
  const draft = await findDraft(prisma, candidateId, id);
  checkVersion(draft);
  return { ...metadata(draft), document: validateDraft(draft.document) };
}

async function listDrafts(candidateId) {
  const where = { candidateId };
  return prisma.$transaction(async tx => {
    const items = await tx.cvDraft.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: DRAFT_LIMIT, select: metadataSelect });
    const used = await tx.cvDraft.count({ where });
    return { items: items.map(metadata), quota: { used, limit: DRAFT_LIMIT } };
  }, readSnapshot);
}

async function profileSnapshot(req, chosen) {
  return prisma.$transaction(async tx => {
    const now = await dbNow(tx);
    await checkActor(tx, req, now);
    const profile = await tx.candidate.findFirst({ where: { id: req.cvOwnerId, userId: req.user.id },
      select: profileSelect(chosen) });
    if (!profile) throw notFound();
    return { profile, now };
  }, readSnapshot);
}

async function previewProfile(req, chosen, secret) {
  const { profile, now } = await profileSnapshot(req, chosen);
  return createPreview(secret, req.cvOwnerId, chosen, mapProfile(profile, chosen), now);
}

function operation(kind, operationId, id, input) {
  const inputHash = createHash('sha256').update(compactCanonical({ kind, id, input })).digest('hex');
  return { kind, operationId, inputHash };
}

function lookupReceipt(tx, candidateId, operationId) {
  return tx.cvDraftMutation.findUnique({ where: { candidateId_operationId: { candidateId, operationId } },
    select: { inputHash: true, kind: true, draftId: true, revision: true } });
}

function ack(receipt, op) {
  if (receipt.inputHash !== op.inputHash || receipt.kind !== op.kind) throw new BuilderError('OPERATION_CONFLICT');
  return { operationId: op.operationId, draftId: receipt.draftId, revision: receipt.revision };
}

async function reconcile(req, op) {
  // Recheck authorization and inspect the receipt on the primary after the owner lock.
  let receipt;
  try {
    receipt = await prisma.$transaction(async tx => {
      operationWindow(op.operationId, await lockActor(tx, req));
      return lookupReceipt(tx, req.cvOwnerId, op.operationId);
    }, readCommitted);
  } catch (error) {
    if (error instanceof BuilderError &&
      ['UNAUTHENTICATED', 'ROLE_FORBIDDEN', 'RESOURCE_NOT_FOUND', 'OPERATION_EXPIRED'].includes(error.code)) throw error;
  }
  if (receipt) return ack(receipt, op);
  throw new BuilderError('MUTATION_OUTCOME_UNKNOWN', undefined, undefined, 1);
}

function retryableRollback(error, workError) {
  return error.code === 'P2034' ||
    (error === workError && error.code === 'P2010' && ['1213', '1205'].includes(String(error.meta?.code)));
}

async function withOperation(req, op, work) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let workError;
    try {
      return await prisma.$transaction(async tx => {
        try {
          const now = await lockActor(tx, req);
          const expiresAt = operationWindow(op.operationId, now);
          const existing = await lookupReceipt(tx, req.cvOwnerId, op.operationId);
          if (existing) return ack(existing, op);
          if (!work) return null;
          const result = await work(tx, now);
          const receipt = { candidateId: req.cvOwnerId, operationId: op.operationId, kind: op.kind,
            inputHash: op.inputHash, draftId: result.draftId, revision: result.revision, createdAt: now, expiresAt };
          await tx.cvDraftMutation.create({ data: receipt });
          return ack(receipt, op);
        } catch (error) {
          workError = error;
          throw error;
        }
      }, readCommitted);
    } catch (error) {
      if (error instanceof BuilderError) throw error;
      if (retryableRollback(error, workError)) {
        if (attempt === 3) throw new BuilderError('CONCURRENT_UPDATE', undefined, undefined, 1);
        await delay(randomInt(5, 26) * attempt);
        continue;
      }
      if (!work) throw new BuilderError('SERVICE_UNAVAILABLE');
      return reconcile(req, op);
    }
  }
}

async function checkReceiptQuota(tx, candidateId, now) {
  const recent = await tx.cvDraftMutation.count({ where: { candidateId, createdAt: { gt: new Date(+now - MINUTE) } } });
  if (recent >= MUTATIONS_PER_MINUTE) throw new BuilderError('RATE_LIMITED', undefined, undefined, 60);
  const live = await tx.cvDraftMutation.count({ where: { candidateId, expiresAt: { gt: now } } });
  if (live >= RECEIPT_LIMIT) throw new BuilderError('RATE_LIMITED', undefined, undefined, 60);
}

async function createDraft(req, key, input, secret) {
  const op = operation('CREATE', key, null, input);
  let profileConfirmation;
  let profileError;
  if (input.source === 'PROFILE') {
    const replay = await withOperation(req, op);
    if (replay) return replay;
    try {
      const { profile, now } = await profileSnapshot(req, input.selection);
      if (tokenParts(input.importToken).deadline <= +now) throw new BuilderError('PROFILE_PREVIEW_EXPIRED');
      let mapped;
      try {
        mapped = mapProfile(profile, input.selection);
      } catch (error) {
        if (error.code === 'DOCUMENT_TOO_LARGE') throw new BuilderError('PROFILE_PREVIEW_STALE');
        throw error;
      }
      const deadline = assertPreviewCurrent(secret, req.cvOwnerId, input.selection, mapped, input.importToken, now);
      profileConfirmation = { deadline, document: allocateRecordIds(mapped.documentPreview) };
    } catch (error) {
      // A receipt committed during the unlocked profile read takes precedence over stale confirmation.
      profileError = error instanceof BuilderError ? error : new BuilderError('SERVICE_UNAVAILABLE');
    }
  }
  return withOperation(req, op, async (tx, now) => {
    if (profileError) throw profileError;
    if (profileConfirmation && profileConfirmation.deadline <= +now) throw new BuilderError('PROFILE_PREVIEW_EXPIRED');
    const candidateId = req.cvOwnerId;
    await checkReceiptQuota(tx, candidateId, now);
    const count = await tx.cvDraft.count({ where: { candidateId } });
    if (count >= DRAFT_LIMIT) throw new BuilderError('DRAFT_QUOTA_EXCEEDED', { limit: DRAFT_LIMIT, used: count });
    const id = randomUUID();
    const document = profileConfirmation?.document || input.document || emptyDocument();
    await tx.cvDraft.create({ data: { id, candidateId, name: input.name, document,
      schemaVersion: 1, revision: 1, ...input.settings, createdAt: now, updatedAt: now }, select: { id: true } });
    return { draftId: id, revision: 1 };
  });
}

function matchRevision(draft, expected, status) {
  if (draft.revision !== expected) throw new BuilderError('REVISION_CONFLICT', { currentRevision: draft.revision }, status);
  checkVersion(draft);
}

async function updateDraft(req, key, id, input) {
  const op = operation('UPDATE', key, id, input);
  return withOperation(req, op, async (tx, now) => {
    const candidateId = req.cvOwnerId;
    const draft = await findDraft(tx, candidateId, id);
    matchRevision(draft, input.expectedRevision, 409);
    await checkReceiptQuota(tx, candidateId, now);
    const changes = {};
    if (input.name !== undefined && input.name !== draft.name) changes.name = input.name;
    if (input.settings && compactCanonical(input.settings) !== compactCanonical(storedSettings(draft))) Object.assign(changes, input.settings);
    if (input.document && compactCanonical(input.document) !== compactCanonical(draft.document)) {
      changes.document = input.document;
      changes.schemaVersion = input.document.schemaVersion;
    }
    if (!Object.keys(changes).length) return { draftId: id, revision: draft.revision };
    if (draft.revision === MAX_REVISION) throw new BuilderError('REVISION_LIMIT', { currentRevision: draft.revision });
    const updated = await tx.cvDraft.updateMany({
      where: { id, candidateId, revision: input.expectedRevision },
      data: { ...changes, revision: { increment: 1 }, updatedAt: now }
    });
    if (updated.count !== 1) {
      const current = await findDraft(tx, candidateId, id);
      throw new BuilderError('REVISION_CONFLICT', { currentRevision: current.revision });
    }
    return { draftId: id, revision: draft.revision + 1 };
  });
}

async function closeDraftArtifactAccess(tx, candidateId, draftId) {
  await tx.cvPdfExport.updateMany({
    where: { candidateId, draftId, status: { in: ['QUEUED', 'RENDERING', 'READY'] } },
    // Keep the previous render deadline so an interrupted writer cannot outrun cleanup.
    data: { status: 'CANCELLED', failureCode: 'DRAFT_DELETED', snapshot: Prisma.DbNull, leaseId: null }
  });
  await tx.cvResumePublish.updateMany({
    where: { candidateId, draftId, status: { in: ['PENDING', 'RETRYABLE'] } },
    data: { status: 'ABANDONED', leaseId: null }
  });
}

async function deleteDraft(req, key, id, input) {
  const op = operation('DELETE', key, id, input);
  return withOperation(req, op, async (tx, now) => {
    const candidateId = req.cvOwnerId;
    const draft = await findDraft(tx, candidateId, id);
    matchRevision(draft, input.expectedRevision, 412);
    await checkReceiptQuota(tx, candidateId, now);
    const removed = await tx.cvDraft.deleteMany({ where: { id, candidateId, revision: input.expectedRevision } });
    if (removed.count !== 1) {
      const current = await findDraft(tx, candidateId, id);
      throw new BuilderError('REVISION_CONFLICT', { currentRevision: current.revision }, 412);
    }
    await closeDraftArtifactAccess(tx, candidateId, id);
    return { draftId: id, revision: draft.revision };
  });
}

async function cleanupExpiredReceipts(database = prisma, limit = 250) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 250) throw new RangeError('Invalid receipt batch size');
  return database.$transaction(async tx => {
    const now = await dbNow(tx);
    // Recently committed, expired receipts still count toward the rolling mutation rate.
    const expired = { expiresAt: { lte: now }, createdAt: { lte: new Date(+now - MINUTE) } };
    const batch = await tx.cvDraftMutation.findMany({ where: expired,
      orderBy: [{ expiresAt: 'asc' }, { candidateId: 'asc' }, { operationId: 'asc' }], take: limit,
      select: { candidateId: true, operationId: true } });
    if (!batch.length) return 0;
    return (await tx.cvDraftMutation.deleteMany({ where: { ...expired, OR: batch } })).count;
  }, readCommitted);
}

module.exports = { resolveOwner, listDrafts, readDraft, previewProfile, createDraft, updateDraft, deleteDraft, cleanupExpiredReceipts,
  dbNow, lockActor, findDraft, checkVersion };
