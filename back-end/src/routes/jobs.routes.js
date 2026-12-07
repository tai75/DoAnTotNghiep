const { z } = require('zod');
const { Prisma } = require('@prisma/client');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { authenticate, authorize, requireActiveRecruiterCompany, requireVerifiedRecruiterCompany } = require('../middleware/auth');
const { assertMatchingVersionEnabled, calculateMatchScore, buildRuleExplanation } = require('../services/matching.service');
const { buildMatchContext } = require('../services/matchContext.service');
const crypto = require('crypto');
const {
  JOB_EDIT_CONFLICT, createJobAtomic, nextUpdatedAt, updateJobAtomic, submitJobAtomic,
  jobCategorySelect, jobCategoryInclude, categoryDto, withJobCategory
} = require('../services/jobWrite.service');
const { denyLegacyFeature } = require('../services/aiScopePolicy');
const { publicJobEligibility } = require('../services/publicJobEligibility.service');
const demo = require('../services/demoApplicationLocal.service');
const { canPublishBatchDemo, publicDemoJob, demoModerationNote, legacyTestCompanyExclusion } = require('../services/batchDemoPublication.service');
const { canonicalProvince, includesProvince } = require('../services/jobLocation.service');
const { experienceQuerySchema, requiredYearsExperienceSchema, experienceWhere } = require('../services/jobExperience.service');

const { maxSkillNames, skillNamesSchema } = require('../services/skillCatalog.service');

const employmentTypes = ['FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'CONTRACT', 'REMOTE', 'HYBRID'];
const employmentTypeSchema = z.enum(employmentTypes);
const categoryIdError = { error: 'Mã ngành nghề phải là số nguyên dương hợp lệ.' };
const questionSchema = z.object({
  id: z.number().int().positive().optional(),
  type: z.enum(['YES_NO', 'NUMBER', 'TEXT', 'SINGLE_CHOICE']),
  question: z.string().min(1).max(500),
  options: z.array(z.string().max(200)).max(20).nullable().optional(),
  isRequired: z.boolean().default(false),
  isKnockout: z.boolean().default(false),
  idealAnswer: z.string().max(5000).nullable().optional()
});

function validateJobValues(value, context, pathPrefix = ['body']) {
  const namedCount = (value.requiredSkillNames?.length ?? 0) + (value.preferredSkillNames?.length ?? 0);
  if (namedCount > maxSkillNames || (namedCount && value.skillIds?.length > maxSkillNames)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: [...pathPrefix, 'skillIds'], message: 'Chỉ được lưu tối đa 100 kỹ năng.' });
  }
  if (value.minSalary !== undefined && value.maxSalary !== undefined && value.minSalary > value.maxSalary) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: [...pathPrefix, 'maxSalary'], message: 'maxSalary phải lớn hơn hoặc bằng minSalary' });
  }
}

function futureDateSchema() {
  return z.coerce.date().refine((date) => date > new Date(), 'deadline phải ở tương lai');
}

const jobBodySchema = z.object({
  title: z.string().min(3).max(180),
  description: z.string().min(20),
  location: z.string().max(150).optional(),
  employmentType: employmentTypeSchema.optional(),
  minSalary: z.number().nonnegative().optional(),
  maxSalary: z.number().nonnegative().optional(),
  requiredYearsExperience: requiredYearsExperienceSchema,
  jobCategoryId: z.number(categoryIdError).int(categoryIdError).min(1, categoryIdError).max(2147483647, categoryIdError).nullable().optional(),
  requiresCv: z.boolean().optional(),
  deadline: futureDateSchema().optional(),
  skillIds: z.array(z.number().int().positive()).optional(),
  requiredSkills: z.array(z.number().int().positive()).optional(),
  requiredSkillNames: skillNamesSchema,
  preferredSkillNames: skillNamesSchema,
  screeningQuestions: z.array(questionSchema).max(30).optional(),
  status: z.enum(['DRAFT', 'PENDING']).optional()
});

const jobSchema = z.object({
  body: jobBodySchema,
  params: z.object({}),
  query: z.object({})
}).superRefine((value, context) => validateJobValues(value.body, context));

