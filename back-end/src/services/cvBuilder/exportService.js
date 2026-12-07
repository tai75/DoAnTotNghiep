'use strict';

const path = require('node:path');
const config = require('../../config/env');
const prisma = require('../../config/prisma');
const { dbNow } = require('./drafts');
const { BuilderError } = require('./errors');
const { exportRecords, unavailable, QUEUE_MS, READY_MS, GRACE_MS, QUEUE_LIMIT, terminal } = require('./exportRecords');
const { inspectPdf } = require('./pdfDocument');
const { artifactStorage } = require('./artifactStorage');
const { PdfRenderer } = require('./pdfRenderer');
const { createPublishService } = require('./publish');
const { journaledPdf } = require('../../storage/journaledPdf');

const idOrder = [{ createdAt: 'asc' }, { id: 'asc' }];
const canExpire = ['ARTIFACT_MISSING', 'ARTIFACT_INTEGRITY_FAILURE'];

function exportService({ database, storage, renderer, auto = true, records = exportRecords(database), sweepPublishes }) {
  let inFlight;
  let pending = 0;
  let admission = Promise.resolve();
  let ticking;
  let timer;
  let startup;
  let stopping = false;
  let nextSweep = 0;
  let activeId;

  async function run() {
    if (await database.cvPdfExport.count({ where: { status: 'RENDERING' } })) return;
    const candidate = await database.cvPdfExport.findFirst({ where: { status: 'QUEUED' }, orderBy: idOrder,
      select: { id: true, candidateId: true } });
    if (!candidate) return;
    const job = await records.claim(candidate);
    if (!job) return;
    activeId = job.id;
    try {
      let rendered;
      try {
        rendered = await renderer.render(job.snapshot);
        if (!await records.canWrite(job)) return;
        await storage.put(job.storageKey, rendered.pdf, { owner: job.id });
      } catch (error) {
        await records.fail(job, error.collision ? 'ARTIFACT_INTEGRITY_FAILURE' : error.code);
        return;
      }
      // A rejected finalization may have committed. Preserve the bytes and let the primary reconcile.
      const { contentHash, sizeBytes, pageCount } = rendered;
      return await records.ready(job, { contentHash, sizeBytes, pageCount });
    } finally {
      activeId = null;
    }
  }

  async function sweep() {
    const now = await dbNow(database);
    const files = await storage.inventory().catch(() => null);
    const keys = files && new Set(files.filter(item => item.name === item.key).map(item => item.key));
    const due = await database.cvPdfExport.findMany({ where: { OR: [
      { status: 'RENDERING', leaseUntil: { lte: now } },
      { status: 'QUEUED', createdAt: { lte: new Date(+now - QUEUE_MS) } },
      { status: 'READY', expiresAt: { lte: now } },
      ...(keys ? [{ status: 'READY', storageKey: { notIn: [...keys] } }] : [])
    ] }, orderBy: idOrder, take: 32, select: { id: true, candidateId: true } });
    for (const row of due) if (row.id !== activeId) await records.reconcileState(row, keys);
    if (!files) return;

    const cutoff = new Date(+now - GRACE_MS);
    const cleanup = await database.cvPdfExport.findMany({
      where: { status: { in: terminal }, storageKey: { not: null },
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: cutoff } }] },
      orderBy: idOrder, take: 32, select: { id: true, candidateId: true, storageKey: true, contentHash: true,
        sizeBytes: true, failureCode: true }
    });
    for (const job of cleanup) {
      if (job.failureCode === 'ARTIFACT_INTEGRITY_FAILURE') continue;
      if (!await records.cleanupProof(job, () => activeId === job.id)) continue;
      try {
        const expected = job.contentHash ? { contentHash: job.contentHash, sizeBytes: job.sizeBytes } : undefined;
        if (!await storage.removeOwned(job.storageKey, job.id, expected)) continue;
        if ((await storage.inventory()).some(file => file.key === job.storageKey)) continue;
        await records.clearKey(job);
      } catch {
        // The journal stays available for the next reconciled attempt.
      }
    }

    // Files without a surviving ledger row lack operation-scoped ownership proof. Inventory still counts their bytes.
    const tombstones = await database.cvPdfExport.findMany({ where: { status: { in: terminal },
      storageKey: null, retainUntil: { lte: now }, createdAt: { lte: new Date(+now - READY_MS) } },
    orderBy: idOrder, take: 32, select: { id: true, candidateId: true } });
    for (const job of tombstones) await records.purge(job);
  }

  function tick() {
    if (ticking || stopping) return ticking;
    ticking = (async () => {
      if (performance.now() >= nextSweep) {
        await sweep();
        await sweepPublishes?.().catch(() => {});
        nextSweep = performance.now() + 5000;
      }
      if (!stopping) {
        inFlight = run();
        await inFlight;
      }
    })().finally(() => { ticking = null; inFlight = null; });
    return ticking;
  }

  function schedule() {
    if (auto && !stopping) tick()?.catch(() => {});
  }

  function start() {
    startup ??= (async () => {
      await storage.initialize();
      await sweep();
      if (auto && !stopping) {
        timer = setInterval(schedule, 1000);
        timer.unref();
        schedule();
      }
    })().catch(error => { startup = null; throw error; });
    return startup;
  }

  async function close() {
    stopping = true;
    clearInterval(timer);
    await startup?.catch(() => {});
    await Promise.allSettled([renderer.close(), admission, ticking, inFlight]);
  }

  async function enqueue(req, key, draftId, revision) {
    if (stopping) throw unavailable();
    const existing = await records.replay(req, key, draftId, revision);
    if (existing) return existing;
    const queued = await database.cvPdfExport.count({ where: { status: 'QUEUED' } });
    if (queued + pending >= QUEUE_LIMIT) throw new BuilderError('RESOURCE_QUEUE_FULL', undefined, undefined, 1);
    pending++;
    const task = admission.then(async () => {
      if (stopping) throw unavailable();
      await storage.checkHeadroom();
      return records.reserve(req, key, draftId, revision, await storage.inventory());
    });
    admission = task.catch(() => {});
    try {
      return await task;
    } finally {
      pending--;
      schedule();
    }
  }

  async function pdf(req, id) {
    const row = await records.readable(req, id);
    let bytes;
    try {
      bytes = await storage.read(row.storageKey, row);
      const metadata = await inspectPdf(bytes);
      if (metadata.pageCount !== row.pageCount) throw new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
    } catch (error) {
      const code = canExpire.includes(error.code) ? error.code : error.code === 'STORAGE_UNAVAILABLE' ? null : 'ARTIFACT_INTEGRITY_FAILURE';
      if (!code) throw error;
      await records.failedRead(req, row, code);
      throw new BuilderError(code);
    }
    await records.readable(req, id, row);
    return bytes;
  }

  async function cancel(req, id) {
    await records.cancel(req, id);
    if (activeId === id) await renderer.close().catch(() => {});
  }

  return { start, close, enqueue, status: records.status, cancel, pdf, tick, sweep };
}

