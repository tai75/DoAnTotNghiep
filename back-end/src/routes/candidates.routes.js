const { z } = require('zod');
const path = require('path');
const crypto = require('crypto');
const { setTimeout: delay } = require('node:timers/promises');
const multer = require('multer');
const { Prisma } = require('@prisma/client');
const prisma = require('../config/prisma');
const { ordinaryJobWhere } = require('../services/demoApplicationLocal.service');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { authenticate, authorize, accessSessionUser, requireActiveRecruiterCompany, requireVerifiedRecruiterCompany } = require('../middleware/auth');
const storage = require('../storage/localStorage');
const {
  withResumeOwner, resumePathReferenced, resumeApplicationReferenced, assertActiveResume,
  activeResumeCount, ACTIVE_RESUME_LIMIT, clearActiveResumeDefault, ensureActiveResumeDefault, resumeFileSelect,
  resumeLineageSelect, matchingResumeLineage, sendResumeAttachment, resumeLibrary, changeResumeLifecycle,
  reusableResumes, assertReusableResume, dispositionTargets
} = require('../services/resumeWrites');
const { denyLegacyFeature } = require('../services/aiScopePolicy');
const { unavailableLabel } = require('../services/legacyResumeDisposition');
const { hasValidSignature, normalizeResumeFileName, resumeExtensionForMimeType } = require('../services/resumeFile.service');
const { privateNoStore, discoverCandidates } = require('../services/talentSearch.service');
const { invitationId, invitationAvailability, listInvitations, readInvitation, respondToInvitation } = require('../services/talentInvitation.service');
const dto = require('../utils/candidateDto');
const { databaseNow, lockPublicationControl } = require('../services/alertPublication.service');
const { alertIntervalMs, sameAlertFilters } = require('../services/jobAlert.service');
const { maxSkillNames, skillNamesSchema, resolveSkillNames } = require('../services/skillCatalog.service');

const httpUrl = z.string().url().max(500).refine((value) => /^https?:\/\//i.test(value), 'Chỉ chấp nhận liên kết http hoặc https');

const profileSchema = z.object({
  body: z.object({
    headline: z.string().max(180).nullable().optional(),
    bio: z.string().max(10000).nullable().optional(),
    location: z.string().max(150).nullable().optional(),
    yearsExperience: z.number().nonnegative().max(99.9).nullable().optional(),
    education: z.string().max(255).nullable().optional(),
    resumeUrl: httpUrl.nullable().optional(),
    desiredPosition: z.string().max(180).nullable().optional(),
    desiredSalary: z.number().nonnegative().nullable().optional(),
    desiredLocation: z.string().max(150).nullable().optional(),
    desiredEmploymentType: z.enum(['FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'CONTRACT', 'REMOTE', 'HYBRID']).nullable().optional(),
    isSearchable: z.boolean().optional()
  }).refine((body) => Object.keys(body).length > 0, 'Cần có ít nhất một trường để cập nhật'),
  params: z.object({}),
  query: z.object({})
});
const alertFields = {
  name: z.string().min(1).max(150),
  keyword: z.string().max(180).nullable().optional(),
  location: z.string().max(150).nullable().optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'CONTRACT', 'REMOTE', 'HYBRID']).nullable().optional(),
  minSalary: z.number().nonnegative().nullable().optional(),
  skillIds: z.array(z.number().int().positive()).max(100).optional(),
  frequency: z.enum(['INSTANT', 'DAILY', 'WEEKLY']).optional(),
  isActive: z.boolean().optional()
};
const alertSchema = z.object({
  body: z.object(alertFields),
  params: z.object({}),
  query: z.object({})
});
const alertUpdateSchema = z.object({
  body: z.object(alertFields).partial().refine((body) => Object.keys(body).length > 0, 'Cần có ít nhất một trường để cập nhật'),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const alertDeleteSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const invitationResponseSchema = z.object({
  body: z.object({ status: z.enum(['ACCEPTED', 'DECLINED']) }),
  params: z.object({ id: invitationId }),
  query: z.object({})
});
const invitationListSchema = z.object({
  body: z.object({}), params: z.object({}),
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).optional()
  })
});
const invitationDetailSchema = z.object({
  body: z.object({}), params: z.object({ id: invitationId }), query: z.object({})
});