const jobUpdateSchema = z.object({
  body: jobBodySchema.partial().extend({
    expectedUpdatedAt: z.string().datetime({ offset: true }).transform((value) => new Date(value))
  })
    .refine((body) => Object.keys(body).some((key) => key !== 'expectedUpdatedAt'), 'Cần có ít nhất một trường để cập nhật')
    .superRefine((value, context) => {
      validateJobValues(value, context, []);
      if ((value.requiredSkillNames !== undefined || value.preferredSkillNames !== undefined) && value.skillIds === undefined) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['skillIds'], message: 'Gửi danh sách kỹ năng hiện có khi cập nhật kỹ năng theo tên.' });
      }
    }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const jobIdSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const jobVersionSchema = z.object({
  body: z.object({
    expectedUpdatedAt: z.string().datetime({ offset: true }).transform((value) => new Date(value))
  }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const uncategorized = 'uncategorized';
const categoryQueryError = { error: 'Bộ lọc ngành nghề không hợp lệ.' };
const categoryQuery = z.string(categoryQueryError).max(80, categoryQueryError)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/, categoryQueryError).optional();

function rejectStructuredFilters(query) {
  // Express's simple parser leaves bracketed keys literal.
  const keys = Object.keys(query || {});
  for (const filter of ['experience', 'category']) {
    if (keys.some(key => key.startsWith(`${filter}[`) || key.startsWith(`${filter}.`))) {
      query = { ...query, [filter]: null };
    }
  }
  return query;
}

const listSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.preprocess(rejectStructuredFilters, z.object({
    search: z.string().optional(),
    location: z.string().optional(),
    company: z.string().optional(),
    employmentType: employmentTypeSchema.optional(),
    skill: z.string().optional(),
    postedWithin: z.enum(['1', '7', '30']).optional(),
    maxApplicants: z.coerce.number().int().nonnegative().optional(),
    minSalary: z.coerce.number().nonnegative().optional(),
    maxSalary: z.coerce.number().nonnegative().optional(),
    requiresCv: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
    experience: experienceQuerySchema,
    category: categoryQuery,
    sort: z.enum(['newest', 'salary_high', 'salary_low']).default('newest'),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10)
  }))
}).superRefine((value, context) => {
  if (value.query.minSalary !== undefined && value.query.maxSalary !== undefined && value.query.minSalary > value.query.maxSalary) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['query', 'maxSalary'], message: 'maxSalary phải lớn hơn hoặc bằng minSalary' });
  }
});

const router = require('express').Router();
const categoryCatalog = require('express').Router();
categoryCatalog.get('/', asyncHandler(async (req, res) => {
  const categories = await prisma.jobCategory.findMany({
    where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: jobCategorySelect
  });
  res.json({ success: true, data: { items: categories.map(categoryDto) } });
}));
const publicJobOrderBy = {
  newest: [{ createdAt: 'desc' }, { id: 'desc' }],
  salary_high: [{ maxSalary: 'desc' }, { id: 'desc' }],
  salary_low: [{ minSalary: 'asc' }, { id: 'desc' }]
};
const readSnapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

function requireMatchingVersion(version) {
  return (req, res, next) => {
    try {
      assertMatchingVersionEnabled(version);
      next();
    } catch (error) {
      next(new ApiError(error.statusCode || 410, error.message, {
        code: error.code || 'matching_version_disabled',
        version
      }));
    }
  };
}