let instance;
let artifacts;
let publisher;
function exportsAllowed() {
  return config.cvBuilder.enabled && config.cvBuilder.previewSecret && config.cvBuilder.exportEnabled;
}

function publishAllowed() {
  return exportsAllowed() && config.cvBuilder.publishEnabled;
}

function loadCvPublisher() {
  publisher ??= (async () => {
    const resumes = journaledPdf({ directory: config.storageDirectories.resumes,
      journal: path.join(config.storageRoot, 'resume-journal') });
    await resumes.initialize();
    return createPublishService({ database: prisma, artifacts, resumes });
  })().catch(error => { publisher = null; throw error; });
  return publisher;
}

async function sweepCvPublisher() {
  await (await loadCvPublisher()).sweep();
}

async function startCvExports() {
  if (!exportsAllowed()) return null;
  artifacts ??= artifactStorage(path.join(config.storageRoot, 'cv-artifacts'));
  instance ??= exportService({ database: prisma, storage: artifacts,
    renderer: new PdfRenderer({ browserPath: config.cvBuilder.browserPath }),
    sweepPublishes: publishAllowed() ? sweepCvPublisher : undefined });
  await instance.start();
  return instance;
}

async function startCvPublisher() {
  if (!publishAllowed()) return null;
  await startCvExports();
  return loadCvPublisher();
}

async function stopCvExports() {
  await instance?.close();
}

module.exports = { exportService, startCvExports, stopCvExports, exportsAllowed, startCvPublisher };