const skillsSchema = z.object({
  body: z.object({
    skillIds: z.array(z.number().int().positive()).max(maxSkillNames),
    skillNames: skillNamesSchema
  }),
  params: z.object({}),
  query: z.object({})
});
const router = require('express').Router();
const resumeLifecycleSchema = z.object({
  body: z.strictObject({ expectedLifecycleVersion: z.number().int().min(0).max(2_147_483_647) }),
  params: z.object({ id: z.coerce.number().int().positive().max(2_147_483_647) }),
  query: z.strictObject({})
});
const resumeLibrarySchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.strictObject({
    state: z.enum(['ACTIVE', 'ARCHIVED']).default('ACTIVE'),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(128).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).optional()
  })
});

const alertReceipt = {
  id: true, candidateId: true, name: true, keyword: true, location: true, employmentType: true,
  minSalary: true, skillIds: true, frequency: true, isActive: true, lastSentAt: true, createdAt: true, updatedAt: true
};

async function withAlertQuotaOwner(req, write, admission = false) {
  const { id: userId, tokenVersion } = req.user;
  const { id: sid } = req.authSession;
  for (let attempt = 0; ; attempt++) {
    let failedLockStatement;
    try {
      return await prisma.$transaction(async (transaction) => {
        const control = admission ? await lockPublicationControl(transaction) : null;
        const lock = async (query, ...values) => {
          try {
            return await transaction.$queryRaw(query, ...values);
          } catch (error) {
            if (error.code === 'P2010' && ['1205', '1213', '3572'].includes(String(error.meta?.code))) {
              failedLockStatement = error;
            }
            throw error;
          }
        };
        const [user] = await lock`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
        if (!user) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
        const [session] = await lock`SELECT id FROM auth_sessions WHERE id = ${sid} FOR SHARE`;
        const actor = session && await accessSessionUser({ sid, userId, tokenVersion }, transaction);
        if (!actor) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
        if (actor.user.role !== 'CANDIDATE') throw new ApiError(403, 'Bạn không có quyền thực hiện thao tác này');

        const candidate = await transaction.candidate.findUnique({ where: { userId }, select: { id: true } });
        if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
        // Talent/CV can hold Candidate before User. Never wait on Candidate while holding User.
        const [owner] = await lock`SELECT id FROM candidates WHERE id = ${candidate.id} AND user_id = ${userId} FOR UPDATE NOWAIT`;
        if (!owner) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
        return write(transaction, owner.id, control);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      // Only a reported transaction conflict or a failed lock statement that aborted the callback is retryable.
      if (error.code !== 'P2034' && error !== failedLockStatement) throw error;
      if (attempt === 2) {
        throw new ApiError(409, 'Dữ liệu vừa thay đổi. Vui lòng tải lại và thử lại.', { code: 'CONCURRENT_UPDATE' });
      }
      await delay(10 * (attempt + 1));
    }
  }
}

router.get('/alerts/unsubscribe', asyncHandler(async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const alertId = Number(req.query.id);
  const { token } = req.query;
  if (typeof req.query.id !== 'string' || !/^\d+$/.test(req.query.id) || !Number.isInteger(alertId) ||
      alertId < 1 || alertId > 2_147_483_647 || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw new ApiError(400, 'Liên kết hủy đăng ký không hợp lệ');
  }
  const expected = crypto.createHmac('sha256', process.env.JWT_SECRET).update(String(alertId)).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(expected, 'hex'))) {
    throw new ApiError(400, 'Liên kết hủy đăng ký không hợp lệ');
  }
  await prisma.jobAlert.updateMany({ where: { id: alertId, deletedAt: null, isActive: true },
    data: { isActive: false, scopeRevision: { increment: 1 }, nextDigestAt: null } });
  res.json({ success: true, message: 'Đã hủy thông báo việc làm' });
}));

router.get('/me/alerts', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const alerts = await prisma.jobAlert.findMany({ where: { candidateId: candidate.id, deletedAt: null },
    orderBy: { createdAt: 'desc' }, select: alertReceipt });
  res.json({ success: true, data: alerts });
}));

router.post('/me/alerts', authenticate, authorize('CANDIDATE'), validate(alertSchema), asyncHandler(async (req, res) => {
  const alert = await withAlertQuotaOwner(req, async (transaction, candidateId, control) => {
    const count = await transaction.jobAlert.count({ where: { candidateId, deletedAt: null } });
    if (count >= 20) throw new ApiError(400, 'Mỗi tài khoản chỉ được tạo tối đa 20 thông báo');
    return transaction.jobAlert.create({
      data: {
        ...req.body,
        candidateId,
        startAfterPublicationSeq: control.lastPublicationSeq,
        skillIds: req.body.skillIds || [],
        frequency: req.body.frequency || 'DAILY',
        isActive: req.body.isActive ?? true
      },
      select: alertReceipt
    });
  }, true);
  res.status(201).json({ success: true, data: alert });
}));

router.patch('/me/alerts/:id', authenticate, authorize('CANDIDATE'), validate(alertUpdateSchema), asyncHandler(async (req, res) => {
  const updated = await withAlertQuotaOwner(req, async (tx, candidateId, control) => {
    const id = req.params.id;
    const [locked] = await tx.$queryRaw`
      SELECT id FROM job_alerts WHERE id = ${id} AND candidate_id = ${candidateId} AND deleted_at IS NULL FOR UPDATE`;
    if (!locked) throw new ApiError(404, 'Không tìm thấy thông báo việc làm');
    const alert = await tx.jobAlert.findUnique({ where: { id } });
    const data = { ...req.body };
    if (data.minSalary != null) data.minSalary = new Prisma.Decimal(data.minSalary).toDecimalPlaces(2);
    const next = { ...alert, ...data };
    const filterChanged = !sameAlertFilters(alert, next);
    if (alert.isActive !== next.isActive || filterChanged) {
      data.scopeRevision = { increment: 1 };
      data.nextDigestAt = null;
      if (filterChanged || next.isActive) data.startAfterPublicationSeq = control.lastPublicationSeq;
    } else if (next.frequency !== alert.frequency && alert.nextDigestAt) {
      const anchor = alert.nextDigestAt.getTime() - alertIntervalMs(alert.frequency);
      const now = await databaseNow(tx);
      data.nextDigestAt = new Date(Math.max(now.getTime(), anchor + alertIntervalMs(next.frequency)));
    }
    return tx.jobAlert.update({ where: { id }, data, select: alertReceipt });
  }, true);
  res.json({ success: true, data: updated });
}));

router.get('/me/invitations', privateNoStore, authenticate, authorize('CANDIDATE'), validate(invitationListSchema), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await listInvitations(req.user.id, req.query) });
}));

router.get('/me/invitations/:id', privateNoStore, authenticate, authorize('CANDIDATE'), validate(invitationDetailSchema), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await readInvitation(req.user.id, req.params.id) });
}));

router.patch('/me/invitations/:id', privateNoStore, authenticate, authorize('CANDIDATE'), validate(invitationResponseSchema), asyncHandler(async (req, res) => {
  res.json({ success: true, data: await respondToInvitation(req) });
}));

router.delete('/me/alerts/:id', authenticate, authorize('CANDIDATE'), validate(alertDeleteSchema), asyncHandler(async (req, res) => {
  await withAlertQuotaOwner(req, async (transaction, candidateId) => {
    const result = await transaction.jobAlert.updateMany({ where: { id: req.params.id, candidateId, deletedAt: null },
      data: { deletedAt: await databaseNow(transaction), isActive: false, scopeRevision: { increment: 1 }, nextDigestAt: null } });
    if (!result.count) throw new ApiError(404, 'Không tìm thấy thông báo việc làm');
  });
  res.json({ success: true, data: { id: Number(req.params.id) } });
}));

const invalidResumeFileName = 'Tên file CV không hợp lệ';
const resumeFileNameSchema = z.string().transform((value, ctx) => {
  const name = normalizeResumeFileName(value);
  if (name) return name;
  ctx.addIssue({ code: 'custom', message: invalidResumeFileName });
  return z.NEVER;
});
const resumeUpload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  preservePath: true,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (resumeExtensionForMimeType(file.mimetype) !== extension) {
      return callback(new ApiError(400, 'CV chỉ được phép ở định dạng PDF hoặc DOCX'));
    }
    callback(null, true);
  }
});
function handleResumeUpload(req, res, next) {
  resumeUpload.single('file')(req, res, (error) => {
    if (!error) return next();
    if (error instanceof ApiError) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return next(new ApiError(400, 'CV không được vượt quá 5MB'));
    return next(new ApiError(400, 'File CV không hợp lệ'));
  });
}
const dateField = z.coerce.date().nullable().optional();
const educationSchema = z.object({
  body: z.object({
    school: z.string().min(1).max(255),
    major: z.string().max(180).nullable().optional(),
    degree: z.string().max(120).nullable().optional(),
    fromDate: dateField,
    toDate: dateField
  }),
  params: z.object({}),
  query: z.object({})
});
const experienceSchema = z.object({
  body: z.object({
    company: z.string().min(1).max(180),
    title: z.string().min(1).max(180),
    description: z.string().max(10000).nullable().optional(),
    fromDate: dateField,
    toDate: dateField,
    isCurrent: z.boolean().optional()
  }),
  params: z.object({}),
  query: z.object({})
});
const projectSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(180),
    description: z.string().max(10000).nullable().optional(),
    link: httpUrl.nullable().optional(),
    technologies: z.array(z.string().max(100)).max(50).optional()
  }),
  params: z.object({}),
  query: z.object({})
});
const resumeMetadataSchema = z.object({
  isDefault: z.enum(['true', 'false']).default('false')
});
const resourceIdSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const savedJobSchema = z.object({
  body: z.object({}),
  params: z.object({ jobId: z.coerce.number().int().positive() }),
  query: z.object({})
});
function canSaveJob(job) {
  return Boolean(job && job.status === 'PUBLISHED');
}
function serializeOwnerProfile(profile) {
  const result = dto.serialize(profile, dto.profile);
  if (result?.resumes?.some(item => dispositionTargets(item.id))) {
    result.resumes = result.resumes.filter(item => !dispositionTargets(item.id));
  }
  return result;
}

async function findCandidate(userId) {
  const candidate = await prisma.candidate.findUnique({ where: { userId }, select: { id: true } });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  return candidate;
}

function buildCompleteness(candidate) {
  const checklist = [
    { id: 'headline', label: 'Thêm tiêu đề nghề nghiệp', completed: Boolean(candidate.headline), tab: 'general', field: 'headline' },
    { id: 'bio', label: 'Viết phần giới thiệu', completed: Boolean(candidate.bio), tab: 'general', field: 'bio' },
    { id: 'skills', label: 'Thêm kỹ năng nổi bật', completed: candidate.skills.length >= 1, tab: 'skills', field: 'skills' },
    { id: 'education', label: 'Thêm ít nhất một mục học vấn', completed: candidate.educations.length >= 1, tab: 'education', field: 'education' },
    { id: 'experienceOrProject', label: 'Thêm kinh nghiệm hoặc dự án', completed: candidate.experiences.length >= 1 || candidate.projects.length >= 1, tab: 'experience', field: 'experience' },
    { id: 'defaultResume', label: 'Tải lên và chọn CV mặc định', completed: candidate.resumes.some((resume) => resume.isDefault && !dispositionTargets(resume.id)), tab: 'resumes', field: 'resumes' },
    { id: 'desiredPosition', label: 'Chọn vị trí mong muốn', completed: Boolean(candidate.desiredPosition), tab: 'desired', field: 'desiredPosition' },
    { id: 'desiredSalary', label: 'Nhập mức lương mong muốn', completed: candidate.desiredSalary !== null && candidate.desiredSalary !== undefined, tab: 'desired', field: 'desiredSalary' },
    { id: 'desiredLocation', label: 'Nhập địa điểm mong muốn', completed: Boolean(candidate.desiredLocation), tab: 'desired', field: 'desiredLocation' }
  ];
  const completed = checklist.filter((item) => item.completed).length;
  return {
    percentage: Math.round((completed / checklist.length) * 100),
    completed,
    total: checklist.length,
    checklist,
    missing: checklist.filter((item) => !item.completed)
  };
}

router.get('/skills', asyncHandler(async (req, res) => {
  const skills = await prisma.skill.findMany({ orderBy: { name: 'asc' } });
  res.json({ success: true, data: skills });
}));

router.get('/resumes/:id/download', authenticate, authorize('CANDIDATE', 'RECRUITER', 'ADMIN'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, validate(resourceIdSchema), asyncHandler(async (req, res) => {
  const resume = await prisma.candidateResume.findUnique({
    where: { id: req.params.id, ...(req.user.role === 'CANDIDATE' && { candidate: { userId: req.user.id } }) },
    select: { ...resumeFileSelect, candidate: { select: { userId: true } } }
  });
  if (!resume || (req.user.role === 'CANDIDATE' && resume.candidate.userId !== req.user.id)) {
    throw new ApiError(404, 'Không tìm thấy CV');
  }
  if (req.user.role === 'RECRUITER') {
    const applications = await prisma.application.findMany({
      where: { resumeId: resume.id, candidateId: resume.candidateId, resumePathSnapshot: resume.path,
        job: { companyId: req.recruiter.companyId, ...ordinaryJobWhere() } },
      select: resumeLineageSelect
    });
    if (!applications.some(application => matchingResumeLineage(application, resume))) {
      throw new ApiError(403, 'Bạn không có quyền tải CV này');
    }
  }
  await sendResumeAttachment(res, resume, () => new ApiError(404,
    dispositionTargets(resume.id) ? unavailableLabel : 'File CV không còn tồn tại'));
}));

router.get('/', privateNoStore, authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await discoverCandidates(req) });
}));

router.get('/me/completeness', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  const candidate = await prisma.candidate.findUnique({
    where: { userId: req.user.id },
    select: {
      headline: true,
      bio: true,
      desiredPosition: true,
      desiredSalary: true,
      desiredLocation: true,
      skills: { select: { skillId: true } },
      educations: { select: { id: true } },
      experiences: { select: { id: true } },
      projects: { select: { id: true } },
      resumes: { where: { archivedAt: null }, select: { id: true, isDefault: true } }
    }
  });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  res.json({ success: true, data: buildCompleteness(candidate) });
}));

router.post('/me/job-analysis/:jobId', authenticate, authorize('CANDIDATE'), denyLegacyFeature);

router.get('/me', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const profile = await prisma.candidate.findUnique({ where: { id: candidate.id }, select: dto.profile });
  res.json({ success: true, data: serializeOwnerProfile(profile) });
}));

router.patch('/me', authenticate, authorize('CANDIDATE'), validate(profileSchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const profile = await prisma.candidate.update({
    where: { id: candidate.id },
    data: req.body,
    select: dto.profile
  });
  res.json({ success: true, data: serializeOwnerProfile(profile) });
}));

router.put('/me/skills', authenticate, authorize('CANDIDATE'), validate(skillsSchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const { skillNames = [] } = req.body;
  const existingIds = [...new Set(req.body.skillIds)];
  const profile = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM candidates WHERE id = ${candidate.id} FOR UPDATE`;
    const skills = await transaction.skill.findMany({ where: { id: { in: existingIds } }, select: { id: true } });
    if (skills.length !== existingIds.length) throw new ApiError(400, 'Một hoặc nhiều kỹ năng không tồn tại');

    const named = await resolveSkillNames(transaction, skillNames);
    const ids = new Set([...existingIds, ...named.values()]);
    if (ids.size > maxSkillNames) throw new ApiError(400, 'Chỉ được lưu tối đa 100 kỹ năng.');
    await transaction.candidateSkill.deleteMany({ where: { candidateId: candidate.id } });
    if (ids.size) {
      await transaction.candidateSkill.createMany({
        data: [...ids].map((skillId) => ({ candidateId: candidate.id, skillId }))
      });
    }
    return transaction.candidate.findUnique({ where: { id: candidate.id }, select: dto.profile });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  res.json({ success: true, data: serializeOwnerProfile(profile) });
}));

async function candidateResource(req, model, id) {
  const candidate = await findCandidate(req.user.id);
  const item = await prisma[model].findFirst({ where: { id, candidateId: candidate.id }, select: { id: true } });
  if (!item) throw new ApiError(404, 'Không tìm thấy dữ liệu hồ sơ');
  return { candidate, item };
}

function registerCandidateResource(path, model, schema, select) {
  const updateSchema = z.object({
    body: schema.shape.body.partial().refine((body) => Object.keys(body).length > 0, 'Cần có ít nhất một trường để cập nhật'),
    params: z.object({ id: z.coerce.number().int().positive() }),
    query: z.object({})
  });
  router.get(`/me/${path}`, authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
    const candidate = await findCandidate(req.user.id);
    const items = await prisma[model].findMany({ where: { candidateId: candidate.id }, select, orderBy: { id: 'desc' } });
    res.json({ success: true, data: dto.serialize(items, select) });
  }));
  router.post(`/me/${path}`, authenticate, authorize('CANDIDATE'), validate(schema), asyncHandler(async (req, res) => {
    const candidate = await findCandidate(req.user.id);
    const resourceData = { ...req.body, candidateId: candidate.id };
    if (model === 'candidateExperience' && resourceData.isCurrent === undefined) resourceData.isCurrent = false;
    if (model === 'candidateProject' && resourceData.technologies === undefined) resourceData.technologies = [];
    const item = await prisma[model].create({ data: resourceData, select });
    res.status(201).json({ success: true, data: dto.serialize(item, select) });
  }));
  router.patch(`/me/${path}/:id`, authenticate, authorize('CANDIDATE'), validate(updateSchema), asyncHandler(async (req, res) => {
    const { item } = await candidateResource(req, model, req.params.id);
    const updated = await prisma[model].update({ where: { id: item.id }, data: req.body, select });
    res.json({ success: true, data: dto.serialize(updated, select) });
  }));
  router.delete(`/me/${path}/:id`, authenticate, authorize('CANDIDATE'), validate(resourceIdSchema), asyncHandler(async (req, res) => {
    const { item } = await candidateResource(req, model, req.params.id);
    await prisma[model].delete({ where: { id: item.id } });
    res.status(204).send();
  }));
}

