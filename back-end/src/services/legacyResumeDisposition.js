'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

const reason = 'ORIGINAL_BYTES_UNVERIFIED';
const unavailableLabel = 'CV không còn khả dụng';
const resumeSelect = { id: true, candidateId: true, path: true };
const applicationSelect = { id: true, candidateId: true, resumeId: true, resumePathSnapshot: true };
const hexDigest = /^[0-9a-f]{64}$/;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const mac = (key, domain, value) => createHmac('sha256', key).update(domain + '\0').update(value).digest('hex');

function loadDisposition(env) {
  const { CV_LEGACY_DISPOSITION: payload, CV_LEGACY_DISPOSITION_KEY: keyHex,
    CV_LEGACY_DISPOSITION_SIGNATURE: signature, CV_LEGACY_DISPOSITION_VERSION: version } = env;
  if ([payload, keyHex, signature, version].every(value => value === undefined)) return null;
  const invalid = () => new Error('Invalid legacy CV disposition configuration');
  if (!payload || payload.length > 4096 || !hexDigest.test(keyHex || '') || !hexDigest.test(signature || '')) throw invalid();
  const key = Buffer.from(keyHex, 'hex');
  const actual = mac(key, 'cv-disposition-v1', payload);
  if (!timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(signature, 'hex'))) throw invalid();

  let record;
  let database;
  try {
    record = JSON.parse(payload);
    database = new URL(env.DATABASE_URL);
  } catch { throw invalid(); }
  const target = hash(JSON.stringify([database.protocol, database.hostname, database.port || '3306',
    database.pathname, env.NODE_ENV || 'development']));
  if (!record || record.state !== 'UNAVAILABLE' || record.reason !== reason || record.databaseTarget !== target ||
    !positiveInteger(record.version) || String(record.version) !== version ||
    !positiveInteger(record.candidateId) || !positiveInteger(record.resumeId) ||
    !Array.isArray(record.applicationIds) || record.applicationIds.length !== 2 ||
    !record.applicationIds.every(positiveInteger) || record.applicationIds[0] === record.applicationIds[1] ||
    !token(record.approvedBy) || !token(record.approvalId) || !token(record.evidenceId) ||
    typeof record.approvedAt !== 'string' || !Number.isFinite(Date.parse(record.approvedAt)) ||
    new Date(record.approvedAt).toISOString() !== record.approvedAt ||
    typeof record.referenceMac !== 'string' || !hexDigest.test(record.referenceMac)) throw invalid();

  const matchesReference = value => typeof value === 'string' && value.startsWith('/assets/') && value.isWellFormed() &&
    mac(key, 'cv-reference-v1', value) === record.referenceMac;
  return Object.freeze({ ...record, applicationIds: Object.freeze(record.applicationIds),
    identity: hash(payload), matchesReference });
}

function verifiedLineage(policy, resumes, applications) {
  const relatedResumes = resumes.filter(row => row.id === policy.resumeId || policy.matchesReference(row.path));
  if (relatedResumes.length !== 1) return false;
  const [resume] = relatedResumes;
  if (resume.id !== policy.resumeId || resume.candidateId !== policy.candidateId || !policy.matchesReference(resume.path)) return false;
  const related = applications.filter(row => policy.applicationIds.includes(row.id) || row.resumeId === resume.id ||
    policy.matchesReference(row.resumePathSnapshot));
  return related.length === 2 && policy.applicationIds.every(id => related.some(row => row.id === id &&
    row.candidateId === resume.candidateId && row.resumeId === resume.id && row.resumePathSnapshot === resume.path));
}

async function currentLineage(tx, policy, resume) {
  if (resume?.id !== policy.resumeId || resume.candidateId !== policy.candidateId || !policy.matchesReference(resume.path)) return false;
  const resumes = await tx.candidateResume.findMany({
    where: { OR: [{ id: resume.id }, { path: resume.path }] }, select: resumeSelect
  });
  const applications = await tx.application.findMany({
    where: { OR: [{ id: { in: policy.applicationIds } }, { resumeId: resume.id }, { resumePathSnapshot: resume.path }] },
    select: applicationSelect
  });
  return verifiedLineage(policy, resumes, applications);
}

module.exports = { loadDisposition, verifiedLineage, currentLineage, reason, unavailableLabel, resumeSelect, applicationSelect };
