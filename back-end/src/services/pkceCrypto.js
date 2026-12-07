const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const ApiError = require('../utils/apiError');

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;
const UNSAFE_VERIFIER_CHAR = /[^A-Za-z0-9._~-]/;
const AAD_PREFIX = Buffer.from('job-connect:google:pkce:');

function googleUnavailable() {
  return new ApiError(503, 'Đăng nhập Google hiện chưa khả dụng.', {
    code: 'GOOGLE_TEMPORARILY_UNAVAILABLE'
  });
}

function readPkceKey(encoded = process.env.GOOGLE_OAUTH_PKCE_KEY) {
  if (typeof encoded !== 'string' || encoded.length !== 44 || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw googleUnavailable();
  }
  const key = Buffer.from(encoded, 'base64');
  const otherSecrets = [process.env.JWT_SECRET, process.env.GOOGLE_OAUTH_CLIENT_SECRET, process.env.SMTP_PASSWORD];
  const reused = otherSecrets.some(secret =>
    secret === encoded || (secret && Buffer.from(secret, 'utf8').equals(key)));
  if (key.length !== 32 || key.toString('base64') !== encoded || reused) {
    throw googleUnavailable();
  }
  return key;
}

function pkceChallenge(verifier) {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function attemptAad(handleHash) {
  return Buffer.concat([AAD_PREFIX, Buffer.from([VERSION]), handleHash]);
}

function validVerifier(value) {
  return typeof value === 'string' && value.length >= 43 && value.length <= 128 && !UNSAFE_VERIFIER_CHAR.test(value);
}

function encryptVerifier(verifier, handleHash, key) {
  if (!validVerifier(verifier)) throw googleUnavailable();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(attemptAad(handleHash));
  const ciphertext = Buffer.concat([cipher.update(verifier, 'ascii'), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

function decryptVerifier(envelope, handleHash, key) {
  if (!(envelope instanceof Uint8Array) || envelope.length < HEADER_BYTES + 43 ||
      envelope.length > HEADER_BYTES + 128 || envelope[0] !== VERSION) {
    return null;
  }

  try {
    const iv = envelope.subarray(1, 1 + IV_BYTES);
    const tag = envelope.subarray(1 + IV_BYTES, HEADER_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(attemptAad(handleHash));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(envelope.subarray(HEADER_BYTES)), decipher.final()]);
    const verifier = plaintext.toString('latin1');
    return validVerifier(verifier) ? verifier : null;
  } catch {
    return null;
  }
}

module.exports = { pkceChallenge, readPkceKey, encryptVerifier, decryptVerifier, googleUnavailable };
