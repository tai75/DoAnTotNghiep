const path = require('path');
const { MAX_RESUME_NAME_LENGTH, resumeExtensionForMimeType } = require('../services/resumeFile.service');

function safeDownloadName(value, fallback = 'download', fileExtension) {
  const cleaned = path.win32.basename(String(value ?? '').toWellFormed())
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim().normalize('NFC');
  const name = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
  const suffix = /\.(?:pdf|docx|png|jpe?g)$/i.exec(name)?.[0] || '';
  const extension = fileExtension && suffix.toLowerCase() !== fileExtension ? fileExtension : suffix;
  const stem = suffix ? name.slice(0, -suffix.length) || fallback : name;
  const bounded = stem.slice(0, MAX_RESUME_NAME_LENGTH - extension.length).replace(/[\uD800-\uDBFF]$/, '');
  return bounded + extension;
}

function contentDisposition(type, fileName, fileExtension) {
  const safe = safeDownloadName(fileName, 'download', fileExtension);
  const ascii = safe.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (character) =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function setPrivateFileHeaders(res, mimeType, fileName) {
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition', contentDisposition('attachment', fileName, resumeExtensionForMimeType(mimeType)));
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
}

function setPrivateInlinePdfHeaders(res, fileName, contentLength) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('inline', fileName, '.pdf'));
  res.setHeader('Content-Length', String(contentLength));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'self'");
  res.setHeader('Accept-Ranges', 'none');
}

module.exports = { safeDownloadName, contentDisposition, setPrivateFileHeaders, setPrivateInlinePdfHeaders };
