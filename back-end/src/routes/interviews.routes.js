const { z } = require('zod');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const {
  authenticate,
  authorize,
  requireActiveRecruiterCompany,
  requireVerifiedRecruiterCompany,
  recruiterCompanyAccess,
  accessSessionUser
} = require('../middleware/auth');
const {
  FINAL_STATUSES, assertModeDetails, parseSchedule, notify,
  countActiveInterviews, moveApplicationToInterviewing, lockApplicationForInterviewMutation, claimInterview
} = require('../services/interview.service');
const { applicationHistoryInclude, assertApplicationStatusVersion } = require('../services/applicationState.service');
const dto = require('../utils/candidateDto');
const demo = require('../services/demoApplicationLocal.service');

const router = require('express').Router();
const statuses = ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED', 'DECLINED', 'CANCELLED', 'COMPLETED'];
const idParams = z.object({ id: z.coerce.number().int().positive() });
const scheduleFields = {
  scheduledStart: z.string().datetime({ offset: true }),
  scheduledEnd: z.string().datetime({ offset: true }),
  timezone: z.string().trim().min(1).max(100),
  mode: z.enum(['ONLINE', 'ONSITE']),
  location: z.string().trim().max(500).optional().nullable(),
  meetingUrl: z.string().trim().max(1000).optional().nullable(),
  candidateInstructions: z.string().trim().max(5000).optional().nullable(),
  recruiterNote: z.string().trim().max(5000).optional().nullable()
};
const createSchema = z.object({
  body: z.object({
    applicationId: z.coerce.number().int().positive(),
    requestKey: z.string().uuid(),
    expectedApplicationStatusVersion: z.number().int().min(0).max(2147483647).optional(),
    transitionReason: z.string().trim().max(2000).optional(),
    ...scheduleFields
  }),
  params: z.object({}),
  query: z.object({})
});
const updateSchema = z.object({ body: z.object({ expectedVersion: z.coerce.number().int().positive(), ...scheduleFields }), params: idParams, query: z.object({}) });
const actionSchema = z.object({ body: z.object({ expectedVersion: z.coerce.number().int().positive(), note: z.string().trim().max(5000).optional().nullable() }), params: idParams, query: z.object({}) });
const proposalSchema = z.object({ body: z.object({ expectedVersion: z.coerce.number().int().positive(), proposedStart: z.string().datetime({ offset: true }), proposedEnd: z.string().datetime({ offset: true }), timezone: z.string().trim().min(1).max(100), note: z.string().trim().max(5000).optional().nullable() }), params: idParams, query: z.object({}) });
const listSchema = z.object({ body: z.object({}), params: z.object({}), query: z.object({ status: z.enum(statuses).optional(), from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(), page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().min(1).max(50).default(20), sort: z.enum(['asc', 'desc']).default('asc') }) });
const emptyQuery = z.object({ body: z.object({}), params: idParams, query: z.object({}) });
const readCommitted = { isolationLevel: 'ReadCommitted' };

const include = {
  application: {
    omit: { resumePathSnapshot: true },
    include: {
      job: { include: { company: true } },
      candidate: { omit: { resumeUrl: true }, include: { user: { select: { id: true, fullName: true } } } }
    }
  },
  recruiter: { select: { id: true, fullName: true } }
};

function recruiterInterviewResponse(interview) {
  if (!interview?.application) return interview;
  const { resumePathSnapshot, candidate, ...application } = interview.application;
  if (candidate) {
    const { resumeUrl, ...profile } = candidate;
    application.candidate = demo.isDemoJob(application.job)
      ? { id: profile.id, user: { fullName: profile.user.fullName } }
      : profile;
  }
  return { ...interview, application, ...(demo.isDemoJob(application.job) && { isDemoInterview: true }) };
}

const candidateDetailSelect = {
  ...dto.interview,
  applicationId: true,
  application: { select: { candidateId: true, job: { select: {
    ...dto.interview.application.select.job.select, id: true, companyId: true, moderationNote: true
  } } } }
};

