const { rejectLegacyAi } = require('./aiScopePolicy');

module.exports = {
  analyzeResumeForJob: rejectLegacyAi,
  callGemini: rejectLegacyAi,
  chat: rejectLegacyAi,
  explainMatch: rejectLegacyAi,
  extractResumeProfile: rejectLegacyAi,
  generateJobDescription: rejectLegacyAi
};
