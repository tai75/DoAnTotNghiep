const crypto = require('crypto');
const config = require('../config/env');
const { rejectLegacyAi } = require('./aiScopePolicy');

const CACHE_KEY_VERSION = 'gemini-embedding-cache-v3';
const PROVIDER = 'google-gemini-developer-api';
const API_VERSION = 'v1beta';
const TASK_INSTRUCTION = 'task: sentence similarity | query: ';
const CONTENT_ROLES = new Set(['candidate-profile', 'job-document']);

class EmbeddingError extends Error {
  constructor(message, { code = 'embedding_error', status = null, retryable = false } = {}) {
    super(message);
    this.name = 'EmbeddingError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function embeddingV3Config() {
  const outputDimensionality = Number(config.geminiEmbeddingV3Dimensions);
  const timeoutMs = Number(config.geminiEmbeddingTimeoutMs);
  const maxRetries = Number(config.geminiEmbeddingMaxRetries);
  const retryBaseMs = Number(config.geminiEmbeddingRetryBaseMs);
  if (!config.geminiEmbeddingV3Model || !config.geminiEmbeddingV3ModelVersion) throw new EmbeddingError('Thiếu model hoặc model version cho embedding V3', { code: 'configuration' });
  if (!Number.isInteger(outputDimensionality) || outputDimensionality < 128 || outputDimensionality > 3072) {
    throw new EmbeddingError('GEMINI_EMBEDDING_V3_DIMENSIONS phải là số nguyên trong [128, 3072]', { code: 'configuration' });
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new EmbeddingError('GEMINI_EMBEDDING_TIMEOUT_MS phải lớn hơn 0', { code: 'configuration' });
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) throw new EmbeddingError('GEMINI_EMBEDDING_MAX_RETRIES phải là số nguyên trong [0, 5]', { code: 'configuration' });
  if (!Number.isFinite(retryBaseMs) || retryBaseMs < 0) throw new EmbeddingError('GEMINI_EMBEDDING_RETRY_BASE_MS phải không âm', { code: 'configuration' });
  return Object.freeze({
    cacheKeyVersion: CACHE_KEY_VERSION,
    provider: PROVIDER,
    apiVersion: API_VERSION,
    model: config.geminiEmbeddingV3Model,
    modelVersion: config.geminiEmbeddingV3ModelVersion,
    taskInstruction: TASK_INSTRUCTION,
    outputDimensionality,
    autoTruncate: false,
    timeoutMs,
    maxRetries,
    retryBaseMs
  });
}

function buildEmbeddingCacheIdentity(text, contentRole, embeddingConfig = embeddingV3Config()) {
  if (typeof text !== 'string' || !text.trim()) throw new EmbeddingError('Embedding input không được rỗng', { code: 'invalid_input' });
  if (!CONTENT_ROLES.has(contentRole)) throw new EmbeddingError(`Embedding content role không hợp lệ: ${contentRole}`, { code: 'invalid_input' });
  const inputFingerprint = sha256(text);
  const identity = {
    cacheKeyVersion: embeddingConfig.cacheKeyVersion,
    provider: embeddingConfig.provider,
    apiVersion: embeddingConfig.apiVersion,
    model: embeddingConfig.model,
    modelVersion: embeddingConfig.modelVersion,
    taskInstruction: embeddingConfig.taskInstruction,
    outputDimensionality: embeddingConfig.outputDimensionality,
    autoTruncate: embeddingConfig.autoTruncate,
    contentRole,
    inputFingerprint
  };
  return { contentHash: sha256(JSON.stringify(identity)), inputFingerprint, identity };
}

function validateEmbeddingVector(vector, embeddingConfig = embeddingV3Config()) {
  if (!Array.isArray(vector) || vector.length !== embeddingConfig.outputDimensionality) {
    throw new EmbeddingError(`Embedding phải có đúng ${embeddingConfig.outputDimensionality} chiều`, { code: 'invalid_embedding' });
  }
  if (vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    throw new EmbeddingError('Embedding phải chỉ chứa số hữu hạn', { code: 'invalid_embedding' });
  }
  if (vector.every((value) => value === 0)) throw new EmbeddingError('Embedding không được là zero vector', { code: 'invalid_embedding' });
  return vector;
}

module.exports = {
  API_VERSION,
  CACHE_KEY_VERSION,
  EmbeddingError,
  TASK_INSTRUCTION,
  buildEmbeddingCacheIdentity,
  embeddingForV3: rejectLegacyAi,
  embeddingV3Config,
  requestEmbedding: rejectLegacyAi,
  validateEmbeddingVector
};
