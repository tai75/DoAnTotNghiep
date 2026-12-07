const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const { z } = require('zod');
const ApiError = require('../utils/apiError');
const { isPinnedDemoDev, isBatchDemoJob, canPublishBatchDemo, demoModerationNote } = require('./batchDemoPublication.service');
const { publicJobEligibility } = require('./publicJobEligibility.service');

const id = z.number().int().positive().max(2147483647);
const configuration = z.object({
  enabled: z.literal(true),
  recruiters: z.array(z.object({ userId: id, companyId: id }).strict()).length(15)
}).strict();

const companies = Array.from({ length: 15 }, (_, i) => i + 12);
const batchPairs = companies.map(companyId => ({
  companyId, id: { in: [28 + (companyId - 12) * 2, 29 + (companyId - 12) * 2] }
}));
const demoJobs = { OR: batchPairs };
const blocked = { id: { in: [] } };
const demoTitle = title => 'Trình diễn · ' + title;
const demoLocation = 'Phòng phỏng vấn mô phỏng · Job Connect';
const demoText = 'Nội dung mô phỏng trên Job Connect.';
const activeCandidateUser = { status: 'ACTIVE', role: 'CANDIDATE' };

let profile = null;
function readSealedProfile() {
  const bytes = readFileSync(join(__dirname, '../config/demo-application-local.profile.json'));
  const seal = readFileSync(join(__dirname, '../../../sealed-manifest.json'));
  const marker = JSON.parse(readFileSync(join(__dirname, '../../../authority-cutover.approved.json'), 'utf8'));
  const sha256 = data => createHash('sha256').update(data).digest('hex');
  if (marker.authorization !== 'DEV_CUTOVER_APPROVED' || marker.databasePort !== 33316 ||
      marker.manifestSha256 !== sha256(seal) ||
      JSON.parse(seal)['backend/src/config/demo-application-local.profile.json'] !== sha256(bytes)) {
    throw new Error('DEMO_APPLICATION_PROFILE_UNSEALED');
  }
  return bytes.toString('utf8');
}
function loadDemoApplicationProfile(config, load = readSealedProfile) {
  profile = null;
  if (!isPinnedDemoDev() || config.nodeEnv !== 'development' || config.bindHost !== '127.0.0.1') return;
  try {
    const spec = configuration.parse(JSON.parse(load()));
    if (new Set(spec.recruiters.map(row => row.companyId)).size !== companies.length ||
        !spec.recruiters.every(row => companies.includes(row.companyId) && row.userId === row.companyId + 8)) return;
    profile = spec;
  } catch {
    // Missing and invalid profiles both leave the feature disabled.
  }
}

function enabled() { return Boolean(profile && isPinnedDemoDev()); }
function isDemoJob(job) {
  return job?.moderationNote === demoModerationNote ||
    (isPinnedDemoDev() && isBatchDemoJob(job?.companyId, job?.id));
}
function ordinaryJobWhere() {
  return { NOT: [
    { AND: [{ moderationNote: { not: null } }, { moderationNote: demoModerationNote }] },
    ...(isPinnedDemoDev() ? batchPairs : [])
  ] };
}
function unavailable() {
  return new ApiError(404, 'Hồ sơ hoặc tin tuyển dụng trình diễn không khả dụng.', { code: 'DEMO_APPLICATION_UNAVAILABLE' });
}
async function approvedCompany(db, companyId, userId) {
  const entry = enabled() && profile.recruiters.find(row => row.companyId === companyId);
  if (!entry || (userId !== undefined && entry.userId !== userId)) return null;
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { id: true, status: true, verificationStatus: true, verificationSource: true, verificationVersion: true }
  });
  if (!company || !await canPublishBatchDemo(db, company, 28 + (companyId - 12) * 2)) return null;
  return entry;
}
function eligibleDemoJobWhere() {
  return { AND: [publicJobEligibility(new Date(), { includeDemo: true }), demoJobs, { moderationNote: demoModerationNote }] };
}
async function demoJobAccess(db, userId, job) {
  const recruiter = await recruiterForDemoJob(db, job);
  if (!recruiter || !await db.candidate.findFirst({
    where: { userId, user: activeCandidateUser }, select: { id: true }
  })) throw unavailable();
  return recruiter;
}

function recruiterForDemoJob(db, job, userId) {
  if (!job || !isBatchDemoJob(job.companyId, job.id) || job.moderationNote !== demoModerationNote) return null;
  return approvedCompany(db, job.companyId, userId);
}

function applicationDemoWhere(companyIds, userId) {
  return {
    job: { AND: [demoJobs, { companyId: { in: companyIds }, moderationNote: demoModerationNote }] },
    candidate: { ...(userId === undefined ? {} : { userId }), user: activeCandidateUser }
  };
}

async function candidateApplicationWhere(db, userId) {
  const ordinary = { job: ordinaryJobWhere() };
  if (!enabled()) return ordinary;
  const authorized = await Promise.all(companies.map(companyId => approvedCompany(db, companyId)));
  return { OR: [ordinary, applicationDemoWhere(authorized.filter(Boolean).map(row => row.companyId), userId)] };
}

async function recruiterApplicationWhere(db, recruiter, userId) {
  if (!recruiter || recruiter.company?.status !== 'ACTIVE') return blocked;
  if (recruiter.company.verificationStatus === 'VERIFIED') return { job: { AND: [{ companyId: recruiter.companyId }, ordinaryJobWhere()] } };
  if (!await approvedCompany(db, recruiter.companyId, userId)) return blocked;
  return applicationDemoWhere([recruiter.companyId]);
}
async function applicationAccess(db, applicationId, userId, role) {
  const record = await db.application.findUnique({
    where: { id: applicationId },
    select: {
      candidate: { select: { userId: true, user: { select: { status: true, role: true } } } },
      job: { select: { id: true, companyId: true, moderationNote: true } }
    }
  });
  if (!record || (role === 'CANDIDATE' && record.candidate.userId !== userId)) throw unavailable();
  if (!isDemoJob(record.job)) return { demo: false };
  const owner = record.candidate.user;
  const recruiter = await recruiterForDemoJob(db, record.job, role === 'RECRUITER' ? userId : undefined);
  if (!recruiter || owner?.status !== activeCandidateUser.status || owner.role !== activeCandidateUser.role) throw unavailable();
  return { demo: true, recruiterUserId: recruiter.userId };
}

function demoSchedule(body) {
  if (body.mode !== 'ONSITE' || body.meetingUrl) throw new ApiError(400, 'Chọn lịch phỏng vấn trình diễn tại chỗ.');
  return { ...body, mode: 'ONSITE', location: demoLocation, meetingUrl: null,
    candidateInstructions: null, recruiterNote: null, transitionReason: demoText };
}
module.exports = {
  loadDemoApplicationProfile, enabled, isDemoJob, ordinaryJobWhere, approvedCompany, eligibleDemoJobWhere, demoJobAccess,
  candidateApplicationWhere, recruiterApplicationWhere, applicationAccess, demoTitle, demoSchedule, demoText, unavailable
};
