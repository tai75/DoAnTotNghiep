const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { z } = require('zod');
const config = require('../config/env');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const { pkceChallenge, readPkceKey, encryptVerifier, decryptVerifier, googleUnavailable } = require('./pkceCrypto');

const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const ONBOARDING_TTL_MS = 15 * 60 * 1000;
const RETURN_TO_BASE = 'https://job-connect.local';
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f-\u009f]/;
const COOKIE_PATH = '/api/auth/google';

function sanitizeReturnTo(value) {
  if (typeof value !== 'string' || value.length > 2048 || value.trim() !== value ||
      !value.startsWith('/') || UNSAFE_URL_CHARS.test(value)) return null;

  try {
    const rawPath = value.split(/[?#]/, 1)[0];
    let path = rawPath;
    while (true) {
      if (path.startsWith('//') || UNSAFE_URL_CHARS.test(path) ||
          /[?#]/.test(path) || /%(?:2f|5c)/i.test(path)) return null;
      const normalized = new URL(path, RETURN_TO_BASE);
      if (normalized.origin !== RETURN_TO_BASE || normalized.pathname.startsWith('//')) return null;
      if (!path.includes('%')) break;
      path = decodeURIComponent(path);
    }
    // Validate encoded controls and malformed escapes in the query or fragment as well.
    if (UNSAFE_URL_CHARS.test(decodeURIComponent(value))) return null;
    const url = new URL(value, RETURN_TO_BASE);
    const destination = url.pathname + url.search + url.hash;
    return destination.length <= 2048 ? destination : null;
  } catch {
    return null;
  }
}

function cookie(name, maxAge, nodeEnv) {
  return {
    name,
    options: { httpOnly: true, secure: nodeEnv === 'production', sameSite: 'lax', path: COOKIE_PATH, maxAge }
  };
}

function googleSessionCookies(nodeEnv = config.nodeEnv) {
  return {
    attempt: cookie('job_connect_google_attempt', ATTEMPT_TTL_MS, nodeEnv),
    onboarding: cookie('job_connect_google_onboarding', ONBOARDING_TTL_MS, nodeEnv)
  };
}

function randomSecret() {
  return randomBytes(32).toString('base64url');
}

function hashSecret(secret) {
  return createHash('sha256').update(secret, 'ascii').digest();
}

function opaqueHash(value) {
  if (typeof value !== 'string' || value.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  return Buffer.from(value, 'base64url').toString('base64url') === value ? hashSecret(value) : null;
}

function matchesHash(actual, stored) {
  return actual !== null && stored instanceof Uint8Array && stored.length === 32 && timingSafeEqual(actual, stored);
}

// Protocol inputs are accessible to Backend callers but omitted from JSON and ordinary log inspection.
function internalResult(fields, privateFields) {
  for (const [name, value] of Object.entries(privateFields)) {
    Object.defineProperty(fields, name, { value });
  }
  return Object.freeze(fields);
}

function attemptExpired() {
  return new ApiError(400, 'Phiên đăng nhập Google không còn hợp lệ.', { reason: 'expired' });
}

function onboardingExpired() {
  return new ApiError(410, 'Phiên đăng ký Google đã hết hạn.', { code: 'GOOGLE_ONBOARDING_EXPIRED' });
}

function onboardingConflict() {
  return new ApiError(409, 'Vui lòng đăng nhập lại bằng Google.', { code: 'GOOGLE_SIGN_IN_REQUIRED' });
}

async function databaseCall(operation) {
  try {
    return await operation();
  } catch (error) {
    // Prisma errors can include arguments. Keep provider claims and hashes out of downstream errors.
    const unavailable = googleUnavailable();
    if (error?.code === 'P2034') unavailable.code = 'P2034';
    throw unavailable;
  }
}

const googleClaims = z.object({
  sub: z.string().min(1).max(255).refine(value => !/[^\x20-\x7e]/.test(value) && Boolean(value.trim())),
  email: z.string().trim().toLowerCase().max(191).email(),
  email_verified: z.literal(true),
  hd: z.string().trim().min(1).optional(),
  name: z.string().optional()
});

function parseVerifiedGoogleClaims(payload) {
  const result = googleClaims.safeParse(payload);
  return result.success ? result.data : null;
}

function pendingWhere(handleHash, now) {
  return { handleHash, consumedAt: null, expiresAt: { gt: now } };
}

function createOAuthSessions({ database = prisma, now = () => new Date(), getPkceKey = readPkceKey } = {}) {
  async function createOAuthAttempt(returnTo) {
    const key = getPkceKey();
    const browserHandle = randomSecret();
    const state = randomSecret();
    const nonce = randomSecret();
    const verifier = randomSecret();
    const handleHash = hashSecret(browserHandle);
    const expiresAt = new Date(now().getTime() + ATTEMPT_TTL_MS);

    await databaseCall(() => database.oAuthAttempt.create({ data: {
      handleHash,
      stateHash: hashSecret(state),
      nonceHash: hashSecret(nonce),
      pkceVerifierCiphertext: encryptVerifier(verifier, handleHash, key),
      returnTo: sanitizeReturnTo(returnTo),
      expiresAt
    } }));

    return internalResult({ codeChallenge: pkceChallenge(verifier), codeChallengeMethod: 'S256', expiresAt },
      { browserHandle, state, nonce });
  }

  async function consumeOAuthAttempt(input) {
    const handleHash = opaqueHash(input?.browserHandle);
    const stateHash = opaqueHash(input?.state);
    if (!handleHash || !stateHash) throw attemptExpired();
    const key = getPkceKey();
    const attempt = await databaseCall(() => database.oAuthAttempt.findUnique({
      where: { handleHash },
      select: {
        stateHash: true, nonceHash: true, pkceVerifierCiphertext: true,
        returnTo: true, expiresAt: true, consumedAt: true
      }
    }));
    if (!attempt || attempt.consumedAt || attempt.expiresAt <= now() ||
        !matchesHash(stateHash, attempt.stateHash)) throw attemptExpired();
    const verifier = decryptVerifier(attempt.pkceVerifierCiphertext, handleHash, key);
    if (!verifier) throw attemptExpired();

    const claimedAt = now();
    const claim = await databaseCall(() => database.oAuthAttempt.updateMany({
      where: { ...pendingWhere(handleHash, claimedAt), stateHash },
      data: { consumedAt: claimedAt, pkceVerifierCiphertext: Buffer.alloc(0) }
    }));
    if (claim.count !== 1) throw attemptExpired();

    const { nonceHash, returnTo } = attempt;
    return internalResult({ returnTo }, {
      verifier,
      matchesNonce: nonce => matchesHash(opaqueHash(nonce), nonceHash)
    });
  }

  // Accept claims exclusively from the Backend's verified Google ID token in the future callback.
  async function createGoogleOnboarding(verifiedClaims, returnTo) {
    const claims = parseVerifiedGoogleClaims(verifiedClaims);
    if (!claims || (!claims.email.endsWith('@gmail.com') && !claims.hd)) throw onboardingConflict();
    const name = claims.name?.trim();
    const suggestedFullName = name?.length >= 2 && name.length <= 150 ? name : null;
    const browserHandle = randomSecret();
    const expiresAt = new Date(now().getTime() + ONBOARDING_TTL_MS);
    await databaseCall(() => database.googleOnboarding.create({ data: {
      handleHash: hashSecret(browserHandle),
      provider: 'GOOGLE',
      subject: Buffer.from(claims.sub, 'ascii'),
      email: claims.email,
      suggestedFullName,
      returnTo: sanitizeReturnTo(returnTo),
      expiresAt
    } }));
    return internalResult({ expiresAt }, { browserHandle });
  }

  async function findPendingOnboarding(handleHash, select) {
    if (!handleHash) throw onboardingExpired();
    const pending = await databaseCall(() => database.googleOnboarding.findFirst({
      where: pendingWhere(handleHash, now()),
      select
    }));
    if (!pending || pending.expiresAt <= now()) throw onboardingExpired();
    return pending;
  }

  async function getGoogleOnboarding(browserHandle) {
    return findPendingOnboarding(opaqueHash(browserHandle), { suggestedFullName: true, expiresAt: true });
  }

  async function findConsumedGoogleOnboarding(browserHandle) {
    const handleHash = opaqueHash(browserHandle);
    if (!handleHash) return null;
    const consumed = await databaseCall(() => database.googleOnboarding.findFirst({
      where: { handleHash, consumedAt: { not: null }, expiresAt: { gt: now() } },
      select: { provider: true, subject: true }
    }));
    return consumed ? internalResult({}, consumed) : null;
  }

  async function claimOnboarding(handleHash, claimedAt) {
    return databaseCall(() => database.googleOnboarding.updateMany({
      where: pendingWhere(handleHash, claimedAt),
      data: { consumedAt: claimedAt }
    }));
  }

  async function consumeGoogleOnboarding(browserHandle) {
    const handleHash = opaqueHash(browserHandle);
    const pending = await findPendingOnboarding(handleHash, {
      provider: true, subject: true, email: true, suggestedFullName: true, returnTo: true, expiresAt: true
    });
    const claimedAt = now();
    if (pending.expiresAt <= claimedAt) throw onboardingExpired();
    const claim = await claimOnboarding(handleHash, claimedAt);
    if (claim.count !== 1) throw onboardingConflict();
    return internalResult({ returnTo: pending.returnTo }, {
      provider: pending.provider,
      subject: Buffer.from(pending.subject).toString('latin1'),
      email: pending.email,
      suggestedFullName: pending.suggestedFullName
    });
  }

  async function cancelGoogleOnboarding(browserHandle) {
    const handleHash = opaqueHash(browserHandle);
    if (handleHash) await claimOnboarding(handleHash, now());
  }

  return {
    createOAuthAttempt, consumeOAuthAttempt, createGoogleOnboarding,
    getGoogleOnboarding, findConsumedGoogleOnboarding, consumeGoogleOnboarding, cancelGoogleOnboarding
  };
}

module.exports = { createOAuthSessions, googleSessionCookies, sanitizeReturnTo, parseVerifiedGoogleClaims };