router.get('/', validate(listSchema), asyncHandler(async (req, res) => {
  const { search, location, company, employmentType, skill, postedWithin, maxApplicants, minSalary, maxSalary, requiresCv, experience, category, sort, page, limit } = req.query;
  const eligibilityNow = new Date();
  const publicEligibility = publicJobEligibility(eligibilityNow, { includeDemo: true });
  const province = canonicalProvince(location);
  const skillNames = skill ? skill.split(',').map((item) => item.trim()).filter(Boolean) : [];
  const postedAfter = postedWithin ? new Date(eligibilityNow.getTime() - Number(postedWithin) * 24 * 60 * 60 * 1000) : undefined;
  const salaryFilters = [
    ...(minSalary !== undefined ? [{ OR: [{ maxSalary: { gte: minSalary } }, { maxSalary: null }] }] : []),
    ...(maxSalary !== undefined ? [{ OR: [{ minSalary: { lte: maxSalary } }, { minSalary: null }] }] : [])
  ];
  const additionalFilters = [
    ...(search ? [{ OR: [{ title: { contains: search } }, { description: { contains: search } }] }] : []),
    ...salaryFilters
  ];
  const where = {
    ...publicEligibility,
    company: {
      ...publicEligibility.company,
      ...legacyTestCompanyExclusion(),
      ...(company ? { name: { contains: company } } : {})
    },
    ...(additionalFilters.length ? { AND: additionalFilters } : {}),
    ...(postedAfter ? { createdAt: { gte: postedAfter } } : {}),
    ...(location && !province ? { location: { contains: location } } : {}),
    ...(employmentType ? { employmentType: { equals: employmentType } } : {}),
    ...(requiresCv !== undefined ? { requiresCv } : {}),
    ...(skillNames.length ? { skills: { some: { skill: { name: { in: skillNames } } } } } : {}),
    ...experienceWhere(experience)
  };
  const pageQueries = (client, pageWhere) => [
    client.job.findMany({
      where: pageWhere,
      select: {
        id: true, companyId: true, title: true, description: true, location: true, employmentType: true, moderationNote: true,
        minSalary: true, maxSalary: true, requiredYearsExperience: true, requiresCv: true, deadline: true, createdAt: true, updatedAt: true,
        company: { select: { id: true, name: true, logoUrl: true } },
        ...jobCategoryInclude,
        skills: { include: { skill: true } },
        _count: { select: { applications: true } }
      },
      orderBy: publicJobOrderBy[sort], skip: (page - 1) * limit, take: limit
    }),
    client.job.count({ where: pageWhere })
  ];
  let appliedCategory;
  const [items, total] = category === undefined && maxApplicants === undefined && !province
    ? await prisma.$transaction(pageQueries(prisma, where), readSnapshot)
    : await prisma.$transaction(async (tx) => {
      let filteredWhere = where;
      if (category !== undefined) {
        const record = category === uncategorized ? null : await tx.jobCategory.findUnique({
          where: { slug: category }, select: jobCategorySelect
        });
        if (category !== uncategorized && record?.slug !== category) {
          const message = 'Ngành nghề không tồn tại.';
          throw new ApiError(400, 'Dữ liệu đầu vào không hợp lệ', {
            formErrors: [], fieldErrors: { query: [message] }, issues: [{ path: ['query', 'category'], message }]
          });
        }
        appliedCategory = categoryDto(record);
        filteredWhere = { ...where, jobCategoryId: record?.id ?? null };
      }
      if (province) {
        const locations = await tx.job.groupBy({
          by: ['location'],
          where: { ...filteredWhere, location: { not: null } },
        });
        filteredWhere = {
          ...filteredWhere,
          location: { in: locations.map(row => row.location).filter(value => includesProvince(value, province)) },
        };
      }
      if (maxApplicants === undefined) return Promise.all(pageQueries(tx, filteredWhere));
      const matchingJobs = await tx.job.findMany({ where: filteredWhere, select: { id: true } });
      const grouped = await tx.application.groupBy({
        by: ['jobId'],
        where: { jobId: { in: matchingJobs.map(({ id }) => id) } },
        _count: { _all: true }
      });
      const counts = new Map(grouped.map(({ jobId, _count }) => [jobId, _count._all]));
      const allowedIds = matchingJobs.filter(({ id }) => (counts.get(id) || 0) <= maxApplicants).map(({ id }) => id);
      return Promise.all(pageQueries(tx, { ...filteredWhere, id: { in: allowedIds } }));
    }, readSnapshot);
  res.json({ success: true, data: {
    items: items.map(({ _count, ...job }) => ({ ...withJobCategory(publicDemoJob(job)), applicantCount: _count.applications })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    ...(category !== undefined ? { appliedCategory } : {})
  } });
}));

router.get('/me', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id }, include: { company: true } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
  const canSeeApplicantCounts = req.recruiter.company.verificationStatus === 'VERIFIED';
  const jobs = await prisma.job.findMany({
    where: { companyId: recruiter.companyId },
    include: { skills: { include: { skill: true } }, screeningQuestions: { orderBy: { id: 'asc' } }, ...jobCategoryInclude, ...(canSeeApplicantCounts ? { _count: { select: { applications: true } } } : {}) },
    orderBy: { updatedAt: 'desc' }
  });
  const items = await Promise.all(jobs.map(async (job) => ({
    ...withJobCategory(job.moderationNote === demoModerationNote ? publicDemoJob(job) : job),
    ...(job.status === 'DRAFT' && job.jobCategory?.isActive && (!job.deadline || job.deadline.getTime() >= Date.now())
      && await canPublishBatchDemo(prisma, recruiter.company, job.id) && { canSubmitDevDemo: true }),
  })));
  res.json({ success: true, data: items });
}));

router.get('/:id/match/v2', authenticate, authorize('CANDIDATE'), requireMatchingVersion('v2'));

const matchQuerySchema = jobIdSchema.extend({ query: z.object({ includeMatchContext: z.unknown().optional() }) });

