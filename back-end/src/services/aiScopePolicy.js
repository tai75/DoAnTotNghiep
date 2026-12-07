const ApiError = require('../utils/apiError');

function aiFeatureDisabled() {
  const code = 'AI_FEATURE_DISABLED';
  return Object.assign(new ApiError(403, 'Tính năng này hiện chưa khả dụng.', { code }), { code });
}

function denyLegacyFeature(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  next(aiFeatureDisabled());
}

async function rejectLegacyAi() {
  throw aiFeatureDisabled();
}

function legacyAiLogPath(url) {
  const path = url.split('?', 1)[0];
  const sanitized = path
    .replace(/^(\/api\/candidates\/me\/resumes\/)[^/]+(\/import(?:\/confirm)?\/?)$/i, '$1:id$2')
    .replace(/^(\/api\/candidates\/me\/job-analysis\/)[^/]+\/?$/i, '$1:jobId')
    .replace(/^(\/api\/ai\/consents\/)[^/]+\/?$/i, '$1:scope');
  return sanitized !== path ? sanitized : null;
}

module.exports = { aiFeatureDisabled, denyLegacyFeature, rejectLegacyAi, legacyAiLogPath };
