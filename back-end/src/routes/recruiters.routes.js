const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate, authorize, requireActiveRecruiterCompany, requireVerifiedRecruiterCompany } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { privateNoStore, searchTalent, readTalentDetail, positiveInt } = require('../services/talentSearch.service');
const { listTalentSavedSearches, createTalentSavedSearch } = require('../services/talentSavedSearch.service');
const { z } = require('zod');
const { invitationId, createInvitation } = require('../services/talentInvitation.service');

const router = require('express').Router();
const recruiterAccess = [authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany];
const savedSearchSchema = z.object({
  body: z.strictObject({ name: z.string().trim().min(1).max(150), filters: z.unknown() }),
  params: z.object({}), query: z.object({})
});
const savedSearchIdSchema = z.object({ body: z.object({}), params: z.object({ id: positiveInt() }), query: z.object({}) });

router.get('/talent', privateNoStore, ...recruiterAccess, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await searchTalent(req) });
}));

router.get('/talent/searches', privateNoStore, ...recruiterAccess, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await listTalentSavedSearches(req) });
}));
router.post('/talent/searches', privateNoStore, ...recruiterAccess, validate(savedSearchSchema), asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await createTalentSavedSearch(req) });
}));
router.delete('/talent/searches/:id', privateNoStore, ...recruiterAccess, validate(savedSearchIdSchema), asyncHandler(async (req, res) => {
  const result = await prisma.recruiterSavedSearch.deleteMany({ where: { id: req.params.id, recruiterUserId: req.user.id } });
  if (!result.count) throw new ApiError(404, 'Không tìm thấy tìm kiếm đã lưu', { code: 'SAVED_SEARCH_NOT_FOUND' });
  res.json({ success: true });
}));

router.get('/talent/:candidateId', privateNoStore, ...recruiterAccess, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await readTalentDetail(req) });
}));

router.use(...recruiterAccess);

router.get('/stats', asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');

  const jobs = await prisma.job.findMany({
    where: { companyId: recruiter.companyId },
    select: { id: true, title: true, status: true, _count: { select: { applications: true } } },
    orderBy: { updatedAt: 'desc' }
  });
  const applications = await prisma.application.findMany({
    where: { job: { companyId: recruiter.companyId } },
    select: { status: true, appliedAt: true }
  });
  const byStatus = applications.reduce((result, application) => {
    result[application.status] = (result[application.status] || 0) + 1;
    return result;
  }, {});
  const byDay = applications.reduce((result, application) => {
    const date = application.appliedAt.toISOString().slice(0, 10);
    result[date] = (result[date] || 0) + 1;
    return result;
  }, {});
  const timeline = Object.entries(byDay).sort(([first], [second]) => first.localeCompare(second)).slice(-30).map(([date, count]) => ({ date, count }));

  res.json({
    success: true,
    data: {
      jobsByStatus: jobs.reduce((result, job) => {
        result[job.status] = (result[job.status] || 0) + 1;
        return result;
      }, {}),
      applicationsTotal: applications.length,
      applicationsByStatus: byStatus,
      applicationsByJob: jobs.map(({ id, title, _count }) => ({ id, title, count: _count.applications })),
      timeline
    }
  });
}));

const inviteSchema = z.object({
 body: z.object({ candidateId: invitationId, jobId: invitationId, message: z.string().trim().max(2000).optional() }),
 params: z.object({}), query: z.object({})
});
const funnelSchema = z.object({ body: z.object({}), params: z.object({ jobId: z.coerce.number().int().positive() }), query: z.object({}) });

router.post('/talent/invite', privateNoStore, validate(inviteSchema), asyncHandler(async (req, res) => {
  const invitation = await createInvitation(req);
  res.status(invitation.idempotent ? 200 : 201).json({ success: true, data: invitation });
}));

router.get('/funnel/:jobId', validate(funnelSchema), asyncHandler(async (req, res) => {
 const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
 const job = await prisma.job.findFirst({ where: { id: req.params.jobId, companyId: recruiter?.companyId } });
 if (!job) throw new ApiError(404, 'Không tìm thấy việc làm');
 const applications = await prisma.application.findMany({ where: { jobId: job.id }, select: { history: { select: { toStatus: true } } } });
 const hasStage = (stage) => applications.filter((item) => item.history.some((entry) => entry.toStatus === stage)).length;
 res.json({ success: true, data: { job: { id: job.id, title: job.title }, funnel: [{ stage: 'Lượt xem', value: await prisma.jobView.count({ where: { jobId: job.id } }) }, { stage: 'Nộp hồ sơ', value: applications.length }, { stage: 'Vào vòng trong', value: hasStage('SHORTLISTED') }, { stage: 'Phỏng vấn', value: hasStage('INTERVIEWING') }, { stage: 'Đề nghị nhận việc', value: hasStage('OFFERED') }] } });
}));

module.exports = router;
