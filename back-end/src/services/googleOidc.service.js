const { OAuth2Client } = require('google-auth-library');
const config = require('../config/env');
const ApiError = require('../utils/apiError');
const { googleUnavailable, readPkceKey } = require('./pkceCrypto');
const { parseVerifiedGoogleClaims } = require('./oauthSessions.service');

const CALLBACK_PATH = '/api/auth/google/callback';
const GOOGLE_ENDPOINTS = {
  oauth2AuthBaseUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  oauth2TokenUrl: 'https://oauth2.googleapis.com/token',
  oauth2FederatedSignonPemCertsUrl: 'https://www.googleapis.com/oauth2/v1/certs',
  oauth2FederatedSignonJwkCertsUrl: 'https://www.googleapis.com/oauth2/v3/certs'
};
const CLOCK_SKEW_SECONDS = 300;

function readGoogleConfig(env, appConfig) {
  const { GOOGLE_OAUTH_ENABLED, GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    GOOGLE_OAUTH_REDIRECT_URI: redirectUri } = env;
  const { frontendUrl, corsOrigins, nodeEnv } = appConfig;
  const sameOriginCallback = redirectUri === frontendUrl + CALLBACK_PATH && corsOrigins.includes(frontendUrl) &&
    (frontendUrl.startsWith('https://') || (nodeEnv !== 'production' && new URL(frontendUrl).hostname === 'localhost'));

  if (GOOGLE_OAUTH_ENABLED !== 'true' || !sameOriginCallback ||
      typeof clientId !== 'string' || clientId.length > 255 || clientId !== clientId.trim() ||
      !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
      typeof clientSecret !== 'string' || !clientSecret || clientSecret.length > 512 || /[^!-~]/.test(clientSecret) ||
      clientSecret === env.GOOGLE_OAUTH_PKCE_KEY) {
    throw googleUnavailable();
  }
  readPkceKey(env.GOOGLE_OAUTH_PKCE_KEY ?? '');
  return { clientId, clientSecret, redirectUri };
}

function invalidIdToken() {
  return new ApiError(400, 'Không thể xác nhận yêu cầu đăng nhập Google.', { reason: 'expired' });
}

function validTimes(payload) {
  const now = Math.floor(Date.now() / 1000);
  const { exp, iat, nbf } = payload;
  return Number.isSafeInteger(exp) && exp > now && Number.isSafeInteger(iat) &&
    iat > 0 && iat < exp && iat <= now + CLOCK_SKEW_SECONDS &&
    (nbf === undefined || (Number.isSafeInteger(nbf) && nbf <= now));
}

function createGoogleOidc({ env = process.env, appConfig = config, fetchImplementation, timeoutMs = 5000 } = {}) {
  let cached;

  function configuredProvider() {
    const credentials = readGoogleConfig(env, appConfig);
    if (cached && Object.keys(credentials).every(key => credentials[key] === cached.credentials[key])) {
      return cached.provider;
    }
    const client = new OAuth2Client({
      ...credentials,
      endpoints: GOOGLE_ENDPOINTS,
      issuers: ['accounts.google.com', 'https://accounts.google.com'],
      transporterOptions: { timeout: timeoutMs, redirect: 'error', fetchImplementation }
    });
    // The library opts in to retries for POST by default. A Google code is single-use.
    client.transporter.interceptors.request.add({
      resolved: options => ({ ...options, retry: false, retryConfig: { retry: 0 } })
    });
    client.transporter.interceptors.response.add({
      rejected: () => { throw googleUnavailable(); }
    });

    const provider = {
      authorizationUrl(attempt) {
        return client.generateAuthUrl({
          response_type: 'code', access_type: 'online', scope: ['openid', 'email', 'profile'],
          state: attempt.state, nonce: attempt.nonce, code_challenge: attempt.codeChallenge,
          code_challenge_method: attempt.codeChallengeMethod
        });
      },
      async exchangeAndVerify(code, attempt) {
        let idToken;
        try {
          const { tokens } = await client.getToken({ code, codeVerifier: attempt.verifier });
          if (typeof tokens?.id_token !== 'string' || !tokens.id_token || tokens.id_token.length > 16_384 ||
              typeof tokens.access_token !== 'string' || !tokens.access_token ||
              tokens.token_type?.toLowerCase() !== 'bearer') throw googleUnavailable();
          idToken = tokens.id_token;
        } catch {
          throw googleUnavailable();
        }

        let ticket;
        try {
          ticket = await client.verifyIdToken({ idToken, audience: credentials.clientId });
        } catch (error) {
          // The verifier includes token material in some exceptions. Discard its message and cause.
          if (error instanceof ApiError && error.statusCode === 503) throw googleUnavailable();
          throw invalidIdToken();
        }
        const payload = ticket.getPayload();
        if (ticket.getEnvelope().alg !== 'RS256' || !validTimes(payload) ||
            (payload.azp !== undefined && payload.azp !== credentials.clientId) || !attempt.matchesNonce(payload.nonce)) {
          throw invalidIdToken();
        }
        const claims = parseVerifiedGoogleClaims(payload);
        if (!claims) throw invalidIdToken();
        return claims;
      }
    };
    cached = { credentials, provider };
    return provider;
  }

  return { configuredProvider };
}

module.exports = { createGoogleOidc };
