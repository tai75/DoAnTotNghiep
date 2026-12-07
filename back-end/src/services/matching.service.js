const crypto = require('crypto');
const config = require('../config/env');

const DEFAULT_WEIGHTS = Object.freeze({
  skill: 0.5,
  experience: 0.2,
  position: 0.1,
  location: 0.1,
  salary: 0.05,
  employment: 0.05
});
const DEFAULT_V2_WEIGHTS = Object.freeze({
  skill: 0.4,
  experience: 0.15,
  position: 0.1,
  location: 0.05,
  salary: 0.05,
  employment: 0.05,
  semantic: 0.2
});
const ALGORITHM_V2 = 'weighted-v2';
const ALGORITHM_V3 = 'weighted-v3-ge2-768-sts-prefix-v1';
const V1_COMPONENTS = Object.freeze(['skill', 'experience', 'position', 'location', 'salary', 'employment']);
const V2_COMPONENTS = Object.freeze([...V1_COMPONENTS, 'semantic']);

class MatchingVersionDisabledError extends Error {
  constructor(version) {
    super(`Matching ${version.toUpperCase()} is disabled`);
    this.name = 'MatchingVersionDisabledError';
    this.code = 'matching_version_disabled';
    this.statusCode = 410;
    this.version = version;
  }
}

function matchingVersionEnabled(version) {
  return version === 'v1';
}

function assertMatchingVersionEnabled(version) {
  if (!matchingVersionEnabled(version)) throw new MatchingVersionDisabledError(version);
}

function validateWeights(weights, components, label) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) throw new Error(`${label} phải là object`);
  const unknown = Object.keys(weights).filter((key) => !components.includes(key));
  const missing = components.filter((key) => !(key in weights));
  if (unknown.length || missing.length) {
    throw new Error(`${label} không đúng thành phần (thừa: ${unknown.join(', ') || 'không'}; thiếu: ${missing.join(', ') || 'không'})`);
  }
  const normalized = Object.fromEntries(components.map((key) => [key, Number(weights[key])]));
  const total = Object.values(normalized).reduce((sum, value) => sum + value, 0);
  if (Object.values(normalized).some((value) => !Number.isFinite(value) || value < 0) || Math.abs(total - 1) > 0.0001) {
    throw new Error(`${label} phải không âm và có tổng bằng 1`);
  }
  return normalized;
}

function matchingV2Weights() {
  let weights = DEFAULT_V2_WEIGHTS;
  if (config.matchingV2Weights) {
    try { weights = { ...DEFAULT_V2_WEIGHTS, ...JSON.parse(config.matchingV2Weights) }; } catch (error) {
      throw new Error('MATCHING_V2_WEIGHTS phải là JSON hợp lệ');
    }
  }
  return validateWeights(weights, V2_COMPONENTS, 'Trọng số matching-v2');
}

function numberValue(value, fieldName) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean' || Array.isArray(value)) throw new Error(`${fieldName} không phải số hợp lệ`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${fieldName} phải là số hữu hạn không âm`);
  return number;
}

function arrayValue(value, fieldName) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${fieldName} phải là mảng`);
  return value;
}

function normalize(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

function tokens(value) {
  return normalize(value).split(/[^a-z0-9À-ỹ]+/i).filter(Boolean);
}

function skillEntries(items, fieldName = 'skills') {
  return arrayValue(items, fieldName).map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${fieldName}[${index}] không hợp lệ`);
    const skill = item.skill ?? item;
    if (!skill || typeof skill !== 'object' || Array.isArray(skill)) throw new Error(`${fieldName}[${index}].skill không hợp lệ`);
    const name = skill.name || item.name;
    const key = normalize(name);
    if (!key) throw new Error(`${fieldName}[${index}] thiếu tên kỹ năng`);
    return { id: skill.id, name, key, isRequired: item.isRequired !== false };
  });
}

