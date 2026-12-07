'use strict';

const { createHash } = require('node:crypto');
const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config/env');
const { authenticate, authorize } = require('../middleware/auth');
const { jsonBody, noBody } = require('../middleware/cvBuilderJson');
const { BuilderError, errorResponse } = require('../services/cvBuilder/errors');
const { defaults, compactCanonical, exact } = require('../services/cvBuilder/document');
const { createInput, previewInput, patchInput, exportInput, publishInput, draftId, deleteInput, operationId } = require('../services/cvBuilder/requests');
const drafts = require('../services/cvBuilder/drafts');
const { startCvExports, exportsAllowed, startCvPublisher } = require('../services/cvBuilder/exportService');

const BASE = '/api/candidates/me/cv-builder';
const catalog = {
  schemaVersion: 1,
  defaults,
  // Template contract v1 and PDF01's reviewed font source versions.
  templates: [{ id: 'standard', label: 'Tiêu chuẩn', version: 'standard-v1' },
    { id: 'modern', label: 'Hiện đại', version: 'modern-v1' }],
  fonts: [{ id: 'lexend', label: 'Lexend', version: '1.007' },
    { id: 'noto-serif', label: 'Noto Serif', version: '2.015' }],
  palettes: [{ id: 'navy', label: 'Xanh lam', color: '#1e4f83' }, { id: 'teal', label: 'Xanh ngọc', color: '#1b655b' },
    { id: 'graphite', label: 'Than chì', color: '#394457' }],
  pageSpec: { version: 'a4-v1', widthMm: 210, heightMm: 297, marginMm: 16 }
};
const catalogEtag = '"cv-catalog-v1-' + createHash('sha256').update(compactCanonical(catalog)).digest('hex') + '"';
const router = Router();

function responsePolicy(req, res, next) {
  req.cvBuilderRequest = true;
  res.set('Cache-Control', 'private, no-store');
  res.vary('Authorization');
  return next();
}

router.use((req, res, next) => {
  if (!config.cvBuilder.enabled || !config.cvBuilder.previewSecret) return next(new BuilderError('RESOURCE_NOT_FOUND'));
  return next();
});
router.use(rateLimit({
  windowMs: 15 * 60 * 1000, limit: config.apiRateLimitMax, standardHeaders: true, legacyHeaders: false,
  handler: (req, res, next) => next(new BuilderError('RATE_LIMITED'))
}));
router.use(authenticate, authorize('CANDIDATE'), async (req, res, next) => {
  const pdfRead = ['GET', 'HEAD'].includes(req.method) && /^\/exports\/[^/]+\/pdf\/?$/i.test(req.path);
  const recoveryRead = ['GET', 'HEAD'].includes(req.method) && /^\/drafts\/[^/]+\/publish-recovery\/?$/i.test(req.path);
  if (Object.keys(req.query).length && !pdfRead && !recoveryRead) throw new BuilderError('INVALID_REQUEST');
  req.cvOwnerId = await drafts.resolveOwner(req.user.id);
  return next();
});

const send = (res, data, status = 200) => res.status(status).json({ success: true, data });
function mutationKey(req, res) {
  const key = operationId(req.get('Idempotency-Key'));
  res.set('Idempotency-Key', key);
  return key;
}

router.get('/catalog', noBody, (req, res) => {
  res.set({ 'Cache-Control': 'private, max-age=300', ETag: catalogEtag });
  return send(res, catalog);
});
router.post('/profile-preview', jsonBody, async (req, res) =>
  send(res, await drafts.previewProfile(req, previewInput(req.body), config.cvBuilder.previewSecret)));
router.post('/drafts', jsonBody, async (req, res) => {
  const key = mutationKey(req, res);
  const result = await drafts.createDraft(req, key, createInput(req.body), config.cvBuilder.previewSecret);
  res.set('Location', BASE + '/drafts/' + result.draftId);
  return send(res, result, 201);
});
router.get('/drafts', noBody, async (req, res) => send(res, await drafts.listDrafts(req.cvOwnerId)));
router.get('/drafts/:id', noBody, async (req, res) => {
  const draft = await drafts.readDraft(req.cvOwnerId, draftId(req.params.id));
  res.set('ETag', '"rev-' + draft.revision + '"');
  return send(res, draft);
});
router.patch('/drafts/:id', jsonBody, async (req, res) => {
  const key = mutationKey(req, res);
  return send(res, await drafts.updateDraft(req, key, draftId(req.params.id), patchInput(req.body)));
});
router.delete('/drafts/:id', noBody, async (req, res) => {
  const input = deleteInput(req.get('If-Match'));
  const key = mutationKey(req, res);
  await drafts.deleteDraft(req, key, draftId(req.params.id), input);
  return res.status(204).end();
});

