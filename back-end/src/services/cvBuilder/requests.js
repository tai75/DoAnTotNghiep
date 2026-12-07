'use strict';

const { BuilderError } = require('./errors');
const { UUID4, DEFAULT_NAME, defaults, exact, own, draftName, settings, validateDraft, normalize, SURROGATE, UNSAFE } = require('./document');
const { selection, tokenParts } = require('./profile');

const MAX_REVISION = 2147483647;
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WINDOW_MS = 24 * 60 * 60_000;
const FUTURE_MS = 5 * 60_000;

function createInput(body) {
  exact(body, ['source'], ['name', 'settings', 'selection', 'importToken', 'document']);
  const base = { source: body.source, name: own(body, 'name') ? draftName(body.name) : DEFAULT_NAME,
    settings: own(body, 'settings') ? settings(body.settings) : { ...defaults } };
  switch (body.source) {
    case 'EMPTY':
      exact(body, ['source'], ['name', 'settings']);
      return base;
    case 'PROFILE':
      exact(body, ['source', 'selection', 'importToken'], ['name', 'settings']);
      tokenParts(body.importToken);
      return { ...base, selection: selection(body.selection), importToken: body.importToken };
    case 'COPY':
      exact(body, ['source', 'settings', 'document'], ['name']);
      return { ...base, document: validateDraft(body.document) };
    default:
      throw new BuilderError('INVALID_REQUEST');
  }
}

function revision(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_REVISION) throw new BuilderError('INVALID_REQUEST');
  return value;
}

function patchInput(body) {
  const changeKeys = ['name', 'settings', 'document'];
  exact(body, ['expectedRevision'], changeKeys);
  const present = changeKeys.filter(key => own(body, key));
  if (present.length === 0) throw new BuilderError('INVALID_REQUEST');
  const parsers = { name: draftName, settings, document: validateDraft };
  return { expectedRevision: revision(body.expectedRevision),
    ...Object.fromEntries(present.map(key => [key, parsers[key](body[key])])) };
}

function previewInput(body) {
  exact(body, ['selection']);
  return selection(body.selection);
}

function exportInput(body) {
  exact(body, ['expectedRevision']);
  return revision(body.expectedRevision);
}

function publishInput(body) {
  exact(body, [], ['fileBaseName', 'makeDefault']);
  const name = own(body, 'fileBaseName') ? body.fileBaseName : 'CV';
  const makeDefault = own(body, 'makeDefault') ? body.makeDefault : false;
  if (typeof name !== 'string' || typeof makeDefault !== 'boolean' || SURROGATE.test(name) ||
    UNSAFE.test(name) || /[:/\\\\\t\r\n\u0080-\u009f]/u.test(name)) throw new BuilderError('INVALID_REQUEST');
  const base = normalize(name);
  if (!base || base === '.' || base === '..' || [...base].length > 251) throw new BuilderError('INVALID_REQUEST');
  return { fileName: base + '.pdf', makeDefault };
}

function draftId(value) {
  if (typeof value !== 'string' || !UUID4.test(value)) throw new BuilderError('INVALID_REQUEST');
  return value;
}

function deleteInput(header) {
  if (header === undefined) throw new BuilderError('PRECONDITION_REQUIRED');
  const match = /^"rev-([1-9]\d*)"$/u.exec(header);
  if (!match) throw new BuilderError('INVALID_REQUEST');
  return { expectedRevision: revision(Number(match[1])) };
}

function operationId(value) {
  if (typeof value !== 'string' || !UUID7.test(value)) throw new BuilderError('OPERATION_KEY_INVALID');
  return value;
}

function operationWindow(key, now) {
  const timestamp = Number.parseInt(key.slice(0, 8) + key.slice(9, 13), 16);
  if (timestamp > now.getTime() + FUTURE_MS) throw new BuilderError('OPERATION_KEY_INVALID');
  const expiresAt = new Date(timestamp + WINDOW_MS);
  if (expiresAt <= now) throw new BuilderError('OPERATION_EXPIRED');
  return expiresAt;
}

module.exports = { MAX_REVISION, createInput, patchInput, previewInput, exportInput, publishInput, draftId, deleteInput, operationId, operationWindow };