router.get('/:id/match', authenticate, authorize('CANDIDATE'), validate(matchQuerySchema), asyncHandler(async (req, res) => {
  const includeMatchContext = req.query.includeMatchContext === 'true';
  if (includeMatchContext) res.set('Cache-Control', 'private, no-store');
  const [candidate, job] = await Promise.all([
    prisma.candidate.findUnique({
      where: { userId: req.user.id },
      include: { skills: { include: { skill: true } } }
    }),
    prisma.job.findFirst({
      where: {
        id: req.params.id,
        ...publicJobEligibility()
      },
      include: { skills: { include: { skill: true } } }
    })
  ]);
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm đang tuyển');

  const result = calculateMatchScore(candidate, job);
  const explanation = buildRuleExplanation(result);
  const data = {
    candidateId: candidate.id,
    jobId: job.id,
    score: result.score,
    skillScore: result.skillScore,
    experienceScore: result.experienceScore,
    positionScore: result.positionScore,
    locationScore: result.locationScore,
    salaryScore: result.salaryScore,
    employmentScore: result.employmentScore,
    matchedSkills: result.matchedSkills,
    missingSkills: result.missingSkills,
    computedAt: new Date(),
    algorithmVersion: 'weighted-v1'
  };
  const matchScore = await prisma.matchScore.upsert({
    where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
    create: { ...data, explanation },
    update: data,
    select: {
      score: true, skillScore: true, experienceScore: true, positionScore: true,
      locationScore: true, salaryScore: true, employmentScore: true, matchedSkills: true, missingSkills: true
    }
  });
  res.json({
    success: true,
    data: {
      score: Number(matchScore.score),
      skillScore: Number(matchScore.skillScore),
      experienceScore: Number(matchScore.experienceScore),
      positionScore: Number(matchScore.positionScore),
      locationScore: Number(matchScore.locationScore),
      salaryScore: Number(matchScore.salaryScore),
      employmentScore: Number(matchScore.employmentScore),
      matchedSkills: matchScore.matchedSkills || [],
      missingSkills: matchScore.missingSkills || [],
      explanation,
      ...(includeMatchContext && { matchContext: buildMatchContext(candidate, job, result) })
    }
  });
}));

router.get('/:id/screening-questions', validate(jobIdSchema), asyncHandler(async (req, res, next) => {
  const job = await prisma.job.findFirst({
    where: { id: req.params.id, AND: [publicJobEligibility(), demo.ordinaryJobWhere()] },
    select: {
      screeningQuestions: {
        orderBy: { id: 'asc' },
        select: { id: true, type: true, question: true, options: true, isRequired: true }
      }
    }
  });
  if (!job && demo.enabled() && req.headers.authorization) return next('route');
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm đang tuyển');
  res.json({ success: true, data: job.screeningQuestions });
}));

router.get('/:id/screening-questions', authenticate, authorize('CANDIDATE'), validate(jobIdSchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const job = await prisma.job.findFirst({
    where: { id: req.params.id, ...demo.eligibleDemoJobWhere() },
    select: { id: true, companyId: true, moderationNote: true, screeningQuestions: {
      orderBy: { id: 'asc' }, select: { id: true, type: true, question: true, options: true, isRequired: true }
    } }
  });
  await demo.demoJobAccess(prisma, req.user.id, job);
  res.json({ success: true, data: job.screeningQuestions });
}));