function candidateInterviewResponse(interview) {
  return { ...dto.serialize(interview, dto.interview),
    ...(demo.isDemoJob(interview.application.job) && { isDemoInterview: true }) };
}
const candidateActionSelect = {
  id: true, status: true, round: true, applicationId: true, recruiterUserId: true,
  application: { select: { candidateId: true, candidate: { select: { user: { select: { fullName: true } } } } } }
};

async function requireInterviewRecruiter(req, res, next) {
  if (await demo.approvedCompany(prisma, req.recruiter?.companyId, req.user.id)) return next();
  return requireVerifiedRecruiterCompany(req, res, next);
}

async function recruiterIdentity(userId) {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng.');
  return recruiter;
}

async function transactionalRecruiterIdentity(transaction, userId, scopedDemo = false) {
  const recruiter = await transaction.recruiter.findUnique({
    where: { userId },
    select: {
      id: true,
      companyId: true,
      company: { select: { status: true, verificationStatus: true, verificationVersion: true } }
    }
  });
  if (scopedDemo && recruiter && await demo.approvedCompany(transaction, recruiter.companyId, userId)) return recruiter;
  const access = recruiterCompanyAccess(recruiter?.company, true);
  if (access.reason === 'SUSPENDED') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ hoạt động');
  if (!access.allowed) {
    throw new ApiError(403, 'Doanh nghiệp phải được xác minh trước khi thực hiện thao tác này', {
      code: 'COMPANY_VERIFICATION_REQUIRED',
      verificationStatus: access.verificationStatus
    });
  }
  return recruiter;
}

async function recruiterInterview(userId, id) {
  const recruiter = await recruiterIdentity(userId);
  const interview = await prisma.interview.findUnique({ where: { id }, include });
  if (!interview || interview.application.job.companyId !== recruiter.companyId) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
  await demo.applicationAccess(prisma, interview.applicationId, userId, 'RECRUITER');
  return interview;
}

async function candidateInterview(userId, id, select) {
  const candidate = await prisma.candidate.findUnique({ where: { userId }, select: { id: true } });
  const interview = candidate && await prisma.interview.findUnique({
    where: { id, application: { candidateId: candidate.id } }, select
  });
  if (!interview || interview.application.candidateId !== candidate.id) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
  await demo.applicationAccess(prisma, interview.applicationId, userId, 'CANDIDATE');
  return interview;
}