registerCandidateResource('educations', 'candidateEducation', educationSchema, dto.education);
registerCandidateResource('experiences', 'candidateExperience', experienceSchema, dto.experience);
registerCandidateResource('projects', 'candidateProject', projectSchema, dto.project);
router.get('/me/resumes', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const items = await prisma.candidateResume.findMany({
    where: reusableResumes(candidate.id),
    select: dto.resume,
    orderBy: dto.resumeOrder
  });
  res.json({ success: true, data: dto.serialize(items, dto.resume) });
}));

router.get('/me/resumes/library', authenticate, authorize('CANDIDATE'), validate(resumeLibrarySchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const data = await resumeLibrary(prisma, candidate.id, req.query);
  res.set('Cache-Control', 'private, no-store');
  res.json({ success: true, data });
}));

for (const [action, lifecycle] of [['archive', 'ARCHIVED'], ['restore', 'ACTIVE']]) {
  router.patch(`/me/resumes/:id/${action}`, authenticate, authorize('CANDIDATE'), validate(resumeLifecycleSchema), asyncHandler(async (req, res) => {
    const candidate = await findCandidate(req.user.id);
    const data = await changeResumeLifecycle(prisma, candidate.id, req.params.id, lifecycle, req.body.expectedLifecycleVersion);
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, data });
  }));
}