router.get('/:id', validate(jobIdSchema), asyncHandler(async (req, res) => {
  const job = await prisma.job.findFirst({
    where: {
      id: req.params.id,
      ...publicJobEligibility(new Date(), { includeDemo: true })
    },
    select: {
      id: true, companyId: true, title: true, description: true, location: true, employmentType: true, moderationNote: true,
      minSalary: true, maxSalary: true, requiredYearsExperience: true, requiresCv: true, deadline: true, createdAt: true, updatedAt: true,
      company: { select: { id: true, name: true, logoUrl: true } },
      ...jobCategoryInclude,
      skills: { include: { skill: true } },
      _count: { select: { applications: true } }
    }
  });
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm đang tuyển');
  const { _count, ...publicJob } = job;
  const result = publicDemoJob(publicJob);
  if (result.isDevDemo) {
    res.set('Cache-Control', 'no-store');
    const demoApplicationEnabled = Boolean(await demo.approvedCompany(prisma, job.companyId));
    return res.json({ success: true, data: {
      ...withJobCategory(result), applicantCount: _count.applications, demoApplicationEnabled
    } });
  }
  const viewerKey = crypto.createHash('sha256').update(`${req.ip}|${req.get('user-agent') || ''}`).digest('hex');
  const recentView = await prisma.jobView.findFirst({ where: { jobId: job.id, viewerKey, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
  if (!recentView) await prisma.jobView.create({ data: { jobId: job.id, viewerKey } });
  res.json({ success: true, data: { ...withJobCategory(result), applicantCount: _count.applications } });
}));

router.post('/', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, validate(jobSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id }, include: { company: { select: { status: true } } } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
  if (recruiter.company.status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể tạo tin tuyển dụng');
  const { skillIds = [], screeningQuestions = [], status, requiredSkills, requiredSkillNames, preferredSkillNames, ...jobData } = req.body;
  const job = await createJobAtomic(prisma, {
    companyId: recruiter.companyId,
    jobData: { ...jobData, requiresCv: jobData.requiresCv ?? true, status: 'DRAFT' },
    skillIds,
    requiredSkills,
    requiredSkillNames,
    preferredSkillNames,
    screeningQuestions,
  });
  if (job.status === 'PUBLISHED') {
    const followers = await prisma.companyFollow.findMany({ where: { companyId: job.companyId }, select: { candidate: { select: { userId: true } } } });
    if (followers.length) await prisma.notification.createMany({ data: followers.map(({ candidate }) => ({ userId: candidate.userId, type: 'NEW_COMPANY_JOB', title: 'Công ty bạn theo dõi có việc mới', content: `${job.title} đang tuyển dụng tại công ty bạn theo dõi.`, link: `/jobs/${job.id}` })) });
  }
  res.status(201).json({ success: true, data: withJobCategory(job) });
}));

router.patch('/:id', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, validate(jobUpdateSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id }, include: { company: { select: { status: true } } } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
  if (recruiter.company.status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể chỉnh sửa tin tuyển dụng');
  const job = await prisma.job.findUnique({ where: { id: req.params.id } });
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm');
  if (job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');

  if (job.status !== 'DRAFT' && req.recruiter.company.verificationStatus !== 'VERIFIED') {
    throw new ApiError(403, 'Doanh nghiệp chưa xác minh chỉ có thể sửa tin nháp');
  }
  const { expectedUpdatedAt, skillIds, screeningQuestions, status, requiredSkills, requiredSkillNames, preferredSkillNames, ...jobData } = req.body;
  const updated = await updateJobAtomic(prisma, {
    jobId: job.id,
    companyId: recruiter.companyId,
    expectedUpdatedAt,
    jobData,
    skillIds,
    requiredSkills,
    requiredSkillNames,
    preferredSkillNames,
    screeningQuestions,
  });
  res.json({ success: true, data: withJobCategory(updated) });
}));

router.post('/:id/submit', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, validate(jobVersionSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id }, include: { company: { select: { status: true } } } });
  const job = await prisma.job.findUnique({ where: { id: req.params.id } });
  if (!recruiter || !job) throw new ApiError(404, 'Không tìm thấy việc làm');
  if (recruiter.company.status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể gửi tin để duyệt');
  if (job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');
  if (job.status !== 'DRAFT') throw new ApiError(400, 'Chỉ có thể gửi bản nháp để duyệt');
  const updated = await submitJobAtomic(prisma, {
    jobId: job.id, companyId: recruiter.companyId, recruiterUserId: req.user.id, expectedUpdatedAt: req.body.expectedUpdatedAt
  });
  res.json({ success: true, data: withJobCategory(updated) });
}));

router.post('/ai-description', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, denyLegacyFeature);

router.delete('/:id', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, validate(jobVersionSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
  const job = await prisma.job.findUnique({ where: { id: req.params.id } });
  if (!job) throw new ApiError(404, 'Không tìm thấy việc làm');
  if (job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');
  const changed = await prisma.job.updateMany({
    where: { id: job.id, updatedAt: req.body.expectedUpdatedAt },
    data: { status: 'CLOSED', updatedAt: nextUpdatedAt(req.body.expectedUpdatedAt) }
  });
  if (changed.count !== 1) throw new ApiError(409, 'Tin tuyển dụng đã được cập nhật ở phiên khác.', { code: JOB_EDIT_CONFLICT });
  res.json({ success: true, message: 'Đã đóng tin tuyển dụng' });
}));

module.exports = router;
module.exports.schemas = { jobSchema, jobUpdateSchema, jobIdSchema, jobVersionSchema, listSchema };
module.exports.requireMatchingVersion = requireMatchingVersion;
module.exports.categoryCatalog = categoryCatalog;
