const path = require('path');
const router = require('express').Router();
const storage = require('../storage/localStorage');
const { contentDisposition } = require('../storage/httpHeaders');
const { validLogo } = require('../storage/fileValidation');

const logoMimeTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

async function matchesLogo({ handle, stat }, mimeType) {
  const size = Number(stat.size);
  const sample = Buffer.alloc(Math.min(size, 45));
  if (size <= sample.length) {
    const { bytesRead } = await handle.read(sample, 0, sample.length, 0);
    return bytesRead === sample.length && validLogo(sample, mimeType);
  }
  const tail = 12;
  const head = sample.length - tail;
  const first = await handle.read(sample, 0, head, 0);
  const last = await handle.read(sample, head, tail, size - tail);
  return first.bytesRead === head && last.bytesRead === tail && validLogo(sample, mimeType);
}

router.get('/logos/:key', async (req, res, next) => {
  let file;
  try {
    const key = req.params.key;
    const mimeType = logoMimeTypes[path.extname(key).toLowerCase()];
    file = mimeType && key === path.win32.basename(key) && await storage.open(storage.namespaces.logos, key);
    if (!file || !await matchesLogo(file, mimeType)) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy logo' });
    }
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', contentDisposition('inline', file.key));
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const response = storage.send(file, res);
    file = null;
    return await response;
  } catch (error) {
    return next(error);
  } finally {
    if (file) await file.handle.close();
  }
});

module.exports = router;
