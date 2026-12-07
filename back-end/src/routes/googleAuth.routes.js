const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const config = require('../config/env');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const { createOAuthSessions, googleSessionCookies, sanitizeReturnTo } = require('../services/oauthSessions.service');
const { createGoogleOidc } = require('../services/googleOidc.service');
const { googleUnavailable } = require('../services/pkceCrypto');
const { registrationFields, publicUser, completeGoogleRegistration } = require('../services/registration.service');

const startInput = z.object({ returnTo: z.string().optional() }).strict();
const { fullName, phone, companyName } = registrationFields;
const completionInput = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('CANDIDATE'), fullName, phone }),
  z.strictObject({ role: z.literal('RECRUITER'), fullName, phone, companyName })
]);
const cancelInput = z.strictObject({});
const signInMessage = 'Vui lòng dùng phương thức đăng nhập hiện tại.';

function signInRequired() {
  return new ApiError(409, signInMessage, { code: 'GOOGLE_SIGN_IN_REQUIRED' });
}

function allowedUser(user) {
  return user?.status === 'ACTIVE' && (user.role === 'CANDIDATE' || user.role === 'RECRUITER');
}

function cookieValues(req, name) {
  const prefix = name + '=';
  return (req.get('cookie') || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(prefix)).map(part => part.slice(prefix.length));
}

function clearFlowCookie(res, cookie) {
  const { maxAge, ...options } = cookie.options;
  res.clearCookie(cookie.name, options);
}

function requireGoogleJson(appConfig) {
  return (req, res, next) => {
    if (req.get('origin') !== appConfig.frontendUrl) throw new ApiError(403, 'Origin không được phép');
    if (!req.is('application/json')) throw new ApiError(415, 'Yêu cầu phải dùng JSON.');
    next();
  };
}

function parseOnboardingInput(schema, body) {
  const input = schema.safeParse(body);
  if (!input.success) throw new ApiError(400, 'Thông tin đăng ký Google không hợp lệ.', {
    code: 'INVALID_ONBOARDING_INPUT'
  });
  return input.data;
}

function redirectToLogin(res, parameter, value) {
  const search = value ? '?' + new URLSearchParams({ [parameter]: value }) : '';
  // A Location-only response also keeps callback data out of a generated HTML page.
  return res.status(303).location('/login' + search).end();
}

function callbackReason(error) {
  if (error instanceof ApiError) {
    if (error.details?.reason === 'expired') return 'expired';
    if (error.details?.code === 'GOOGLE_SIGN_IN_REQUIRED') return 'sign_in_required';
  }
  return 'unavailable';
}

function googleRateLimit(appConfig, options = {}) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: appConfig.authRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Quá nhiều yêu cầu xác thực, vui lòng thử lại sau.' },
    ...options
  });
}

function callbackInput(req) {
  const { code, error, state } = req.query;
  if (typeof state !== 'string') return null;
  if (typeof code === 'string' && code.length > 0 && code.length <= 2048 && !/[^!-~]/.test(code) &&
      error === undefined) return { code, state };
  if (code === undefined && typeof error === 'string' && /^[a-z_]{1,64}$/.test(error)) return { error, state };
  return null;
}

