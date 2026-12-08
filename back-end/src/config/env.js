require('dotenv').config();

const path = require('path');
const { loadDisposition } = require('../services/legacyResumeDisposition');

const required = ['DATABASE_URL', 'JWT_SECRET'];
const missing = required.filter((key) => !process.env[key]);

if (missing.length > 0) {
  throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
}

const nodeEnv = process.env.NODE_ENV || 'development';
if (nodeEnv === 'production' && process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}

const refreshCookieSameSite = (process.env.REFRESH_COOKIE_SAME_SITE || 'strict').toLowerCase();
if (!['strict', 'lax', 'none'].includes(refreshCookieSameSite)) {
  throw new Error('REFRESH_COOKIE_SAME_SITE must be strict, lax, or none');
}

function publicUrl(name, fallback) {
  const parsed = new URL(process.env[name] || fallback);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`${name} must use http or https`);
  if (nodeEnv === 'production' && parsed.protocol !== 'https:') throw new Error(`${name} must use HTTPS in production`);
  return parsed.origin;
}

function parseCorsOrigins(value) {
  return value.split(',').map((origin) => origin.trim()).filter(Boolean).map((origin) => {
    if (origin === '*') throw new Error('CORS_ORIGINS cannot contain wildcard when credentials are enabled');
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('CORS_ORIGINS must use http or https');
    if (nodeEnv === 'production' && parsed.protocol !== 'https:') throw new Error('CORS_ORIGINS must use HTTPS in production');
    return parsed.origin;
  });
}

function featureFlag(name, fallback = false) {
  return parseFeatureFlag(process.env[name], fallback, name);
}