async function lockInterviewScope(tx, req, applicationId, write) {
  const { id: userId, tokenVersion } = req.user;
  const { id: sid } = req.authSession;
  const [user] = await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR SHARE`;
  const [session] = await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${sid} FOR SHARE`;
  const actor = user && session && await accessSessionUser({ sid, userId, tokenVersion }, tx);
  if (!actor) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
  if (actor.user.role !== 'RECRUITER') throw new ApiError(403, 'Bạn không có quyền thực hiện thao tác này');

  const hint = await tx.recruiter.findUnique({ where: { userId }, select: { companyId: true } });
  if (!hint) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng.');
  const { companyId } = hint;
  const [company] = await tx.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR SHARE`;
  const [membership] = await tx.$queryRaw`
    SELECT id FROM recruiters WHERE user_id = ${userId} AND company_id = ${companyId} FOR SHARE NOWAIT`;
  if (!company || !membership) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển.');

  const appHint = await tx.application.findUnique({ where: { id: applicationId },
    select: { jobId: true, job: { select: { companyId: true } } } });
  if (appHint?.job.companyId !== companyId) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển.');
  const [job] = await tx.$queryRaw`
    SELECT id FROM jobs WHERE id = ${appHint.jobId} AND company_id = ${companyId} FOR SHARE NOWAIT`;
  if (!job) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển.');
  const [locked] = write
    ? await tx.$queryRaw`SELECT id FROM applications WHERE id = ${applicationId} FOR UPDATE`
    : await tx.$queryRaw`SELECT id FROM applications WHERE id = ${applicationId} FOR SHARE`;
  const application = locked && await tx.application.findUnique({
    where: { id: applicationId },
    include: { job: true, candidate: { select: { userId: true } }, ...(write && { history: applicationHistoryInclude }) }
  });
  if (!application || application.jobId !== appHint.jobId || application.job.companyId !== companyId) {
    throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển.');
  }
  const access = await demo.applicationAccess(tx, application.id, userId, 'RECRUITER');
  const recruiter = await transactionalRecruiterIdentity(tx, userId, access.demo);
  if (recruiter.companyId !== companyId) throw demo.unavailable();
  return { application, access };
}

async function rejectReplay(tx, req, applicationId, recoveryOnly) {
  const existing = await tx.interview.findUnique({ where: { requestKey: req.body.requestKey },
    select: { id: true, applicationId: true, recruiterUserId: true } });
  if (!existing && !recoveryOnly) return;
  if (existing?.applicationId === applicationId && existing.recruiterUserId === req.user.id) {
    // Mutable Interview fields cannot attest the original intent, including its transition reason.
    throw new ApiError(409, 'Đã có lịch gắn với lần gửi này. Hãy kiểm tra lịch hiện tại.', {
      code: 'INTERVIEW_CREATE_REPLAY_CONFLICT', interviewId: existing.id
    });
  }
  throw new ApiError(409, 'Khóa yêu cầu đã được sử dụng.', { code: 'INTERVIEW_CREATE_KEY_CONFLICT' });
}

router.post('/recruiter', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(createSchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  let duplicate;
  const attempt = recoveryOnly => prisma.$transaction(async tx => {
    const { application, access } = await lockInterviewScope(tx, req, req.body.applicationId, !recoveryOnly);
    const schedule = access.demo ? demo.demoSchedule(req.body) : req.body;
    await rejectReplay(tx, req, application.id, recoveryOnly);
    assertApplicationStatusVersion(application, req.body.expectedApplicationStatusVersion);
    assertModeDetails(schedule);
    const { start, end } = parseSchedule(schedule);
    // Notification has a User FK. Avoid waiting in reverse order against owner-first flows.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${application.candidate.userId} FOR SHARE NOWAIT`;
    const activeInterviewCount = application.status === 'INTERVIEWING' ? undefined : await countActiveInterviews(tx, application.id);
    await moveApplicationToInterviewing(tx, application, {
      actorUserId: req.user.id,
      reason: schedule.transitionReason,
      activeInterviewCount
    });
    const latest = await tx.interview.findFirst({ where: { applicationId: application.id }, orderBy: { round: 'desc' }, select: { round: true } });
    let created;
    try {
      created = await tx.interview.create({ data: {
        applicationId: application.id, recruiterUserId: req.user.id, round: (latest?.round || 0) + 1,
        scheduledStart: start, scheduledEnd: end, timezone: schedule.timezone, mode: schedule.mode,
        location: schedule.mode === 'ONSITE' ? schedule.location : null,
        meetingUrl: schedule.mode === 'ONLINE' ? schedule.meetingUrl : null,
        candidateInstructions: schedule.candidateInstructions, recruiterNote: schedule.recruiterNote,
        requestKey: req.body.requestKey
      } });
    } catch (error) {
      if (error?.code === 'P2002') duplicate = error;
      throw error;
    }
    await notify(tx, { userId: application.candidate.userId, type: 'INTERVIEW_SCHEDULED', title: access.demo ? demo.demoTitle('Bạn có lịch phỏng vấn mới') : 'Bạn có lịch phỏng vấn mới', content: `Vòng ${created.round} cho vị trí ${application.job.title} đang chờ bạn phản hồi.`, role: 'CANDIDATE', interviewId: created.id });
    return tx.interview.findUnique({ where: { id: created.id }, include });
  }, readCommitted);

  try {
    const interview = await attempt(false);
    res.status(201).json({ success: true, data: recruiterInterviewResponse(interview) });
  } catch (error) {
    if (error === duplicate) {
      // P2002 from INSERT rolled the create back. Only re-read, with fresh authority.
      await attempt(true);
      return;
    }
    if (error?.code === 'P2010' && ['1205', '1213', '3572'].includes(String(error.meta?.code))) {
      throw new ApiError(409, 'Hồ sơ đang được cập nhật. Vui lòng thử lại lần gửi này.', {
        code: 'INTERVIEW_CREATE_BUSY'
      });
    }
    throw error;
  }
}));

