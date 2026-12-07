'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { BuilderError } = require('../services/cvBuilder/errors');
const { directoryBoundary } = require('./boundary');

const LIMIT = 5 * 1024 * 1024;
const keyPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.pdf$/;
const ownerPattern = /^(?:[1-9]\d{0,9}-)?[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = buffer => createHash('sha256').update(buffer).digest('hex');
const sameFile = (one, two) => Boolean(one && two && one.ino && one.ino === two.ino && one.dev === two.dev);
const unavailable = () => new BuilderError('STORAGE_UNAVAILABLE');
const collision = () => Object.assign(unavailable(), { collision: true });

function journaledPdf({ directory, journal = directory, io = fs, boundary = directoryBoundary(directory, io) }) {
  const root = path.resolve(directory);
  const journalRoot = path.resolve(journal);
  const journalBoundary = path.relative(root, journalRoot) === '' ? boundary : directoryBoundary(journalRoot, io);
  const boundaryFor = file => path.relative(root, path.dirname(file)) === '' ? boundary : journalBoundary;
  const quarantine = new Set();
  const paths = (key, owner) => {
    if (typeof key !== 'string' || !keyPattern.test(key) || typeof owner !== 'string' || !ownerPattern.test(owner)) {
      throw unavailable();
    }
    const witness = path.join(journalRoot, key + '.owned-' + owner);
    return { destination: path.join(root, key), witness, hold: witness + '.hold' };
  };

  async function checkRoots() {
    await boundary.check();
    await journalBoundary.check();
  }
  async function initialize() {
    try {
      await boundary.initialize();
      await journalBoundary.initialize({ create: true });
      if (journalBoundary !== boundary && process.platform !== 'win32' && ((await io.stat(journalRoot)).mode & 0o077)) {
        throw unavailable();
      }
    } catch { throw unavailable(); }
  }

  async function entry(file) {
    try {
      return await boundaryFor(file).fileStat(path.basename(file));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (error.code === 'UNSAFE_STORAGE_FILE') throw collision();
      throw error;
    }
  }

  async function matches(file, expected) {
    const before = await entry(file);
    if (!before || before.size < 5 || before.size > LIMIT ||
      (expected.sizeBytes !== undefined && expected.sizeBytes !== Number(before.size))) return false;
    const { handle, stat: opened } = await boundaryFor(file).open(path.basename(file));
    try {
      if (!sameFile(before, opened) || opened.size !== before.size) return false;
      const buffer = Buffer.alloc(Number(before.size));
      for (let offset = 0; offset < buffer.length;) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) return false;
        offset += bytesRead;
      }
      return (await handle.stat({ bigint: true })).size === opened.size && buffer.subarray(0, 5).toString('ascii') === '%PDF-' &&
        digest(buffer) === expected.contentHash;
    } finally { await handle.close(); }
  }

  async function syncDirectory(dir) {
    let handle;
    try {
      await (dir === root ? boundary : journalBoundary).check();
      handle = await io.open(dir, constants.O_RDONLY);
      await handle.sync();
      return true;
    } catch (error) {
      if (process.platform === 'win32' && ['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP', 'EBADF'].includes(error.code)) return false;
      throw error;
    } finally { await handle?.close(); }
  }

  async function unlinkOwned(file, stat) {
    if (!sameFile(await entry(file), stat)) return false;
    await checkRoots();
    try { await io.unlink(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return true;
  }

  async function put(key, bytes, { owner, retry = false, beforeLink = () => {} } = {}) {
    const { destination, witness, hold } = paths(key, owner);
    if (!Buffer.isBuffer(bytes) || bytes.length > LIMIT || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw unavailable();
    }
    const expected = { sizeBytes: bytes.length, contentHash: digest(bytes) };
    let handle;
    let created;
    let sealed = false;
    try {
      await checkRoots();
      if (quarantine.has(hold)) throw collision();
      // A directory at this name also fences the key when a marker file could not be opened.
      if (await entry(hold)) throw collision();
      const oldProof = await entry(witness);
      const oldDestination = await entry(destination);
      if (oldProof || oldDestination) {
        if (!retry || !oldProof || (oldDestination && !sameFile(oldProof, oldDestination)) ||
          !await matches(witness, expected)) throw collision();
        // An earlier attempt is responsible for these bytes. Re-flush before acknowledging.
        handle = await io.open(witness, constants.O_RDWR | (constants.O_NOFOLLOW || 0));
        if (!sameFile(oldProof, await handle.stat({ bigint: true })) || !sameFile(oldProof, await entry(witness))) throw collision();
      } else {
        await checkRoots();
        handle = await io.open(witness, 'wx', 0o600);
        created = await handle.stat({ bigint: true });
        if (!sameFile(created, await entry(witness))) throw collision();
        await handle.writeFile(bytes);
      }
      await handle.sync();
      sealed = true;
      await handle.close();
      handle = null;
      if (!await matches(witness, expected)) throw collision();
      const stagedSynced = await syncDirectory(journalRoot);
      const current = await entry(destination);
      if (current) {
        if (!retry || !sameFile(await entry(witness), current)) throw collision();
      } else {
        await checkRoots();
        beforeLink();
        await io.link(witness, destination);
      }
      if (!sameFile(await entry(destination), await entry(witness)) || !await matches(destination, expected)) throw collision();
      const directorySynced = await syncDirectory(root);
      return { ...expected, directorySynced: directorySynced && stagedSynced };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      // An exclusive open is the only evidence that lets this attempt remove an incomplete witness.
      if (created && !sealed) await unlinkOwned(witness, created).catch(() => {});
      if (error.collision || error.code === 'EEXIST') {
        // Persist the collision marker where possible. A blocked proof can never authorize deletion or replay.
        await checkRoots().catch(() => { throw unavailable(); });
        const marker = await io.open(hold, 'wx', 0o600).catch(() => null);
        if (marker) {
          try { await marker.sync(); await syncDirectory(journalRoot); }
          catch { /* Keep any marker already created. */ }
          finally { await marker.close().catch(() => {}); }
        } else {
          try {
            await checkRoots();
            await io.mkdir(hold, { mode: 0o700 });
            await syncDirectory(journalRoot);
          } catch (markerError) {
            // A pre-existing marker already fences the key. Otherwise hold it in this process.
            if (markerError.code !== 'EEXIST') quarantine.add(hold);
          }
        }
        throw collision();
      }
      if (error instanceof BuilderError) throw error;
      throw unavailable();
    }
  }

  async function removeOwned(key, owner, expected) {
    const { destination, witness, hold } = paths(key, owner);
    await checkRoots().catch(() => { throw unavailable(); });
    if (quarantine.has(hold)) return false;
    const marker = await io.lstat(hold).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (marker) return false;
    const proof = await entry(witness);
    const file = await entry(destination);
    if (!proof && !file) {
      // Re-flush absence on a retry after a prior unlink/sync failure.
      await syncDirectory(root);
      if (journalRoot !== root) await syncDirectory(journalRoot);
      return true;
    }
    if (!proof || (file && !sameFile(proof, file)) || (!file && !expected?.contentHash)) return false;
    if (expected?.contentHash && !await matches(witness, expected)) return false;
    if (file && !await unlinkOwned(destination, file)) return false;
    // Preserve the witness if deletion was ambiguous or the destination reappeared.
    if (await entry(destination)) return false;
    await syncDirectory(root);
    if (!await unlinkOwned(witness, proof)) return false;
    await syncDirectory(journalRoot);
    return !await entry(destination) && !await entry(witness);
  }

  return { initialize, put, removeOwned };
}

module.exports = { journaledPdf };