router.post('/me/resumes/:id/import', authenticate, authorize('CANDIDATE'), denyLegacyFeature);
router.post('/me/resumes/:id/import/confirm', authenticate, authorize('CANDIDATE'), denyLegacyFeature);

router.post('/me/resumes', authenticate, authorize('CANDIDATE'), handleResumeUpload, asyncHandler(async (req, res) => {
  let ownedUpload;
  try {
    if (!req.file) throw new ApiError(400, 'Vui lòng chọn file CV');
    const extension = path.extname(req.file.originalname).toLowerCase();
    if (resumeExtensionForMimeType(req.file.mimetype) !== extension) {
      throw new ApiError(400, 'Mime type của CV không hợp lệ');
    }
    if (!hasValidSignature(req.file.buffer, extension)) {
      throw new ApiError(400, 'Nội dung file không đúng định dạng CV');
    }

    const safeFileName = normalizeResumeFileName(req.file.originalname);
    // Busboy substitutes malformed UTF-8 with U+FFFD before it hands off the filename.
    if (!safeFileName || req.file.originalname.includes('\ufffd')) throw new ApiError(400, invalidResumeFileName);
    const candidate = await findCandidate(req.user.id);
    const { isDefault } = resumeMetadataSchema.parse(req.body);
    const storageKey = storage.createKey(extension);
    if (await resumePathReferenced(prisma, storageKey)) throw new ApiError(409, 'Không thể cấp tên tệp CV. Vui lòng thử lại.');
    await storage.put(storage.namespaces.resumes, storageKey, req.file.buffer);
    ownedUpload = { candidateId: candidate.id, storageKey };
    const resume = await withResumeOwner(candidate.id, async (transaction) => {
      const existingCount = await activeResumeCount(transaction, candidate.id);
      if (existingCount >= ACTIVE_RESUME_LIMIT) {
        throw new ApiError(400, 'Mỗi tài khoản chỉ được lưu tối đa 10 CV đang dùng', {
          code: 'CV_ACTIVE_QUOTA_EXCEEDED', activeCount: existingCount, activeLimit: ACTIVE_RESUME_LIMIT
        });
      }
      const makeDefault = isDefault === 'true' || existingCount === 0;
      if (makeDefault) await clearActiveResumeDefault(transaction, candidate.id);
      const item = await transaction.candidateResume.create({
        data: {
          candidateId: candidate.id,
          fileName: safeFileName,
          path: storageKey,
          mimeType: req.file.mimetype,
          size: req.file.size,
          isDefault: makeDefault
        },
        select: dto.resume
      });
      if (makeDefault) return item;
      const defaultResumeId = await ensureActiveResumeDefault(transaction, candidate.id);
      return { ...item, isDefault: defaultResumeId === item.id };
    });
    res.status(201).json({ success: true, data: dto.serialize(resume, dto.resume) });
  } catch (error) {
    if (ownedUpload) {
      const { candidateId, storageKey } = ownedUpload;
      try {
        // Waiting on the same Candidate row fences the original transaction before checking the primary.
        const proof = await withResumeOwner(candidateId, async tx => {
          const resume = await tx.candidateResume.findFirst({ where: { candidateId, path: storageKey }, select: dto.resume });
          return resume ? { resume } : { unreferenced: !await resumePathReferenced(tx, storageKey) };
        });
        if (proof.resume) return res.status(201).json({ success: true, data: dto.serialize(proof.resume, dto.resume) });
        if (proof.unreferenced) await storage.removeManaged(storage.namespaces.resumes, storageKey);
      } catch (cleanupError) {
        // Ambiguous primary read or cleanup leaves the bytes available for reconciliation.
        console.error({ name: cleanupError.name, code: cleanupError.code, component: 'resume-upload-reconcile' });
      }
    }
    throw error;
  }
}));