function createGoogleAuthRouter({
  issueSession,
  runSerializable,
  appConfig = config,
  database = prisma,
  sessions = createOAuthSessions({ database }),
  oidc = createGoogleOidc({ appConfig })
}) {
  const router = Router();
  const cookies = googleSessionCookies(appConfig.nodeEnv);
  const requireJson = requireGoogleJson(appConfig);
  const callbackLimit = googleRateLimit(appConfig, {
    handler(req, res, next, options) {
      clearFlowCookie(res, cookies.attempt);
      res.status(options.statusCode).json(options.message);
    }
  });

  function providerForRequest() {
    if ([cookies.attempt.name, cookies.onboarding.name].includes(appConfig.refreshCookieName)) throw googleUnavailable();
    return oidc.configuredProvider();
  }

  function onboardingHandle(req) {
    const values = cookieValues(req, cookies.onboarding.name);
    return values.length === 1 ? values[0] : undefined;
  }

  function onboardingRoute(handler) {
    return asyncHandler(async (req, res) => {
      try {
        providerForRequest();
        return await handler(req, res);
      } catch (error) {
        const safeError = error instanceof ApiError ? error : googleUnavailable();
        return res.status(safeError.statusCode).json({
          success: false, message: safeError.message, details: safeError.details
        });
      }
    });
  }

  function issueGoogleSession(user, res) {
    return issueSession(user, res, database, async transaction => {
      // Admin status changes lock this same User row before revoking sessions.
      const [lockedUser] = await transaction.$queryRaw`
        SELECT id, \`role\`, status, token_version AS tokenVersion FROM users WHERE id = ${user.id} FOR UPDATE`;
      if (!allowedUser(lockedUser)) throw signInRequired();
      return lockedUser;
    });
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  router.post('/start', googleRateLimit(appConfig), requireJson, asyncHandler(async (req, res) => {
    const input = startInput.safeParse(req.body);
    if (!input.success) throw new ApiError(400, 'Dữ liệu đầu vào không hợp lệ.');
    if (req.get('authorization') || cookieValues(req, appConfig.refreshCookieName).length) {
      throw new ApiError(409, 'Vui lòng đăng xuất trước khi dùng Google.', { code: 'GOOGLE_SIGN_IN_REQUIRED' });
    }

    try {
      const provider = providerForRequest();
      const attempt = await sessions.createOAuthAttempt(input.data.returnTo);
      const authorizationUrl = provider.authorizationUrl(attempt);
      res.cookie(cookies.attempt.name, attempt.browserHandle, cookies.attempt.options);
      return res.json({ success: true, data: { authorizationUrl } });
    } catch {
      const error = googleUnavailable();
      return res.status(error.statusCode).json({ success: false, message: error.message, details: error.details });
    }
  }));

  router.head('/callback', (req, res) => res.set('Allow', 'GET').status(405).end());
  router.get('/callback', callbackLimit, asyncHandler(async (req, res) => {
    clearFlowCookie(res, cookies.attempt);
    try {
      const provider = providerForRequest();
      const input = callbackInput(req);
      const handles = cookieValues(req, cookies.attempt.name);
      if (!input || handles.length !== 1) return redirectToLogin(res, 'googleError', 'expired');

      const attempt = await sessions.consumeOAuthAttempt({ browserHandle: handles[0], state: input.state });
      if (input.error) {
        return redirectToLogin(res, 'googleError', input.error === 'access_denied' ? 'cancelled' : 'unavailable');
      }

      const claims = await provider.exchangeAndVerify(input.code, attempt);
      const identity = await database.oAuthIdentity.findUnique({
        where: { provider_subject: { provider: 'GOOGLE', subject: Buffer.from(claims.sub, 'ascii') } },
        select: { user: { select: { id: true, role: true, status: true } } }
      });
      if (identity) {
        if (!allowedUser(identity.user)) throw signInRequired();
        await issueGoogleSession(identity.user, res);
        clearFlowCookie(res, cookies.onboarding);
        return redirectToLogin(res, 'returnTo', sanitizeReturnTo(attempt.returnTo));
      }

      const duplicate = await database.user.findUnique({ where: { email: claims.email }, select: { id: true } });
      if (duplicate) throw signInRequired();
      const onboarding = await sessions.createGoogleOnboarding(claims, attempt.returnTo);
      res.cookie(cookies.onboarding.name, onboarding.browserHandle, cookies.onboarding.options);
      return res.status(303).location('/login/google/onboarding').end();
    } catch (error) {
      return redirectToLogin(res, 'googleError', callbackReason(error));
    }
  }));

  router.get('/onboarding', onboardingRoute(async (req, res) => {
    const data = await sessions.getGoogleOnboarding(onboardingHandle(req));
    return res.json({ success: true, data });
  }));

  router.post('/onboarding/complete', googleRateLimit(appConfig), requireJson, onboardingRoute(async (req, res) => {
    const input = parseOnboardingInput(completionInput, req.body);
    let result;
    try {
      result = await completeGoogleRegistration(database, runSerializable, onboardingHandle(req), input);
    } catch (error) {
      if ([409, 410].includes(error.statusCode)) clearFlowCookie(res, cookies.onboarding);
      throw error;
    }

    // Provisioning has committed. Failure to deliver a session is recovered by Google sign-in.
    clearFlowCookie(res, cookies.onboarding);
    let token;
    try {
      token = await issueGoogleSession(result.user, res);
    } catch {
      throw new ApiError(503, 'Tài khoản đã được tạo. Vui lòng đăng nhập lại bằng Google.', {
        code: 'GOOGLE_TEMPORARILY_UNAVAILABLE'
      });
    }
    return res.status(201).json({ success: true, data: { user: publicUser(result.user), token, returnTo: result.returnTo } });
  }));

  router.post('/onboarding/cancel', googleRateLimit(appConfig), requireJson, onboardingRoute(async (req, res) => {
    parseOnboardingInput(cancelInput, req.body);
    await sessions.cancelGoogleOnboarding(onboardingHandle(req));
    clearFlowCookie(res, cookies.onboarding);
    return res.json({ success: true });
  }));

  return router;
}

module.exports = { createGoogleAuthRouter };
