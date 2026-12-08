const { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } = require('node:crypto');
const { readFileSync, lstatSync } = require('node:fs');
const { resolve } = require('node:path');
const config = require('../config/env');

const scope = 'dev-local-eligible-candidates';
const cookie = 'jc_dev_ai_adult';
const noticeVersion = 'dev-local-ai-adult-v1';
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/api' };

function localAudience() {
  if (process.env.AI_CHAT_DEV_AUDIENCE !== scope || !config.aiChatEnabled ||
      config.nodeEnv !== 'development' || config.bindHost !== '127.0.0.1' || config.trustProxy ||
      config.aiChatRuntimeMode !== 'DEV_STANDARD' || config.aiChatDevUserIds.length ||
      config.aiOutboundProcessCount !== 1 || process.env.WEB_CONCURRENCY !== '1') return null;
  const serviceRoot = resolve(__dirname, '../../..');
  try {
    const markerPath = resolve(serviceRoot, 'authority-cutover.approved.json');
    if (!lstatSync(markerPath).isFile()) return null;
    const bytes = readFileSync(markerPath);
    const pin = createHash('sha256').update(bytes).digest('hex');
    if (pin !== process.env.AI_CHAT_DEV_MARKER_SHA256) return null;
    const marker = JSON.parse(bytes);
    const policy = JSON.parse(readFileSync(resolve(serviceRoot, 'backend/src/config/startup-activation-policy.json'), 'utf8'));
    const expiresAt = Date.parse(marker.windowEndsUtc);
    const seal = createHash('sha256').update(readFileSync(resolve(serviceRoot, 'sealed-manifest.json'))).digest('hex');
    if (marker.manifestSha256 !== seal || marker.databasePort !== 33316 || marker.release !== 'AI-RUNTIME-ENABLE01' ||
        marker.authorization !== 'DEV_CUTOVER_APPROVED' || marker.aiChatMode !== 'DEV_STANDARD' ||
        marker.scope !== scope || marker.aiChatAuthorized !== true || marker.freeTierConfirmed !== true ||
        marker.supervisedAdultsOnly !== true || Object.hasOwn(marker, 'syntheticCandidateIds') ||
        policy.mode !== 'required' || typeof marker.windowEndsUtc !== 'string' ||
        !marker.windowEndsUtc.endsWith('Z') || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
    return Object.freeze({ generation: pin + '.' + randomUUID(), expiresAt });
  } catch {
    return null;
  }
}

const audience = localAudience();
const key = audience ? Buffer.from(hkdfSync('sha256', config.jwtSecret, 'job-connect/key-derivation/v1',
  'ai-chat/dev-adult-confirmation/v1', 32)) : null;

function signature(payload) {
  return createHmac('sha256', key).update(payload).digest();
}

function issueConfirmation(actor, sessionExpiresAt, now = Date.now()) {
  if (!audience || !actor.sessionId || !Number.isSafeInteger(actor.id)) return null;
  const expiresAt = Math.min(audience.expiresAt, +new Date(sessionExpiresAt));
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
  const payload = Buffer.from(JSON.stringify([actor.id, actor.sessionId, actor.tokenVersion,
    noticeVersion, audience.generation, expiresAt])).toString('base64url');
  return { value: payload + '.' + signature(payload).toString('base64url'), maxAge: expiresAt - now };
}

function confirmationFrom(cookieHeader, actor, now = Date.now()) {
  if (!audience || typeof cookieHeader !== 'string') return null;
  const values = cookieHeader.split(';').map(item => item.trim()).filter(item => item.startsWith(cookie + '='));
  if (values.length !== 1) return null;
  const credential = values[0].slice(cookie.length + 1);
  if (!/^[A-Za-z0-9_-]{20,700}\.[A-Za-z0-9_-]{43}$/.test(credential)) return null;
  const [payload, digest] = credential.split('.');
  if (!timingSafeEqual(Buffer.from(digest, 'base64url'), signature(payload))) return null;
  try {
    const [id, sessionId, tokenVersion, version, generation, expiresAt] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (id === actor.id && sessionId === actor.sessionId && tokenVersion === actor.tokenVersion &&
        version === noticeVersion && generation === audience.generation &&
        Number.isSafeInteger(expiresAt) && expiresAt <= audience.expiresAt && expiresAt > now) return expiresAt;
  } catch {
    return null;
  }
  return null;
}

module.exports = { audience, cookie, cookieOptions, noticeVersion, issueConfirmation, confirmationFrom };