router.patch('/me/resumes/:id', authenticate, authorize('CANDIDATE'), validate(z.object({
  body: z.object({ fileName: resumeFileNameSchema }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
})), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const updated = await withResumeOwner(candidate.id, async tx => {
    const item = await tx.candidateResume.findFirst({ where: { id: req.params.id, candidateId: candidate.id },
      select: { id: true, archivedAt: true } });
    if (!item) throw new ApiError(404, 'Không tìm thấy dữ liệu');
    assertActiveResume(item);
    return tx.candidateResume.update({ where: { id: item.id }, data: { fileName: req.body.fileName }, select: dto.resume });
  });
  res.json({ success: true, data: dto.serialize(updated, dto.resume) });
}));

router.delete('/me/resumes/:id', authenticate, authorize('CANDIDATE'), validate(resourceIdSchema), asyncHandler(async (req, res) => {
  const { candidate } = await candidateResource(req, 'candidateResume', req.params.id);
  const item = await withResumeOwner(candidate.id, async transaction => {
    const item = await transaction.candidateResume.findFirst({
      where: { id: req.params.id, candidateId: candidate.id },
      select: { id: true, path: true, archivedAt: true, isDefault: true }
    });
    if (!item) throw new ApiError(409, 'CV vừa được thay đổi bởi yêu cầu khác');
    if (dispositionTargets(item.id) || await resumeApplicationReferenced(transaction, item)) {
      throw new ApiError(409, 'CV đang được sử dụng trong hồ sơ ứng tuyển và không thể xóa', { code: 'CV_REFERENCED' });
    }
    assertActiveResume(item);
    await transaction.candidateResume.delete({ where: { id: item.id } });
    if (item.isDefault) await ensureActiveResumeDefault(transaction, candidate.id);
    return item;
  });
  try {
    if (!await resumePathReferenced(prisma, item.path)) await storage.removeManaged(storage.namespaces.resumes, item.path);
  } catch (error) {
    console.error({ name: error.name, code: error.code, component: 'resume-cleanup', resumeId: item.id });
  }
  res.status(204).send();
}));

