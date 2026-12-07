const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const options = { bigint: true };
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
const unsafe = () => Object.assign(new Error('Storage boundary unavailable'), { code: 'UNSAFE_STORAGE' });
const invalidFile = () => Object.assign(new Error('Storage file identity changed'), { code: 'UNSAFE_STORAGE_FILE' });
const samePath = (left, right) => path.relative(left, right) === '';

function contains(root, child) {
  const relative = path.relative(root, child);
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
}

function sameIdentity(left, right) {
  return Boolean(left?.ino && right?.ino && left.ino === right.ino && left.dev === right.dev);
}

function directoryBoundary(directory, io = fs) {
  const root = path.resolve(directory);
  const volume = path.parse(root).root;
  const segments = root.slice(volume.length).split(path.sep).filter(Boolean);
  let pinned;
  let pending;

  async function inspect({ create = false, mode = 0o700 } = {}) {
    let current = volume;
    let stat = await io.lstat(current, options);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino) throw unsafe();
    for (const segment of segments) {
      const parent = current;
      current = path.join(parent, segment);
      try {
        stat = await io.lstat(current, options);
      } catch (error) {
        if (!create || error.code !== 'ENOENT') throw error;
        if (!samePath(parent, await io.realpath(parent)) ||
          !sameIdentity(stat, await io.lstat(parent, options))) throw unsafe();
        await io.mkdir(current, { mode }).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
        stat = await io.lstat(current, options);
      }
      if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino) throw unsafe();
    }
    if (!samePath(root, await io.realpath(root))) throw unsafe();
    return stat;
  }

  async function check() {
    if (!pinned || !sameIdentity(pinned, await inspect())) throw unsafe();
  }

  async function initialize(settings) {
    if (pinned) return check();
    pending ??= inspect(settings).then(stat => { pinned = stat; }).finally(() => { pending = null; });
    await pending;
  }

  function filePath(name) {
    if (typeof name !== 'string' || !name || name.includes(':') ||
      name !== path.win32.basename(name)) throw unsafe();
    const file = path.join(root, name);
    if (!contains(root, file)) throw unsafe();
    return file;
  }

  async function fileStat(name) {
    const file = filePath(name);
    await check();
    const stat = await io.lstat(file, options);
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.ino ||
      !samePath(file, await io.realpath(file))) throw invalidFile();
    return stat;
  }

  async function verifyFile(name, expected) {
    if (!sameIdentity(expected, await fileStat(name))) throw invalidFile();
  }

  async function open(name) {
    const before = await fileStat(name);
    const handle = await io.open(filePath(name), readFlags);
    try {
      const stat = await handle.stat(options);
      if (!stat.isFile() || !sameIdentity(before, stat) || stat.size !== before.size) throw invalidFile();
      await verifyFile(name, stat);
      return { handle, stat };
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  return { initialize, check, filePath, fileStat, verifyFile, open };
}

module.exports = { contains, directoryBoundary };