function exportGate(req, res, next) {
  if (!exportsAllowed()) throw new BuilderError('RESOURCE_NOT_FOUND');
  next();
}
async function exportRuntime() {
  if (process.env.NODE_ENV === 'test' && globalThis.__JOB_CONNECT_TEST_CV_EXPORTS__) {
    return globalThis.__JOB_CONNECT_TEST_CV_EXPORTS__;
  }
  try {
    return await startCvExports();
  } catch {
    throw new BuilderError('RENDERER_UNAVAILABLE', undefined, undefined, 1);
  }
}
router.post('/drafts/:id/exports', exportGate, jsonBody, async (req, res) => {
  const revision = exportInput(req.body);
  const id = draftId(req.params.id);
  const key = mutationKey(req, res);
  const service = await exportRuntime();
  const status = await service.enqueue(req, key, id, revision);
  res.set('Location', BASE + '/exports/' + status.artifactId);
  const active = status.status === 'QUEUED' || status.status === 'RENDERING';
  if (active) res.set('Retry-After', '1');
  return send(res, status, active ? 202 : 200);
});
router.get('/exports/:id', exportGate, noBody, async (req, res) => {
  const id = draftId(req.params.id);
  return send(res, await (await exportRuntime()).status(req, id));
});
router.delete('/exports/:id', exportGate, noBody, async (req, res) => {
  const id = draftId(req.params.id);
  await (await exportRuntime()).cancel(req, id);
  return res.status(204).end();
});
router.get('/exports/:id/pdf', exportGate, noBody, async (req, res) => {
  const mode = req.query.mode ?? 'inline';
  if (Object.keys(req.query).some(key => key !== 'mode') || !['inline', 'attachment'].includes(mode)) {
    throw new BuilderError('INVALID_REQUEST');
  }
  const id = draftId(req.params.id);
  const bytes = await (await exportRuntime()).pdf(req, id);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': mode + '; filename="CV.pdf"',
    'Content-Length': String(bytes.length), 'X-Content-Type-Options': 'nosniff' });
  return res.status(200).end(bytes);
});

async function publishGate(req, res, next) {
  let service;
  if (process.env.NODE_ENV === 'test') {
    service = globalThis.__JOB_CONNECT_TEST_CV_PUBLISH__;
  } else {
    try {
      service = await startCvPublisher();
    } catch {
      throw new BuilderError('STORAGE_UNAVAILABLE', undefined, undefined, 1);
    }
  }
  if (!service) throw new BuilderError('RESOURCE_NOT_FOUND');
  req.cvPublish = service;
  next();
}
router.get('/drafts/:id/publish-recovery', publishGate, noBody, async (req, res) => {
  const { operationId: key, before, artifactId } = req.query;
  exact(req.query, [], ['operationId', 'before', 'artifactId']);
  if ((key !== undefined && before !== undefined) || (artifactId !== undefined && key === undefined)) {
    throw new BuilderError('INVALID_REQUEST');
  }
  return send(res, await req.cvPublish.recovery(req, draftId(req.params.id), {
    key: key === undefined ? undefined : operationId(key), before: before === undefined ? undefined : operationId(before),
    exportId: artifactId === undefined ? undefined : draftId(artifactId)
  }));
});
router.post('/drafts/:id/publish-recovery/fence', publishGate, jsonBody, async (req, res) => {
  exact(req.body, ['artifactId']);
  const key = mutationKey(req, res);
  return send(res, await req.cvPublish.fence(req, draftId(req.params.id), draftId(req.body.artifactId), key));
});
router.post('/exports/:id/publish', publishGate, jsonBody, async (req, res) => {
  const key = mutationKey(req, res);
  const result = await req.cvPublish.publish(req, key, draftId(req.params.id), publishInput(req.body));
  if (result.status === 'PENDING') res.set('Retry-After', '1');
  return send(res, result, result.status === 'PENDING' ? 202 : 201);
});

router.use((req, res, next) => next(new BuilderError('RESOURCE_NOT_FOUND')));
module.exports = { BASE, router, responsePolicy, errorResponse };