router.get('/recruiter', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(listSchema), asyncHandler(async (req, res) => {
  const { status, from, to, page, limit, sort } = req.query;
  const where = { application: await demo.recruiterApplicationWhere(prisma, req.recruiter, req.user.id), ...(status ? { status } : {}), ...((from || to) ? { scheduledStart: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) } } : {}) };
  const [items, total] = await prisma.$transaction([prisma.interview.findMany({ where, include, orderBy: { scheduledStart: sort }, skip: (page - 1) * limit, take: limit }), prisma.interview.count({ where })]);
  res.json({ success: true, data: { items: items.map(recruiterInterviewResponse),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/recruiter/:id', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(emptyQuery), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const data = await prisma.$transaction(async tx => {
    const where = { id: req.params.id };
    const hint = await tx.interview.findUnique({ where, select: { applicationId: true } });
    const missing = () => new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    if (!hint) throw missing();
    await lockInterviewScope(tx, req, hint.applicationId, false).catch(error => {
      throw error.statusCode === 404 ? missing() : error;
    });
    const current = await tx.interview.findUnique({ where, include });
    if (!current || current.applicationId !== hint.applicationId) throw missing();
    return current;
  }, readCommitted);
  res.json({ success: true, data: recruiterInterviewResponse(data) });
}));

