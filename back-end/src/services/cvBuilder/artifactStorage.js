'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { BuilderError } = require('./errors');
const { UUID4 } = require('./document');
const { MAX_PDF_BYTES, hash } = require('./pdfDocument');
const { journaledPdf } = require('../../storage/journaledPdf');
const { directoryBoundary } = require('../../storage/boundary');

const missing = () => new BuilderError('ARTIFACT_MISSING');
const invalid = () => new BuilderError('ARTIFACT_INTEGRITY_FAILURE');
const unavailable = () => new BuilderError('STORAGE_UNAVAILABLE');

function artifactKey(name) {
  return typeof name === 'string' && name.endsWith('.pdf') && UUID4.test(name.slice(0, -4));
}
function journalKey(name) {
  if (artifactKey(name)) return name;
  if (name.endsWith('.owned') && artifactKey(name.slice(0, -6))) return name.slice(0, -6);
  const [ownedKey, proof] = name.split('.owned-');
  if (artifactKey(ownedKey) && proof && UUID4.test(proof.replace(/\.hold$/, ''))) return ownedKey;
  const [key, suffix] = name.split('.stage-');
  return artifactKey(key) && UUID4.test(suffix || '') ? key : null;
}

function artifactStorage(location) {
  const root = path.resolve(location);
  const boundary = directoryBoundary(root);
  const files = journaledPdf({ directory: root, boundary });
  async function initialize() {
    try {
      await boundary.initialize({ create: true });
      const stats = await fs.lstat(root);
      if (process.platform !== 'win32' && (stats.mode & 0o077)) throw unavailable();
      await files.initialize();
    } catch { throw unavailable(); }
  }
  async function read(key, row) {
    if (!artifactKey(key)) throw invalid();
    let handle;
    try {
      await boundary.check();
      const opened = await boundary.open(key);
      handle = opened.handle;
      const size = Number(opened.stat.size);
      if (size !== row.sizeBytes || size <= 0 || size > MAX_PDF_BYTES) throw invalid();
      const result = Buffer.alloc(size);
      for (let offset = 0; offset < result.length;) {
        const { bytesRead } = await handle.read(result, offset, result.length - offset, offset);
        if (!bytesRead) throw invalid();
        offset += bytesRead;
      }
      if ((await handle.stat({ bigint: true })).size !== opened.stat.size || hash(result) !== row.contentHash) throw invalid();
      return result;
    } catch (error) {
      if (error instanceof BuilderError) throw error;
      if (error.code === 'ENOENT') throw missing();
      if (error.code === 'UNSAFE_STORAGE_FILE') throw invalid();
      throw unavailable();
    } finally { await handle?.close(); }
  }
  async function inventory() {
    try {
      const files = [];
      await boundary.check();
      const dir = await fs.opendir(root);
      for await (const entry of dir) {
        if (!entry.isFile() || !journalKey(entry.name) || files.length >= 4096) throw unavailable();
        const stats = await boundary.fileStat(entry.name);
        files.push({ name: entry.name, key: journalKey(entry.name), size: Number(stats.size),
          inode: stats.ino, device: stats.dev });
      }
      const final = new Map(files.filter(item => item.name === item.key).map(item => [item.key, item]));
      // A witness hard link shares the final inode and consumes no second PDF allocation.
      return files.filter(item => !item.name.includes('.owned-') || item.name.endsWith('.hold') || !item.inode ||
        final.get(item.key)?.inode !== item.inode || final.get(item.key)?.device !== item.device);
    } catch { throw unavailable(); }
  }
  async function checkHeadroom() {
    await boundary.check().catch(() => { throw unavailable(); });
    const stats = await fs.statfs(root).catch(() => { throw unavailable(); });
    if (stats.bavail * stats.bsize < 2 * MAX_PDF_BYTES) throw unavailable();
  }
  return { initialize, put: files.put, removeOwned: files.removeOwned, read, inventory, checkHeadroom };
}

module.exports = { artifactStorage };
