const { z } = require('zod');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate, authorize, requireActiveRecruiterCompany, requireVerifiedRecruiterCompany } = require('../middleware/auth');
const { calculateMatchScore, buildRuleExplanation } = require('../services/matching.service');
const { buildMatchContext } = require('../services/matchContext.service');
const validate = require('../middleware/validate');
const rateLimit = require('express-rate-limit');
const { publicJobEligibility } = require('../services/publicJobEligibility.service');
const { privateNoStore } = require('../services/talentSearch.service');
const { safeText } = require('../services/talentProjection.service');
const { redactText } = require('../services/aiRedaction.service');
const { rejectLegacyAi } = require('../services/aiScopePolicy');
const dto = require('../utils/candidateDto');

const router = require('express').Router();
const candidateQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
  includeMatchContext: z.unknown().optional()
});
const recruiterQuery = z.object({
  requiredSkillIds: z.string().optional(),
  minExperience: z.coerce.number().min(0).optional(),
  location: z.string().max(150).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});
const candidateListSchema = z.object({ body: z.object({}), params: z.object({}), query: candidateQuery });
const recruiterListSchema = z.object({
  body: z.object({}),
  params: z.object({ jobId: z.coerce.number().int().positive() }),
  query: recruiterQuery
});
const aiRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user.id),
  message: { success: false, message: 'Bạn đã sử dụng quá nhiều yêu cầu AI trong giờ này' }
});

async function getCandidate(userId) {
  const candidate = await prisma.candidate.findUnique({
    where: { userId },
    select: {
      id: true, yearsExperience: true, desiredPosition: true, desiredLocation: true, location: true,
      desiredSalary: true, desiredEmploymentType: true, skills: { select: { skill: { select: { id: true, name: true } } } }
    }
  });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  return candidate;
}

function candidateDiscoveryAiResult(candidates) {
  return candidates.map((candidate) => ({
    headline: typeof candidate.headline === 'string' ? redactText(candidate.headline, { maxLength: 500 }) : null,
    desiredPosition: typeof candidate.desiredPosition === 'string' ? redactText(candidate.desiredPosition, { maxLength: 500 }) : null,
    yearsExperience: candidate.yearsExperience !== null && candidate.yearsExperience !== undefined
      && Number.isFinite(Number(candidate.yearsExperience)) ? Number(candidate.yearsExperience) : null
  }));
}

async function saveScore(candidate, job, application, result) {
  const explanation = buildRuleExplanation(result);
  const data = {
    candidateId: candidate.id, jobId: job.id, applicationId: application?.id || null, score: result.score,
    skillScore: result.skillScore, experienceScore: result.experienceScore, positionScore: result.positionScore,
    locationScore: result.locationScore, salaryScore: result.salaryScore, employmentScore: result.employmentScore,
    matchedSkills: result.matchedSkills, missingSkills: result.missingSkills,
    computedAt: new Date(), algorithmVersion: 'weighted-v1'
  };
  const score = await prisma.matchScore.upsert({ where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } }, create: { ...data, explanation }, update: data, select: { id: true } });
  await prisma.recommendation.upsert({
    where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
    create: { candidateId: candidate.id, jobId: job.id, score: result.score, reason: explanation },
    update: { score: result.score },
    select: { id: true }
  });
  return { ...result, explanation, matchScoreId: score.id };
}

router.get('/jobs', authenticate, authorize('CANDIDATE'), aiRateLimit, validate(candidateListSchema), asyncHandler(async (req, res) => {
  const { limit } = req.query;
  const includeMatchContext = req.baseUrl === '/api/recommendations' && req.query.includeMatchContext === 'true';
  if (includeMatchContext) res.set('Cache-Control', 'private, no-store');
  const candidate = await getCandidate(req.user.id);
  const jobs = await prisma.job.findMany({
    where: publicJobEligibility(),
    select: {
      ...dto.recommendationJob, requiredYearsExperience: true, employmentType: true,
      skills: { select: { isRequired: true, skill: { select: { id: true, name: true } } } }
    },
    orderBy: { createdAt: 'desc' }
  });
  const applications = await prisma.application.findMany({ where: { candidateId: candidate.id }, select: { id: true, jobId: true } });
  const applied = new Map(applications.map((item) => [item.jobId, item]));
  const scored = [];
  for (const job of jobs) {
    const result = await saveScore(candidate, job, applied.get(job.id), calculateMatchScore(candidate, job));
    scored.push({
      ...dto.serialize(job, dto.recommendationJob),
      match: {
        ...dto.serialize(result, dto.recommendationMatch),
        ...(includeMatchContext && { matchContext: buildMatchContext(candidate, job, result) })
      }
    });
  }
  scored.sort((a, b) => b.match.score - a.match.score);
  res.json({ success: true, data: scored.slice(0, limit) });
}));