function parseFeatureFlag(value, fallback = false, name = 'Feature flag') {
  if (value === undefined || value === '') return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

const applicationRoot = path.resolve(__dirname, '../..');
const repositoryRoot = path.resolve(applicationRoot, '..');
const storageRoot = path.resolve(process.env.STORAGE_ROOT || path.join(repositoryRoot, '..', 'job-connect-storage'));
if (nodeEnv === 'production' && (!process.env.STORAGE_ROOT || !path.isAbsolute(process.env.STORAGE_ROOT))) {
  throw new Error('STORAGE_ROOT must be an absolute path in production');
}

const devIds = process.env.AI_CHAT_DEV_USER_IDS || '';
const aiChatDevUserIds = Object.freeze(devIds === '' ? [] : devIds.split(',').map(value => {
  if (!/^[1-9]\d{0,9}$/u.test(value) || Number(value) > 2147483647) {
    throw new Error('AI_CHAT_DEV_CONFIGURATION_INVALID');
  }
  return Number(value);
}));
if (new Set(aiChatDevUserIds).size !== aiChatDevUserIds.length) {
  throw new Error('AI_CHAT_DEV_CONFIGURATION_INVALID');
}
const chatKey = process.env.AI_CHAT_GEMINI_API_KEY;
// Node requires a byte string for HTTP header values.
const aiChatKeyConfigured = typeof chatKey === 'string' && chatKey.length > 0 &&
  !/[\p{White_Space}\p{C}\u0100-\u{10FFFF}]/u.test(chatKey) && chatKey !== process.env.GEMINI_API_KEY;

const cvPreviewKey = process.env.CV_BUILDER_PREVIEW_SECRET;
const cvPreviewSecret = /^[0-9a-f]{64}$/.test(cvPreviewKey || '') && cvPreviewKey !== process.env.JWT_SECRET
  ? Buffer.from(cvPreviewKey, 'hex') : null;

module.exports = {
  nodeEnv,
  legacyResumeDisposition: loadDisposition(process.env),
  port: Number(process.env.PORT || 5000),
  bindHost: process.env.BIND_HOST || undefined,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
  jwtIssuer: process.env.JWT_ISSUER || 'job-connect-api',
  jwtAudience: process.env.JWT_AUDIENCE || 'job-connect-web',
  refreshTokenExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '7d',
  refreshCookieName: process.env.REFRESH_COOKIE_NAME || 'job_connect_refresh',
  refreshCookieSameSite,
  apiRateLimitMax: Number(process.env.API_RATE_LIMIT_MAX || 300),
  authRateLimitMax: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
  devLocalDemoRateLimits: process.env.DEV_LOCAL_DEMO_RATE_LIMITS === 'true' &&
    nodeEnv === 'development' && process.env.BIND_HOST === '127.0.0.1' && process.env.TRUST_PROXY !== 'true',
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER,
    password: process.env.SMTP_PASSWORD,
    from: process.env.SMTP_FROM || process.env.SMTP_USER
  },
  frontendUrl: publicUrl('FRONTEND_URL', 'http://localhost:5173'),
  apiPublicUrl: publicUrl('API_PUBLIC_URL', 'http://localhost:5000'),
  repositoryRoot,
  applicationRoot,
  storageRoot,
  storageDirectories: {
    resumes: path.join(storageRoot, 'resumes'),
    logos: path.join(storageRoot, 'logos'),
    temporary: path.join(storageRoot, 'tmp')
  },
  // Read-only compatibility roots. New writes never use these paths.
  legacyUploadsDirectory: path.resolve(process.env.UPLOADS_DIRECTORY || path.join(applicationRoot, 'uploads')),
  legacyLogosDirectory: path.resolve(process.env.LOGOS_DIRECTORY || path.join(applicationRoot, 'public/logos')),
  alertWorkerEnabled: featureFlag('ALERT_WORKER_ENABLED'),
  alertEmailEnabled: featureFlag('ALERT_EMAIL_SEND_ENABLED'),
  alertWorkerCron: process.env.ALERT_WORKER_CRON || '* * * * *',
  corsOrigins: parseCorsOrigins(process.env.CORS_ORIGINS || 'http://localhost:5173'),
  aiChatKeyConfigured,
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-3.6-flash',
  geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'text-embedding-004',
  geminiEmbeddingV3Model: process.env.GEMINI_EMBEDDING_V3_MODEL || 'gemini-embedding-2',
  geminiEmbeddingV3ModelVersion: process.env.GEMINI_EMBEDDING_V3_MODEL_VERSION || process.env.GEMINI_EMBEDDING_V3_MODEL || 'gemini-embedding-2',
  geminiEmbeddingV3Dimensions: Number(process.env.GEMINI_EMBEDDING_V3_DIMENSIONS || 768),
  geminiEmbeddingTimeoutMs: Number(process.env.GEMINI_EMBEDDING_TIMEOUT_MS || 8000),
  geminiEmbeddingMaxRetries: Number(process.env.GEMINI_EMBEDDING_MAX_RETRIES || 2),
  geminiEmbeddingRetryBaseMs: Number(process.env.GEMINI_EMBEDDING_RETRY_BASE_MS || 250),
  aiChatEnabled: process.env.AI_CHAT_ENABLED === 'true',
  aiChatDevUserIds,
  aiChatRuntimeMode: process.env.AI_CHAT_RUNTIME_MODE,
  matchingV2Enabled: process.env.MATCHING_V2_ENABLED === 'true',
  matchingV3Enabled: process.env.MATCHING_V3_ENABLED === 'true',
  matchingV2Weights: process.env.MATCHING_V2_WEIGHTS,
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 8000),
  aiRetryTotalTimeoutMs: Number(process.env.AI_RETRY_TOTAL_TIMEOUT_MS || 20000),
  aiMaxConcurrent: Number(process.env.AI_MAX_CONCURRENT || 4),
  aiMaxQueue: Number(process.env.AI_MAX_QUEUE || 20),
  aiQueueTimeoutMs: Number(process.env.AI_QUEUE_TIMEOUT_MS || 2000),
  aiDbMaxWaitMs: Number(process.env.AI_DB_MAX_WAIT_MS || 3000),
  aiDispatchTransactionTimeoutMs: Number(process.env.AI_DISPATCH_TRANSACTION_TIMEOUT_MS || 5000),
  aiPermitDeadlineMs: Number(process.env.AI_PERMIT_DEADLINE_MS || 25000),
  aiPermitLeaseMs: Number(process.env.AI_PERMIT_LEASE_MS || 25000),
  aiWithdrawalWaitMs: Number(process.env.AI_WITHDRAWAL_WAIT_MS || 3000),
  aiWithdrawalPollMs: Number(process.env.AI_WITHDRAWAL_POLL_MS || 50),
  aiShutdownWaitMs: Number(process.env.AI_SHUTDOWN_WAIT_MS || 2000),
  aiOutboundProcessCount: Number(process.env.AI_OUTBOUND_PROCESS_COUNT || 1),
  trustProxy: process.env.TRUST_PROXY === 'true' ? 1 : false,
  cvBuilder: { enabled: featureFlag('CV_BUILDER_ENABLED'), previewSecret: cvPreviewSecret,
    exportEnabled: featureFlag('CV_BUILDER_EXPORT_ENABLED'), publishEnabled: featureFlag('CV_BUILDER_PUBLISH_ENABLED'),
    browserPath: process.env.CV_BUILDER_BROWSER_PATH },
  parseFeatureFlag
};