function scoreSkills(candidate, job) {
  const candidateSkills = new Set(skillEntries(candidate.skills, 'candidate.skills').map((skill) => skill.id || skill.key));
  const required = skillEntries(job.skills, 'job.skills').filter((skill) => skill.isRequired);
  const optional = skillEntries(job.skills, 'job.skills').filter((skill) => !skill.isRequired);
  const matchedSkills = [...required, ...optional].filter((skill) => candidateSkills.has(skill.id || skill.key));
  const missingSkills = required.filter((skill) => !candidateSkills.has(skill.id || skill.key));
  if (!required.length && !optional.length) return { score: 100, matchedSkills, missingSkills };
  const requiredRate = required.length ? matchedSkills.filter((skill) => skill.isRequired).length / required.length : 1;
  const optionalRate = optional.length ? matchedSkills.filter((skill) => !skill.isRequired).length / optional.length : 1;
  return { score: 100 * (0.8 * requiredRate + 0.2 * optionalRate), matchedSkills, missingSkills };
}

function scoreExperience(candidate, job) {
  const years = numberValue(candidate.yearsExperience, 'candidate.yearsExperience');
  const requiredYears = numberValue(job.requiredYearsExperience ?? job.requiredExperienceYears, 'job.requiredYearsExperience');
  if (requiredYears && requiredYears > 0) return years === null ? 0 : Math.min(100, 100 * years / requiredYears);
  return years === null ? 50 : 100;
}

function scorePosition(candidate, job) {
  const desired = tokens(candidate.desiredPosition);
  const title = tokens(job.title);
  if (!desired.length) return 50;
  if (!title.length) return 0;
  if (normalize(candidate.desiredPosition) === normalize(job.title)) return 100;
  return 100 * desired.filter((token) => title.includes(token)).length / desired.length;
}

function scoreLocation(candidate, job) {
  const desired = normalize(candidate.desiredLocation || candidate.location);
  const location = normalize(job.location);
  if (!desired || !location) return 50;
  if (desired === location || desired.includes(location) || location.includes(desired)) return 100;
  if (desired.includes('remote') || location.includes('remote')) return 100;
  return 0;
}

function scoreSalary(candidate, job) {
  const desired = numberValue(candidate.desiredSalary, 'candidate.desiredSalary');
  const min = numberValue(job.minSalary, 'job.minSalary');
  const max = numberValue(job.maxSalary, 'job.maxSalary');
  if (desired === null || (min === null && max === null)) return 50;
  if (min !== null && desired < min) return Math.max(0, Math.min(100, 100 * desired / min));
  return 100;
}

function scoreEmployment(candidate, job) {
  if (!candidate.desiredEmploymentType || !job.employmentType) return 50;
  return candidate.desiredEmploymentType === job.employmentType ? 100 : 0;
}

function round(value, fieldName = 'score') {
  if (!Number.isFinite(value)) throw new Error(`${fieldName} phải là số hữu hạn`);
  return Math.round(value * 100) / 100;
}

function boundedScore(value, fieldName) {
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error(`${fieldName} phải là số hữu hạn trong miền [0, 100]`);
  return round(value, fieldName);
}

function weightedScore(scores, weights, components, label) {
  const normalizedWeights = validateWeights(weights, components, `${label} weights`);
  const total = components.reduce((sum, component) => {
    const fieldName = `${component}Score`;
    return sum + boundedScore(scores[fieldName], fieldName) * normalizedWeights[component];
  }, 0);
  return boundedScore(total, `${label} score`);
}

function calculateMatchScore(candidate = {}, job = {}, weights = DEFAULT_WEIGHTS) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('candidate phải là object');
  if (!job || typeof job !== 'object' || Array.isArray(job)) throw new Error('job phải là object');
  const skill = scoreSkills(candidate, job);
  const components = {
    skillScore: skill.score,
    experienceScore: scoreExperience(candidate, job),
    positionScore: scorePosition(candidate, job),
    locationScore: scoreLocation(candidate, job),
    salaryScore: scoreSalary(candidate, job),
    employmentScore: scoreEmployment(candidate, job)
  };
  const normalizedComponents = Object.fromEntries(Object.entries(components).map(([key, value]) => [key, boundedScore(value, key)]));
  const score = weightedScore(normalizedComponents, weights, V1_COMPONENTS, 'matching-v1');
  return {
    score,
    ...normalizedComponents,
    matchedSkills: skill.matchedSkills,
    missingSkills: skill.missingSkills
  };
}

