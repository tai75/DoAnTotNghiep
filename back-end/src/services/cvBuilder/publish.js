'use strict';

const { randomUUID } = require('node:crypto');
const { BuilderError } = require('./errors');
const { dbNow } = require('./drafts');
const { inspectPdf } = require('./pdfDocument');
const { publishRecords, referenced, BATCH_SIZE, FENCE, unknown } = require('./publishRecords');

const retryable = new Set(['STORAGE_UNAVAILABLE', 'RESUME_QUOTA_EXCEEDED', 'UNAUTHENTICATED', 'ROLE_FORBIDDEN']);
const owner = row => row.candidateId + '-' + row.operationId;

function createPublishService({ database, artifacts, resumes }) {
  const records = publishRecords(database);
  const activeOwners = new Set();
  let cursor;
  let sweeping;

  async function settle(job, error) {
    if (error.code === 'MUTATION_OUTCOME_UNKNOWN') return;
    await records.fail(job, { abandoned: error.collision || !retryable.has(error.code),
      collision: error.collision === true }).catch(() => {});
  }

  async function publish(req, operationId, exportId, input) {
    const plan = { leaseId: randomUUID(), storageKey: randomUUID() + '.pdf' };
    const isBusy = () => activeOwners.has(req.cvOwnerId);
    let claim;
    try {
      claim = await records.reserve(req, operationId, exportId, input, plan, isBusy);
    } catch (error) {
      if (error instanceof BuilderError && error.code !== 'MUTATION_OUTCOME_UNKNOWN') throw error;
      claim = await records.reconcile(req, operationId, exportId, input, plan.leaseId);
    }
    if (!claim.job) return claim;
    if (isBusy()) throw unknown();
    const { job, source, retry } = claim;
    activeOwners.add(req.cvOwnerId);
    try {
      let proof;
      try {
        await records.authorizeCopy(req, job, source);
        const bytes = await artifacts.read(source.storageKey, source);
        const inspected = await inspectPdf(bytes).catch(() => { throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE'); });
        if (inspected.pageCount !== source.pageCount || inspected.sizeBytes !== source.sizeBytes ||
          inspected.contentHash !== job.contentHash) throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
        const started = performance.now();
        const remaining = await records.authorizeCopy(req, job, source);
        proof = await resumes.put(job.storageKey, bytes, { owner: owner(job), retry, beforeLink() {
          if (performance.now() >= started + remaining) throw unknown();
        } });
      } catch (error) {
        if (!(error instanceof BuilderError)) {
          // The storage or primary acknowledgement is ambiguous. Preserve the reservation and bytes.
          return records.reconcile(req, operationId, exportId, input);
        }
        await settle(job, error);
        throw error;
      }
      try {
        return await records.finalize(req, job, source, input, proof);
      } catch (error) {
        if (!(error instanceof BuilderError) || error.code === 'MUTATION_OUTCOME_UNKNOWN') {
          return records.reconcile(req, operationId, exportId, input);
        }
        await settle(job, error);
        throw error;
      }
    } finally {
      activeOwners.delete(req.cvOwnerId);
    }
  }

  async function cleanupBatch() {
    const now = await dbNow(database);
    const states = { OR: [
      { status: 'PENDING', leaseUntil: { lte: now } }, { status: { in: ['RETRYABLE', 'ABANDONED'] } },
      { status: 'COMMITTED', resumeId: null, retainUntil: { lte: now } }
    ] };
    const where = cursor ? { AND: [states, { OR: [
      { candidateId: { gt: cursor.candidateId } },
      { candidateId: cursor.candidateId, operationId: { gt: cursor.operationId } }
    ] }] } : states;
    const batch = await database.cvResumePublish.findMany({ where, orderBy: [{ candidateId: 'asc' }, { operationId: 'asc' }],
      take: BATCH_SIZE, select: { candidateId: true, operationId: true } });
    cursor = batch.length === BATCH_SIZE ? batch.at(-1) : null;
    for (const entry of batch) {
      try {
        const row = await records.cleanupProof(entry, id => activeOwners.has(id));
        if (!row) continue;
        if (row.inputHash === FENCE) { await records.purge(row); continue; }
        if (await referenced(database, row.storageKey)) continue;
        if (await resumes.removeOwned(row.storageKey, owner(row), { contentHash: row.contentHash })) await records.purge(row);
      } catch {
        // An unconfirmed DB read or unlink keeps the journal for a later bounded pass.
      }
    }
  }

  function sweep() {
    sweeping ??= cleanupBatch().finally(() => { sweeping = null; });
    return sweeping;
  }

  return { publish, sweep, recovery: records.recovery, fence: records.fence };
}

module.exports = { createPublishService };
