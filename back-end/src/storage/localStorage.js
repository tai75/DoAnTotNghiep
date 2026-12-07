const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const config = require('../config/env');
const { contains, directoryBoundary } = require('./boundary');

const namespaces = Object.freeze({ resumes: 'resumes', logos: 'logos' });
const managedKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(pdf|docx|png|jpe?g)$/i;
const legacyKeyPattern = /^[0-9a-f]{32}\.(pdf|docx|png|jpe?g)$/i;
const logoPrefix = '/assets/logos/';
const missingCodes = new Set(['UNSAFE_STORAGE', 'UNSAFE_STORAGE_FILE', 'ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM']);
const root = directoryBoundary(config.storageRoot);
const managed = Object.fromEntries(Object.entries(config.storageDirectories)
  .map(([name, directory]) => [name, directoryBoundary(directory)]));
const legacy = {
  resumes: directoryBoundary(config.legacyUploadsDirectory),
  logos: directoryBoundary(config.legacyLogosDirectory)
};
let initialized;

function assertNamespace(namespace) {
  if (!Object.hasOwn(namespaces, namespace)) throw new Error('Unknown storage namespace');
}

function assertManagedKey(key) {
  if (typeof key !== 'string' || !managedKeyPattern.test(key) || path.basename(key) !== key) {
    throw Object.assign(new Error('Invalid storage key'), { code: 'INVALID_STORAGE_KEY' });
  }
  return key;
}

function createKey(extension) {
  const normalized = String(extension).toLowerCase().replace(/^\./, '');
  if (!['pdf', 'docx', 'png', 'jpg', 'jpeg'].includes(normalized)) throw new Error('Unsupported storage extension');
  return crypto.randomUUID() + '.' + normalized;
}

function safeError(error) {
  return Object.assign(new Error('Storage operation failed'), { code: error.code });
}

async function unlinkVerified(directory, key, stat) {
  await directory.verifyFile(key, stat);
  await fs.unlink(directory.filePath(key));
}

async function publish(destination, key, buffer) {
  const staging = managed.temporary;
  const temporary = crypto.randomUUID() + '.upload';
  let handle;
  let stat;
  try {
    await destination.check();
    await staging.check();
    handle = await fs.open(staging.filePath(temporary), 'wx', 0o600);
    stat = await handle.stat({ bigint: true });
    await staging.verifyFile(temporary, stat);
    await handle.writeFile(buffer);
    await handle.close();
    handle = null;
    await staging.verifyFile(temporary, stat);
    await destination.check();
    // The hard link publishes atomically and cannot replace an existing file.
    await fs.link(staging.filePath(temporary), destination.filePath(key));
    await destination.verifyFile(key, stat);
    return stat;
  } catch (error) {
    throw safeError(error);
  } finally {
    await handle?.close().catch(() => {});
    if (stat) await unlinkVerified(staging, temporary, stat).catch(() => {});
  }
}

function initialize() {
  initialized ??= (async () => {
    const repository = await fs.realpath(config.repositoryRoot);
    if ([config.repositoryRoot, repository].some(directory =>
      path.relative(directory, config.storageRoot) === '' || contains(directory, config.storageRoot))) {
      throw Object.assign(new Error('Invalid storage root'), { code: 'UNSAFE_STORAGE' });
    }
    await root.initialize({ create: true });
    for (const directory of Object.values(managed)) {
      await root.check();
      await directory.initialize({ create: true });
    }
    // A missing or unsafe compatibility directory stays unavailable for this process.
    await Promise.all(Object.values(legacy).map(directory => directory.initialize().catch(() => {})));
    const probe = '.probe-' + crypto.randomUUID();
    const stat = await publish(managed.temporary, probe, 'storage-probe');
    await unlinkVerified(managed.temporary, probe, stat);
  })().catch(error => { throw safeError(error); });
  return initialized;
}

async function put(namespace, key, buffer) {
  assertNamespace(namespace);
  assertManagedKey(key);
  await initialize();
  await root.check();
  await publish(managed[namespace], key, buffer);
  return key;
}

async function open(namespace, reference) {
  assertNamespace(namespace);
  if (typeof reference !== 'string') return null;
  const key = namespace === namespaces.logos && reference.startsWith(logoPrefix)
    ? reference.slice(logoPrefix.length) : reference;
  const isManaged = managedKeyPattern.test(key);
  if ((!isManaged && !legacyKeyPattern.test(key)) || key !== path.basename(key)) return null;
  const directory = isManaged ? managed[namespace] : legacy[namespace];
  try {
    await initialize();
    if (isManaged) await root.check();
    return { ...await directory.open(key), key, managed: isManaged };
  } catch (error) {
    if (missingCodes.has(error.code)) return null;
    throw safeError(error);
  }
}

async function locate(namespace, reference) {
  const file = await open(namespace, reference);
  if (!file) return null;
  await file.handle.close();
  const directory = file.managed ? managed[namespace] : legacy[namespace];
  return { path: directory.filePath(file.key), key: file.key, managed: file.managed };
}

async function read(namespace, reference) {
  const file = await open(namespace, reference);
  if (!file) return null;
  try { return await file.handle.readFile(); }
  catch (error) { throw safeError(error); }
  finally { await file.handle.close(); }
}

async function removeManaged(namespace, reference) {
  const file = await open(namespace, reference);
  if (!file) return { removed: false, reason: 'missing' };
  await file.handle.close();
  if (!file.managed) return { removed: false, reason: 'legacy' };
  try {
    await root.check();
    await unlinkVerified(managed[namespace], file.key, file.stat);
    return { removed: true };
  } catch (error) {
    if (missingCodes.has(error.code)) return { removed: false, reason: 'missing' };
    throw safeError(error);
  }
}

async function send(file, res) {
  try {
    const size = Number(file.stat.size);
    const modified = Number(file.stat.mtimeMs);
    const tag = 'W/"' + size.toString(16) + '-' + modified.toString(16) + '"';
    res.set({ 'Last-Modified': new Date(modified).toUTCString(), ETag: tag, 'Accept-Ranges': 'bytes' });
    if (res.req.fresh) return res.status(304).end();
    const validator = res.req.get('If-Range');
    const ranges = !validator || validator === tag || Date.parse(validator) >= Math.floor(modified / 1000) * 1000
      ? res.req.range(size, { combine: true }) : undefined;
    if (ranges === -1) return res.status(416).set('Content-Range', 'bytes */' + size).end();
    const range = ranges?.type === 'bytes' && ranges.length === 1 ? ranges[0] : undefined;
    if (range) res.status(206).set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
    res.set('Content-Length', String(range ? range.end - range.start + 1 : size));
    if (res.req.method === 'HEAD' || size === 0) return res.end();
    await pipeline(file.handle.createReadStream({ autoClose: false, start: 0, end: size - 1, ...range }), res);
  } catch (error) {
    if (!res.headersSent && !res.destroyed) throw safeError(error);
  } finally {
    await file.handle.close();
  }
}

module.exports = {
  namespaces, managedKeyPattern, assertManagedKey, createKey, initialize, put, open, locate, read, send, removeManaged
};
