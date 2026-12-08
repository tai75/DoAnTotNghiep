const { Router, raw } = require('express');
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const config = require('../config/env');
const { authenticate, authorize } = require('../middleware/auth');
const { parseJson } = require('../middleware/cvBuilderJson');
const asyncHandler = require('../utils/asyncHandler');
const { AiChatError, UNKNOWN } = require('../services/aiChatRuntime.service');
const { inputSchema, querySchema, recoveryQuery, empty } = require('../services/aiChatPayload.service');
const { createAiChatTurns } = require('../services/aiChatTurns.service');
const { audience, cookie, cookieOptions, noticeVersion, issueConfirmation, confirmationFrom } = require('../services/aiDevAudience.service');

const BASES = ['/api/ai/chat', '/api/recommendations/chat'];
const router = Router();
const turns = createAiChatTurns();
const parseBody = raw({ type: () => true, inflate: false, limit: 8192 });
const ownerOnly = [authenticate, authorize('CANDIDATE')];
const invalid = status => new AiChatError('AI_CHAT_INVALID_REQUEST', { status });

function responsePolicy(req, res, next) {
  req.aiChatStartedAt = Date.now();
  res.set('Cache-Control', 'private, no-store');
  res.vary('Authorization');
  if (audience) res.vary('Cookie');
  next();
}

function errorResponse(cause, req, res, next) {
  if (res.headersSent) return next(cause);
  let error = cause;
  if (!(error instanceof AiChatError)) {
    const code = cause.statusCode === 401 ? 'AI_CHAT_AUTH_REQUIRED' :
      cause.statusCode === 403 ? 'AI_CHAT_ROLE_FORBIDDEN' : UNKNOWN;
    error = new AiChatError(code);
  }
  if (error.retryAt) res.set('Retry-After', String(Math.max(1, Math.ceil((+error.retryAt - Date.now()) / 1000))));
  res.status(error.statusCode).json({ success: false, message: error.message, details: {
    code: error.code, ...(error.retryAt && { retryAt: error.retryAt })
  } });
}

function ownerLimit(windowMs, limit) {
  return rateLimit({
    windowMs, limit, legacyHeaders: false, keyGenerator: req => String(req.user.id),
    handler: (req, res, next) => next(new AiChatError('AI_CHAT_RATE_LIMITED', { retryAt: req.rateLimit.resetTime }))
  });
}

function readInput(schema, input) {
  const validated = schema.safeParse(input);
  if (!validated.success) throw invalid();
  return validated.data;
}

function readJson(schema) {
  return (req, res, next) => {
    if ((req.get('Content-Encoding') || 'identity').toLowerCase() !== 'identity' ||
      !/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(req.get('Content-Type') || '')) {
      return next(invalid(415));
    }
    return parseBody(req, res, error => {
      if (error) return next(invalid(error.status === 413 ? 413 : 400));
      try {
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw invalid();
        readInput(empty, req.query);
        req.aiChatInput = readInput(schema, parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(req.body)));
        return next();
      } catch {
        return next(invalid());
      }
    });
  };
}

const jsonBody = readJson(inputSchema);
const confirmationBody = readJson(z.object({ adult: z.literal(true), acknowledgedFreeTier: z.literal(true),
  noticeVersion: z.literal(noticeVersion) }).strict());
const actor = req => {
  const owner = { id: req.user.id, tokenVersion: req.user.tokenVersion, sessionId: req.authSession.id };
  return { ...owner, ageUntil: confirmationFrom(req.get('Cookie'), owner) };
};
const searchLimit = ownerLimit(600000, 12);
const readLimit = ownerLimit(60000, 10);

function requireNoBody(req, res, next) {
  if (req.get('Transfer-Encoding') || Number(req.get('Content-Length')) > 0 || req.get('Content-Encoding')) return next(invalid());
  return next();
}

function allowedLocalOrigin(req) {
  return req.get('Origin') === 'http://localhost:5173';
}

router.post('/adult-confirmation', ...ownerOnly, readLimit, confirmationBody, (req, res, next) => {
  if (!audience) return next(new AiChatError('AI_CHAT_DISABLED'));
  if (!allowedLocalOrigin(req)) return next(new AiChatError('AI_CHAT_ROLE_FORBIDDEN'));
  const confirmation = issueConfirmation(actor(req), req.authSession.expiresAt);
  if (!confirmation) return next(new AiChatError('AI_CHAT_DISABLED'));
  res.cookie(cookie, confirmation.value, { ...cookieOptions, maxAge: confirmation.maxAge });
  return res.json({ success: true, data: { confirmed: true } });
});

router.get('/capability', ...ownerOnly, readLimit, requireNoBody, asyncHandler(async (req, res) => {
  const { turnId } = readInput(querySchema, req.query);
  res.json({ success: true, data: await turns.read(actor(req), turnId) });
}));

router.get('/recovery', ...ownerOnly, readLimit, requireNoBody, asyncHandler(async (req, res) => {
  const { operationId } = readInput(recoveryQuery, req.query);
  res.json({ success: true, data: await turns.recover(actor(req), operationId) });
}));

router.post('/', ...ownerOnly, ownerLimit(60000, 30), jsonBody, (req, res, next) => {
  if (req.aiChatInput.action !== 'fence' && config.aiChatEnabled !== true) return next(new AiChatError('AI_CHAT_DISABLED'));
  if (audience && req.aiChatInput.action !== 'fence' && !allowedLocalOrigin(req)) {
    return next(new AiChatError('AI_CHAT_ROLE_FORBIDDEN'));
  }
  if (['search', 'prepare'].includes(req.aiChatInput.action)) return searchLimit(req, res, next);
  return next();
}, asyncHandler(async (req, res) => {
  const input = req.aiChatInput;
  const data = await turns[input.action](actor(req), input, req.aiChatStartedAt);
  res.status(input.action === 'reserve' ? 201 : 200).json({ success: true, data });
}));

router.use((req, res, next) => next(new AiChatError('AI_CHAT_NOT_FOUND')));
module.exports = { BASES, responsePolicy, router, errorResponse };
