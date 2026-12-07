const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const crypto = require('crypto');
const config = require('./config/env');
const prisma = require('./config/prisma');
const ApiError = require('./utils/apiError');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');
const authRoutes = require('./routes/auth.routes');
const companiesRoutes = require('./routes/companies.routes');
const jobsRoutes = require('./routes/jobs.routes');
const applicationsRoutes = require('./routes/applications.routes');
const candidatesRoutes = require('./routes/candidates.routes');
const adminRoutes = require('./routes/admin.routes');
const notificationsRoutes = require('./routes/notifications.routes');
const recruitersRoutes = require('./routes/recruiters.routes');
const recommendationsRoutes = require('./routes/recommendations.routes');
const conversationsRoutes = require('./routes/conversations.routes');
const storageRoutes = require('./routes/storage.routes');
const { createGlobalApiRateLimit } = require('./middleware/globalApiRateLimit');
const interviewsRoutes = require('./routes/interviews.routes');
const reportsRoutes = require('./routes/reports.routes');
const aiConsentRoutes = require('./routes/aiConsent.routes');
const { legacyAiLogPath } = require('./services/aiScopePolicy');
const aiChat = require('./routes/aiChat.routes');
const cvBuilder = require('./routes/cvBuilder.routes');

const app = express();

app.set('trust proxy', config.trustProxy);
app.use(helmet());
app.use((req, res, next) => {
  if (/^\/api\/auth\/google\/(?:start|callback)\/?$/i.test(req.path)) req.googleAuthLogPath = req.path;
  const suppliedRequestId = req.googleAuthLogPath ? undefined : req.get('x-request-id');
  req.id = suppliedRequestId && /^[A-Za-z0-9._-]{1,100}$/.test(suppliedRequestId) ? suppliedRequestId : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
});
const corsPolicy = {
  origin(origin, callback) {
    if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
    return callback(new ApiError(403, 'Origin không được phép'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
  maxAge: 600
};
app.use(cvBuilder.BASE, cvBuilder.responsePolicy);
app.use(aiChat.BASES, aiChat.responsePolicy);
app.use(cors((req, callback) => callback(null, req.cvBuilderRequest ? {
  ...corsPolicy,
  allowedHeaders: [...corsPolicy.allowedHeaders, 'Idempotency-Key', 'If-Match', 'If-None-Match'],
  exposedHeaders: ['Idempotency-Key', 'ETag', 'Location', 'Retry-After']
} : req.aiChatStartedAt ? { ...corsPolicy, exposedHeaders: ['Retry-After'] } : corsPolicy)));
// Mount before the application-wide JSON parser, which discards duplicate keys.
app.use(cvBuilder.BASE, cvBuilder.router, cvBuilder.errorResponse);
app.use('/api', createGlobalApiRateLimit());
app.use(aiChat.BASES, aiChat.router, aiChat.errorResponse);
app.use(express.json({ limit: '2mb' }));
morgan.token('safe-path', (req) => req.googleAuthLogPath || legacyAiLogPath(req.originalUrl) || req.path);
morgan.token('request-id', (req) => req.id);
const apiLog = morgan.compile(':method :safe-path :status :response-time ms');
const googleAuthLog = morgan.compile(':safe-path :status :request-id');
app.use(morgan((tokens, req, res) => (req.googleAuthLogPath ? googleAuthLog : apiLog)(tokens, req, res)));
app.use('/assets', storageRoutes);

app.get('/api/health', (req, res) => {
  res.json({ success: true, message: 'Job Connect API is running', timestamp: new Date().toISOString() });
});

app.get('/api/health/live', (req, res) => {
  res.json({ success: true, status: 'live', timestamp: new Date().toISOString() });
});

app.get('/api/health/ready', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, status: 'ready', database: 'reachable', timestamp: new Date().toISOString() });
  } catch (error) {
    console.error({ requestId: req.id, name: error.name, probe: 'readiness' });
    res.status(503).json({ success: false, status: 'not-ready', database: 'unreachable', timestamp: new Date().toISOString() });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/companies', companiesRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/job-categories', jobsRoutes.categoryCatalog);
app.use('/api/applications', applicationsRoutes);
app.use('/api/candidates', candidatesRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/recruiters', recruitersRoutes);
app.use('/api/recommendations', recommendationsRoutes);
app.use('/api/ai', recommendationsRoutes);
app.use('/api/ai', aiConsentRoutes);
app.use('/api/conversations', conversationsRoutes);
app.use('/api/interviews', interviewsRoutes);
app.use('/api/reports', reportsRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