router.get('/jobs/:jobId/candidates', privateNoStore, authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, aiRateLimit, validate(recruiterListSchema), asyncHandler(async (req, res) => {
  const jobId = req.params.jobId;
  const filters = req.query;
  const job = await prisma.job.findFirst({
    where: { id: jobId, companyId: req.recruiter.companyId, company: { status: 'ACTIVE', verificationStatus: 'VERIFIED' } },
    select: {
      id: true, title: true, location: true, employmentType: true, minSalary: true, maxSalary: true,
      requiredYearsExperience: true,
      skills: { select: { skillId: true, isRequired: true, skill: { select: { id: true, name: true } } } }
    }
  });
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm thuộc công ty của bạn');
  const activeCandidateUser = { role: 'CANDIDATE', status: 'ACTIVE' };
  const candidates = await prisma.candidate.findMany({
    where: {
      user: activeCandidateUser,
      OR: [{ isSearchable: true }, { applications: { some: { jobId, status: { not: 'WITHDRAWN' } } } }]
    },
    select: {
      id: true, isSearchable: true, headline: true, yearsExperience: true, location: true,
      desiredLocation: true, desiredPosition: true, desiredSalary: true, desiredEmploymentType: true,
      skills: dto.profile.skills,
      user: { select: { fullName: true, email: true, phone: true, role: true, status: true } },
      applications: { where: { jobId }, select: { id: true, jobId: true, status: true } }
    }
  });
  const requiredIds = filters.requiredSkillIds ? filters.requiredSkillIds.split(',').map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0) : [];
  const scoringJob = requiredIds.length ? { ...job, skills: job.skills.map((item) => ({ ...item, isRequired: requiredIds.includes(item.skillId) })) } : job;
  const results = [];
  for (const candidate of candidates) {
    const user = candidate.user;
    if (user?.role !== activeCandidateUser.role || user.status !== activeCandidateUser.status) continue;
    const application = candidate.applications.find((item) => item.jobId === jobId);
    const applied = Boolean(application);
    const discoverable = candidate.isSearchable === true;
    const canViewContact = typeof application?.status === 'string' && application.status !== 'WITHDRAWN';
    if (!discoverable && !canViewContact) continue;
    if (filters.minExperience !== undefined && (Number(candidate.yearsExperience) || 0) < filters.minExperience) continue;
    if (filters.location && !`${candidate.location || ''} ${candidate.desiredLocation || ''}`.toLocaleLowerCase().includes(filters.location.toLocaleLowerCase())) continue;
    const result = await saveScore(candidate, job, application, calculateMatchScore(candidate, scoringJob));
    results.push({
      candidateId: candidate.id, fullName: safeText(user.fullName) || 'Người tìm việc', headline: safeText(candidate.headline),
      yearsExperience: candidate.yearsExperience, skills: dto.serialize(candidate.skills, dto.profile.skills.select),
      match: result, applied, contact: canViewContact ? { email: user.email, phone: user.phone } : null
    });
  }
  results.sort((a, b) => b.match.score - a.match.score);
  res.json({ success: true, data: { job: { id: job.id, title: job.title }, items: results.slice(0, filters.limit) } });
}));

module.exports = router;
module.exports.saveScore = saveScore;
module.exports.findAiDiscoverableCandidates = rejectLegacyAi;

module.exports.candidateDiscoveryAiResult = candidateDiscoveryAiResult;