router.patch('/me/resumes/:id/default', authenticate, authorize('CANDIDATE'), validate(resourceIdSchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const updated = await withResumeOwner(candidate.id, async transaction => {
    const item = await transaction.candidateResume.findFirst({ where: { id: req.params.id, candidateId: candidate.id },
      select: { id: true, archivedAt: true } });
    if (!item) throw new ApiError(404, 'Không tìm thấy dữ liệu');
    assertReusableResume(item);
    await clearActiveResumeDefault(transaction, candidate.id);
    return transaction.candidateResume.update({ where: { id: item.id }, data: { isDefault: true }, select: dto.resume });
  });
  res.json({ success: true, data: dto.serialize(updated, dto.resume) });
}));

router.get('/me/saved-jobs', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const items = await prisma.savedJob.findMany({ where: { candidateId: candidate.id }, select: dto.savedJob, orderBy: { createdAt: 'desc' } });
  res.json({ success: true, data: dto.serialize(items, dto.savedJob) });
}));

router.post('/me/saved-jobs/:jobId', authenticate, authorize('CANDIDATE'), validate(savedJobSchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  const job = await prisma.job.findUnique({ where: { id: req.params.jobId }, select: { id: true, status: true } });
  if (!canSaveJob(job)) throw new ApiError(404, 'Không tìm thấy việc làm');
  const item = await prisma.savedJob.upsert({
    where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
    update: {},
    create: { candidateId: candidate.id, jobId: job.id },
    select: dto.savedJobReceipt
  });
  res.status(201).json({ success: true, data: dto.serialize(item, dto.savedJobReceipt) });
}));

router.delete('/me/saved-jobs/:jobId', authenticate, authorize('CANDIDATE'), validate(savedJobSchema), asyncHandler(async (req, res) => {
  const candidate = await findCandidate(req.user.id);
  await prisma.savedJob.deleteMany({ where: { candidateId: candidate.id, jobId: req.params.jobId } });
  res.status(204).send();
}));

module.exports = router;
module.exports.hasValidSignature = hasValidSignature;
module.exports.canSaveJob = canSaveJob;
module.exports.httpUrl = httpUrl;
module.exports.buildCompleteness = buildCompleteness;
module.exports.invitationAvailability = invitationAvailability;
