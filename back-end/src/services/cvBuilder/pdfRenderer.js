'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { BuilderError } = require('./errors');
const { basicPdf, hash, MAX_PAGES, MAX_SNAPSHOT_BYTES } = require('./pdfDocument');

const RENDER_MS = 15000;
const RECYCLE_JOBS = 50;
const allowedEnv = /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|LANG|LC_ALL)$/i;
const safeWorkerErrors = new Set(['PDF_PAGE_LIMIT', 'PDF_TOO_LARGE', 'ARTIFACT_INTEGRITY_FAILURE', 'RENDERER_UNAVAILABLE']);

function workerEnv(browserPath, temporary) {
  if (browserPath && !path.isAbsolute(browserPath)) throw new BuilderError('RENDERER_UNAVAILABLE');
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedEnv.test(key))),
    ...(browserPath && { PLAYWRIGHT_BROWSERS_PATH: browserPath }),
    TMP: temporary, TEMP: temporary, TMPDIR: temporary };
}

async function removeWorkerDirectory(temporary) {
  const base = await fs.realpath(os.tmpdir());
  const item = await fs.lstat(temporary);
  const real = await fs.realpath(temporary);
  if (!item.isDirectory() || item.isSymbolicLink() || path.relative(base, path.dirname(real)) ||
    path.basename(real) !== path.basename(temporary) || !path.basename(real).startsWith('jc-cv-worker-')) {
    throw new BuilderError('RENDERER_UNAVAILABLE');
  }
  await fs.rm(real, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
}

class PdfRenderer {
  constructor({ browserPath, diagnostics = false, timeout = RENDER_MS } = {}) {
    this.browserPath = browserPath;
    this.diagnostics = diagnostics;
    this.timeout = timeout;
    this.jobs = 0;
    this.sequence = 0;
  }

  async start() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jc-cv-worker-'));
    let child;
    try {
      child = spawn(process.execPath, [path.join(__dirname, 'pdfWorker.js')], {
        env: workerEnv(this.browserPath, temporary), windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced'
      });
    } catch {
      await fs.rmdir(temporary);
      throw new BuilderError('RENDERER_UNAVAILABLE');
    }
    const worker = { child, temporary, environmentKeys: Object.keys(workerEnv(this.browserPath, temporary)) };
    this.worker = worker;
    this.jobs = 0;
    worker.ended = new Promise(resolve => child.once('close', () => {
      worker.exited = true;
      resolve();
    }));
    worker.ended.then(() => {
      if (this.worker === worker) this.rejectPending('RENDERER_UNAVAILABLE');
    });
    child.on('error', () => this.rejectPending('RENDERER_UNAVAILABLE'));
    child.on('message', payload => {
      if (!this.pending || payload?.id !== this.pending.id) {
        this.rejectPending('RENDERER_UNAVAILABLE');
        return;
      }
      if (safeWorkerErrors.has(payload.code)) this.pending.reject(new BuilderError(payload.code,
        this.diagnostics && Number.isInteger(payload.pageCount) ? { pageCount: payload.pageCount } : undefined));
      else this.pending.resolve(payload.result);
    });
    return worker;
  }

  rejectPending(code) {
    this.pending?.reject(new BuilderError(code));
  }

  async render(snapshot) {
    if (this.running || this.closing || this.unhealthy ||
      Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_BYTES) throw new BuilderError('RENDERER_UNAVAILABLE');
    this.running = true;
    const deadline = performance.now() + this.timeout;
    let timer;
    try {
      if (this.worker?.exited) await this.close();
      if (this.unhealthy) throw new BuilderError('RENDERER_UNAVAILABLE');
      const worker = this.worker || await this.start();
      const id = ++this.sequence;
      const reply = await new Promise((resolve, reject) => {
        this.pending = { id, resolve, reject };
        timer = setTimeout(() => this.rejectPending('RENDER_TIMEOUT'), Math.max(0, deadline - performance.now()));
        worker.child.send({ id, type: 'render', snapshot, diagnostics: this.diagnostics }, error => {
          if (error) this.rejectPending('RENDERER_UNAVAILABLE');
        });
      });
      basicPdf(reply?.pdf);
      if (reply.pdf.length !== reply.sizeBytes || hash(reply.pdf) !== reply.contentHash ||
        !Number.isInteger(reply.pageCount) || reply.pageCount < 1 || reply.pageCount > MAX_PAGES ||
        performance.now() >= deadline) throw new BuilderError(performance.now() >= deadline ? 'RENDER_TIMEOUT' : 'ARTIFACT_INTEGRITY_FAILURE');
      this.jobs++;
      return { ...reply, workerPid: worker.child.pid, ...(this.diagnostics && { environmentKeys: worker.environmentKeys }) };
    } catch (error) {
      await this.close();
      throw error instanceof BuilderError ? error : new BuilderError('RENDERER_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      this.pending = null;
      this.running = false;
      if (this.jobs >= RECYCLE_JOBS) await this.close();
    }
  }

  async close() {
    if (this.closing) return this.closing;
    const worker = this.worker;
    if (!worker) return;
    this.closing = (async () => {
      this.rejectPending('RENDERER_UNAVAILABLE');
      if (worker.child.connected) worker.child.send({ type: 'shutdown' }, () => {});
      let timer;
      let exited = false;
      worker.ended.then(() => { exited = true; });
      try {
        await Promise.race([worker.ended, new Promise(resolve => {
          timer = setTimeout(() => { worker.child.kill(); resolve(); }, 2000);
        })]);
      } finally { clearTimeout(timer); }
      // Wait for the owned process to exit before reusing the slot.
      if (!exited) {
        try {
          await Promise.race([worker.ended, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
        } finally { clearTimeout(timer); }
      }
      if (!exited) {
        this.unhealthy = true;
        throw new BuilderError('RENDERER_UNAVAILABLE');
      }
      try { await removeWorkerDirectory(worker.temporary); }
      catch (error) { if (error.code !== 'ENOENT') this.unhealthy = true; }
      if (this.worker === worker) this.worker = null;
    })();
    try { await this.closing; } finally { this.closing = null; }
  }
}

module.exports = { PdfRenderer, workerEnv, RENDER_MS, RECYCLE_JOBS };