function buildRuleExplanation(result) {
  const matched = result.matchedSkills.length ? `Khớp kỹ năng: ${result.matchedSkills.map((item) => item.name).join(', ')}.` : 'Chưa khớp kỹ năng nào.';
  const missing = result.missingSkills.length ? ` Cần bổ sung: ${result.missingSkills.map((item) => item.name).join(', ')}.` : ' Không thiếu kỹ năng bắt buộc.';
  return `${matched}${missing}`;
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || !left.length || !right.length) throw new Error('Embedding phải là mảng không rỗng');
  if (left.length !== right.length) throw new Error('Hai embedding phải có cùng số chiều');
  if ([...left, ...right].some((value) => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Embedding phải chỉ chứa số hữu hạn');
  const size = left.length;
  let leftScale = 0;
  let rightScale = 0;
  for (let index = 0; index < size; index += 1) {
    leftScale = Math.max(leftScale, Math.abs(left[index]));
    rightScale = Math.max(rightScale, Math.abs(right[index]));
  }
  if (!leftScale || !rightScale) throw new Error('Không thể tính cosine similarity cho zero vector');
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < size; index += 1) {
    const scaledLeft = left[index] / leftScale;
    const scaledRight = right[index] / rightScale;
    dot += scaledLeft * scaledRight;
    leftNorm += scaledLeft ** 2;
    rightNorm += scaledRight ** 2;
  }
  const similarity = dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
  if (!Number.isFinite(similarity)) throw new Error('Cosine similarity không hữu hạn');
  return Math.max(0, Math.min(1, similarity));
}

async function calculateWeightedV2() {
  assertMatchingVersionEnabled('v2');
}

function matchingV3AlgorithmVersion(embeddingConfig, weights) {
  const usesDefaultContract = embeddingConfig.model === 'gemini-embedding-2'
    && embeddingConfig.modelVersion === 'gemini-embedding-2'
    && embeddingConfig.taskInstruction === 'task: sentence similarity | query: '
    && embeddingConfig.outputDimensionality === 768
    && embeddingConfig.autoTruncate === false
    && V2_COMPONENTS.every((component) => weights[component] === DEFAULT_V2_WEIGHTS[component]);
  if (usesDefaultContract) return ALGORITHM_V3;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    model: embeddingConfig.model,
    modelVersion: embeddingConfig.modelVersion,
    taskInstruction: embeddingConfig.taskInstruction,
    outputDimensionality: embeddingConfig.outputDimensionality,
    autoTruncate: embeddingConfig.autoTruncate,
    weights
  })).digest('hex').slice(0, 12);
  return `weighted-v3-custom-${fingerprint}`;
}

async function calculateWeightedV3(candidate, job) {
  return {
    ...calculateMatchScore(candidate, job),
    semanticScore: null,
    algorithmVersion: 'weighted-v1',
    requestedAlgorithmVersion: ALGORITHM_V3,
    weights: DEFAULT_WEIGHTS,
    degraded: true,
    fallback: {
      reason: 'version_disabled',
      status: null,
      retryable: false,
      message: 'Matching V3 is disabled'
    },
    embedding: null
  };
}

module.exports = {
  DEFAULT_WEIGHTS,
  DEFAULT_V2_WEIGHTS,
  ALGORITHM_V2,
  ALGORITHM_V3,
  MatchingVersionDisabledError,
  assertMatchingVersionEnabled,
  calculateMatchScore,
  calculateWeightedV2,
  calculateWeightedV3,
  matchingV2Weights,
  matchingV3AlgorithmVersion,
  matchingVersionEnabled,
  buildRuleExplanation,
  cosineSimilarity
};