router.patch('/recruiter/:id', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(updateSchema), asyncHandler(async (req, res) => {
  const interview = await recruiterInterview(req.user.id, req.params.id);
  const updated = await prisma.$transaction(async (transaction) => {
    const currentApplication = await lockApplicationForInterviewMutation(transaction, interview.applicationId);
    const access = await demo.applicationAccess(transaction, interview.applicationId, req.user.id, 'RECRUITER');
    const currentRecruiter = await transactionalRecruiterIdentity(transaction, req.user.id, access.demo);
    if (currentApplication.job.companyId !== currentRecruiter.companyId) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    const schedule = access.demo ? demo.demoSchedule(req.body) : req.body;
    assertModeDetails(schedule);
    const { start, end } = parseSchedule(schedule);
    const result = await claimInterview(transaction, interview, { expectedVersion: req.body.expectedVersion, update: { scheduledStart: start, scheduledEnd: end, timezone: schedule.timezone, mode: schedule.mode, location: schedule.mode === 'ONSITE' ? schedule.location : null, meetingUrl: schedule.mode === 'ONLINE' ? schedule.meetingUrl : null, candidateInstructions: schedule.candidateInstructions, recruiterNote: schedule.recruiterNote, candidateResponseNote: null, proposedStart: null, proposedEnd: null, status: 'PENDING_RESPONSE' } }, ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED']);
    await notify(transaction, { userId: interview.application.candidate.userId, type: 'INTERVIEW_RESCHEDULED', title: access.demo ? demo.demoTitle('Lịch phỏng vấn đã được cập nhật') : 'Lịch phỏng vấn đã được cập nhật', content: `Lịch vòng ${interview.round} cho vị trí ${interview.application.job.title} đã thay đổi và đang chờ phản hồi.`, role: 'CANDIDATE', interviewId: interview.id });
    return transaction.interview.findUnique({ where: { id: result.id }, include });
  });
  res.json({ success: true, data: recruiterInterviewResponse(updated) });
}));

router.post('/recruiter/:id/cancel', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(actionSchema), asyncHandler(async (req, res) => {
  const interview = await recruiterInterview(req.user.id, req.params.id);
  const updated = await prisma.$transaction(async (transaction) => {
    const currentApplication = await lockApplicationForInterviewMutation(transaction, interview.applicationId, { allowResolutionOutsideInterviewing: true });
    const access = await demo.applicationAccess(transaction, interview.applicationId, req.user.id, 'RECRUITER');
    const currentRecruiter = await transactionalRecruiterIdentity(transaction, req.user.id, access.demo);
    if (currentApplication.job.companyId !== currentRecruiter.companyId) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    const result = await claimInterview(transaction, interview, { expectedVersion: req.body.expectedVersion, update: { status: 'CANCELLED', recruiterNote: access.demo ? null : req.body.note || interview.recruiterNote } }, ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED']);
    await notify(transaction, { userId: interview.application.candidate.userId, type: 'INTERVIEW_CANCELLED', title: access.demo ? demo.demoTitle('Lịch phỏng vấn đã hủy') : 'Lịch phỏng vấn đã hủy', content: (!access.demo && req.body.note) || `Lịch vòng ${interview.round} cho vị trí ${interview.application.job.title} đã được hủy.`, role: 'CANDIDATE', interviewId: interview.id });
    return transaction.interview.findUnique({ where: { id: result.id }, include });
  });
  res.json({ success: true, data: recruiterInterviewResponse(updated) });
}));

router.post('/recruiter/:id/complete', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireInterviewRecruiter, validate(actionSchema), asyncHandler(async (req, res) => {
  const interview = await recruiterInterview(req.user.id, req.params.id);
  if (interview.scheduledEnd > new Date()) throw new ApiError(409, 'Chỉ có thể hoàn thành sau khi lịch phỏng vấn kết thúc.');
  const updated = await prisma.$transaction(async (transaction) => {
    const currentApplication = await lockApplicationForInterviewMutation(transaction, interview.applicationId, { allowResolutionOutsideInterviewing: true });
    const access = await demo.applicationAccess(transaction, interview.applicationId, req.user.id, 'RECRUITER');
    const currentRecruiter = await transactionalRecruiterIdentity(transaction, req.user.id, access.demo);
    if (currentApplication.job.companyId !== currentRecruiter.companyId) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    const result = await claimInterview(transaction, interview, { expectedVersion: req.body.expectedVersion, update: { status: 'COMPLETED', recruiterNote: access.demo ? null : req.body.note || interview.recruiterNote } }, ['CONFIRMED']);
    return transaction.interview.findUnique({ where: { id: result.id }, include });
  });
  res.json({ success: true, data: recruiterInterviewResponse(updated) });
}));

router.get('/candidate', authenticate, authorize('CANDIDATE'), validate(listSchema), asyncHandler(async (req, res) => {
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id }, select: { id: true } });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc.');
  const { status, from, to, page, limit, sort } = req.query;
  const where = { application: { candidateId: candidate.id, ...await demo.candidateApplicationWhere(prisma, req.user.id) }, ...(status ? { status } : {}), ...((from || to) ? { scheduledStart: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) } } : {}) };
  const [raw, total] = await prisma.$transaction([prisma.interview.findMany({ where, select: candidateDetailSelect, orderBy: { scheduledStart: sort }, skip: (page - 1) * limit, take: limit }), prisma.interview.count({ where })]);
  res.json({ success: true, data: { items: raw.map(candidateInterviewResponse), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/candidate/:id', authenticate, authorize('CANDIDATE'), validate(emptyQuery), asyncHandler(async (req, res) => {
  const interview = await candidateInterview(req.user.id, req.params.id, candidateDetailSelect);
  res.json({ success: true, data: candidateInterviewResponse(interview) });
}));

