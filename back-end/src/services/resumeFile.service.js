const fs = require('fs');

const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const MAX_RESUME_NAME_LENGTH = 255;
const resumeExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx']
]);
const unsafeResumeName = /[/\\\p{Cc}\p{Bidi_Control}]/u;

function resumeExtensionForMimeType(mimeType) {
  return resumeExtensions.get(mimeType);
}

function normalizeResumeFileName(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || unsafeResumeName.test(value)) return null;
  const name = value.trim().normalize('NFC');
  return name && name !== '.' && name !== '..' && name.length <= MAX_RESUME_NAME_LENGTH ? name : null;
}

function hasValidSignature(fileOrBuffer, extension) {
  const buffer = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : fs.readFileSync(fileOrBuffer);
  if (extension === '.pdf') {
    if (buffer.length < 8 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return false;
    return buffer.subarray(Math.max(0, buffer.length - 2048)).includes(Buffer.from('%%EOF'));
  }
  if (extension !== '.docx' || buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) return false;

  const centralHeader = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  let offset = 0;
  let entryCount = 0;
  let totalUncompressedSize = 0;
  const names = new Set();
  while ((offset = buffer.indexOf(centralHeader, offset)) !== -1) {
    if (offset + 46 > buffer.length) return false;
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (uncompressedSize === 0xffffffff || end > buffer.length) return false;
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
    if (!name || name.startsWith('/') || name.split('/').includes('..')) return false;
    names.add(name);
    entryCount += 1;
    totalUncompressedSize += uncompressedSize;
    if (entryCount > 2000 || totalUncompressedSize > 25 * 1024 * 1024) return false;
    offset = end;
  }
  return entryCount > 0 && names.has('[Content_Types].xml') && names.has('word/document.xml');
}

async function readFileWithinLimit({ handle, stat }, maxBytes = MAX_PREVIEW_BYTES) {
  const size = Number(stat.size);
  if (size > maxBytes) return { tooLarge: true, size };
  const buffer = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
    if (!bytesRead) return null;
    offset += bytesRead;
  }
  const final = await handle.stat({ bigint: true });
  if (final.size > maxBytes) return { tooLarge: true, size: Number(final.size) };
  if (final.size !== stat.size) return null;
  return { buffer, size };
}

module.exports = {
  MAX_PREVIEW_BYTES, MAX_RESUME_NAME_LENGTH, resumeExtensionForMimeType, normalizeResumeFileName,
  hasValidSignature, readFileWithinLimit
};