async function candidateAction(req, res, targetStatus, allowedStatuses, notification) {
  const interview = await candidateInterview(req.user.id, req.params.id, candidateActionSelect);
  const updated = await prisma.$transaction(async (transaction) => {
    const currentApplication = await lockApplicationForInterviewMutation(transaction, interview.applicationId, {
      allowResolutionOutsideInterviewing: FINAL_STATUSES.has(targetStatus)
    });
    const candidate = await transaction.candidate.findUnique({ where: { userId: req.user.id }, select: { id: true } });
    if (!candidate || currentApplication.candidateId !== candidate.id) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    const access = await demo.applicationAccess(transaction, interview.applicationId, req.user.id, 'CANDIDATE');
    if (access.demo && interview.recruiterUserId !== access.recruiterUserId) throw demo.unavailable();
    const result = await claimInterview(transaction, interview, { expectedVersion: req.body.expectedVersion, update: { status: targetStatus, candidateResponseNote: access.demo ? null : req.body.note || null } }, allowedStatuses);
    await notify(transaction, { userId: interview.recruiterUserId, type: notification.type, title: access.demo ? demo.demoTitle(notification.title) : notification.title, content: `${access.demo ? 'Người tìm việc trình diễn' : interview.application.candidate.user.fullName}: ${notification.content}`, role: 'RECRUITER', interviewId: interview.id });
    return transaction.interview.findUnique({ where: { id: result.id }, select: candidateDetailSelect });
  });
  res.json({ success: true, data: candidateInterviewResponse(updated) });
}

router.post('/candidate/:id/confirm', authenticate, authorize('CANDIDATE'), validate(actionSchema), asyncHandler((req, res) => candidateAction(req, res, 'CONFIRMED', ['PENDING_RESPONSE'], { type: 'INTERVIEW_CONFIRMED', title: 'Người được mời xác nhận phỏng vấn', content: 'đã xác nhận tham gia phỏng vấn.' })));
router.post('/candidate/:id/decline', authenticate, authorize('CANDIDATE'), validate(actionSchema), asyncHandler((req, res) => candidateAction(req, res, 'DECLINED', ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED'], { type: 'INTERVIEW_DECLINED', title: 'Người được mời từ chối phỏng vấn', content: 'đã từ chối lịch phỏng vấn.' })));

router.post('/candidate/:id/reschedule', authenticate, authorize('CANDIDATE'), validate(proposalSchema), asyncHandler(async (req, res) => {
  const interview = await candidateInterview(req.user.id, req.params.id, candidateActionSelect);
  const { start, end } = parseSchedule({ scheduledStart: req.body.proposedStart, scheduledEnd: req.body.proposedEnd, timezone: req.body.timezone });
  const updated = await prisma.$transaction(async (transaction) => {
    const currentApplication = await lockApplicationForInterviewMutation(transaction, interview.applicationId);
    const candidate = await transaction.candidate.findUnique({ where: { userId: req.user.id }, select: { id: true } });
    if (!candidate || currentApplication.candidateId !== candidate.id) throw new ApiError(404, 'Không tìm thấy lịch phỏng vấn.');
    const access = await demo.applicationAccess(transaction, interview.applicationId, req.user.id, 'CANDIDATE');
    if (access.demo && interview.recruiterUserId !== access.recruiterUserId) throw demo.unavailable();
    const result = await claimInterview(transaction, interview, { expectedVersion: req.body.expectedVersion, update: { status: 'RESCHEDULE_REQUESTED', proposedStart: start, proposedEnd: end, candidateResponseNote: access.demo ? null : req.body.note || null } }, ['PENDING_RESPONSE', 'CONFIRMED']);
    await notify(transaction, { userId: interview.recruiterUserId, type: 'INTERVIEW_RESCHEDULE_REQUESTED', title: access.demo ? demo.demoTitle('Người được mời đề xuất đổi lịch') : 'Người được mời đề xuất đổi lịch', content: `${access.demo ? 'Người tìm việc trình diễn' : interview.application.candidate.user.fullName} đã đề xuất thời gian khác cho vòng ${interview.round}.`, role: 'RECRUITER', interviewId: interview.id });
    return transaction.interview.findUnique({ where: { id: result.id }, select: candidateDetailSelect });
  });
  res.json({ success: true, data: candidateInterviewResponse(updated) });
}));

module.exports = router;
