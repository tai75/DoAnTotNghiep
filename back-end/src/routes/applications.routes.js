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
const config = require('../config/env');
const { calculateMatchScore, buildRuleExplanation } = require('../services/matching.service');
const { sendEmail } = require('../services/mail.service');
const { applicationStatusLabel, applicationStatusNotificationContent } = require('../services/applicationStatusLabel.service');
const {
  TERMINAL_STATUSES,
  APPLICATION_TRANSITION_OPERATIONS,
  applicationHistoryInclude,
  applicationHistoryState,
  assertApplicationStatusVersion,
  currentWithdrawalEventId,
  decideApplicationReapply,
  assertExpectedStatus,
  applyApplicationTransition,
  recordApplicationStatusAudit
} = require('../services/applicationState.service');
const {
  ACTIVE_INTERVIEW_STATUSES,
  cancelActiveInterviewsForTerminalApplication
} = require('../services/interview.service');
const storage = require('../storage/localStorage');
const { setPrivateInlinePdfHeaders } = require('../storage/httpHeaders');
const { MAX_PREVIEW_BYTES, hasValidSignature, readFileWithinLimit } = require('../services/resumeFile.service');
const { assertReusableResume, matchingResumeLineage, resumeFileSelect, resumeLineageSelect,
  sendResumeAttachment, dispositionTargets, availableResumeFile } = require('../services/resumeWrites');
const { lockTalentCandidate, talentWriteTransaction } = require('../services/talentInvitation.service');
const { publicJobEligibility } = require('../services/publicJobEligibility.service');
const demo = require('../services/demoApplicationLocal.service');
const dto = require('../utils/candidateDto');
const { currentLineage, unavailableLabel } = require('../services/legacyResumeDisposition');
const legacyPolicy = config.legacyResumeDisposition;

const PDF_MIME_TYPE = 'application/pdf';
const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const recruiterApplicationFields = {
  ...dto.applicationReceipt, candidateId: true, coverLetter: true, updatedAt: true,
  resume: { select: { ...dto.resume, candidateId: true, updatedAt: true } },
  candidate: { select: {
    id: true, userId: true, headline: true, bio: true, location: true, yearsExperience: true, education: true,
    desiredPosition: true, desiredSalary: true, desiredLocation: true, desiredEmploymentType: true,
    isSearchable: true, createdAt: true, updatedAt: true,
    user: { select: { id: true, fullName: true, email: true, phone: true } },
    skills: { include: { skill: true } }, educations: true, experiences: true, projects: true
  } },
  job: true, history: { orderBy: { createdAt: 'asc' } }, matchScore: true,
  answers: { include: { question: true } },
  notes: { include: { author: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'asc' } }
};

const applicationStatusSchema = z.enum(['APPLIED', 'REVIEWING', 'SHORTLISTED', 'INTERVIEWING', 'OFFERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']);
const statusVersionSchema = z.number().int().min(0).max(2147483647);
const readCommitted = { isolationLevel: 'ReadCommitted' };
const repeatableRead = { isolationLevel: 'RepeatableRead' };

const applySchema = z.object({
  body: z.object({
    coverLetter: z.string().max(5000).optional(),
    resumeId: z.number().int().positive().optional(),
    answers: z.array(z.object({
      questionId: z.coerce.number().int().positive(),
      answer: z.union([z.string(), z.number(), z.boolean()]).transform(String)
    })).default([])
  }),
  params: z.object({ jobId: z.coerce.number().int().positive() }),
  query: z.object({})
});

const statusSchema = z.object({
  body: z.object({
    status: z.enum(['REVIEWING', 'SHORTLISTED', 'INTERVIEWING', 'OFFERED', 'ACCEPTED', 'REJECTED']),
    note: z.string().max(2000).optional(),
    expectedStatus: applicationStatusSchema,
    expectedStatusVersion: statusVersionSchema.optional()
  }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const idSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const resumePreviewSchema = z.object({
  body: z.object({}),
  params: z.object({ applicationId: z.coerce.number().int().positive() }),
  query: z.object({})
});

const withdrawSchema = z.object({
  body: z.object({
    expectedStatus: applicationStatusSchema,
    expectedStatusVersion: statusVersionSchema.optional()
  }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const reapplySchema = z.object({
  body: z.object({ withdrawalEventId: statusVersionSchema.positive() }).strict(),
  params: z.object({ id: z.coerce.number().int().positive().max(2147483647) }),
  query: z.object({}).strict()
});

const recruiterListSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    jobId: z.coerce.number().int().positive().optional(),
    status: z.enum(['APPLIED', 'REVIEWING', 'SHORTLISTED', 'INTERVIEWING', 'OFFERED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']).optional(),
    minScore: z.coerce.number().min(0).max(100).optional(),
    sort: z.enum(['newest', 'score']).default('newest'),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  })
});

const bulkRejectSchema = z.object({
  body: z.object({
    applicationIds: z.array(z.coerce.number().int().positive()).min(1).max(100),
    expectedStatuses: z.record(applicationStatusSchema),
    expectedStatusVersions: z.record(statusVersionSchema).optional(),
    message: z.string().max(2000).optional()
  }).superRefine((body, context) => {
    for (const applicationId of body.applicationIds) {
      if (!Object.prototype.hasOwnProperty.call(body.expectedStatuses, String(applicationId))) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['expectedStatuses', String(applicationId)], message: 'expectedStatus is required' });
      }
    }
  }),
  params: z.object({}), query: z.object({})
});
const noteSchema = z.object({
  body: z.object({ content: z.string().trim().min(1).max(5000) }),
  params: z.object({ id: z.coerce.number().int().positive() }), query: z.object({})
});
const noteIdSchema = z.object({
  body: z.object({}), params: z.object({ id: z.coerce.number().int().positive(), noteId: z.coerce.number().int().positive() }), query: z.object({})
});

const router = require('express').Router();

async function requireApplicationRecruiter(req, res, next) {
  if (req.user.role === 'RECRUITER' &&
      await demo.approvedCompany(prisma, req.recruiter?.companyId, req.user.id)) return next();
  return requireVerifiedRecruiterCompany(req, res, next);
}


async function lockApplication(transaction, applicationId, include) {
  await transaction.$queryRaw`SELECT id FROM applications WHERE id = ${applicationId} FOR UPDATE`;
  return transaction.application.findUnique({
    where: { id: applicationId }, include: { ...include, history: applicationHistoryInclude }
  });
}

async function requireTransactionalRecruiter(transaction, userId, scopedDemo = false) {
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

async function countActiveInterviews(transaction, applicationId) {
  return transaction.interview.count({
    where: { applicationId, status: { in: ACTIVE_INTERVIEW_STATUSES } }
  });
}

function candidateSafeHistoryNote(transition, note) {
  return transition.decision.correction
    ? 'Nhà tuyển dụng đã điều chỉnh trạng thái hồ sơ.'
    : note;
}

function withLineageFields(fields, candidate = false) {
  const job = candidate ? { select: { ...fields.job.select, companyId: true, moderationNote: true } } : fields.job;
  const history = { ...fields.history, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] };
  if (!legacyPolicy && !candidate) return { ...fields, history };
  return { ...fields, job, history, ...resumeLineageSelect,
    resume: { select: { ...fields.resume.select, ...resumeFileSelect, ...(candidate && { archivedAt: true }) } } };
}

function serializeApplicationForViewer(application, fields, candidate) {
  const result = dto.serialize(application, fields);
  if (!demo.isDemoJob(application.job)) return result;

  result.isDemoApplication = true;
  if (!candidate && result.candidate) {
    result.candidate = { id: result.candidate.id, user: { fullName: result.candidate.user.fullName },
      skills: [], educations: [], experiences: [], projects: [] };
  }
  return result;
}

function applicationForViewer(application, isCandidate) {
  return serializeApplicationForViewer(application, isCandidate ? dto.applicationDetail : recruiterApplicationFields, isCandidate);
}

async function applicationWithResumeAvailability(application, fields, candidate = false) {
  const result = serializeApplicationForViewer(application, fields, candidate);
  if (legacyPolicy?.applicationIds.includes(application.id) && matchingResumeLineage(application) &&
    legacyPolicy.matchesReference(application.resumePathSnapshot) && await prisma.$transaction(tx =>
      currentLineage(tx, legacyPolicy, application.resume), { isolationLevel: 'RepeatableRead' })) {
    result.resume.availability = 'UNAVAILABLE';
  }
  result.statusVersion = applicationHistoryState(application).statusVersion;
  if (candidate) result.reapply = candidateReapplyState(application);
  return result;
}

function candidateReapplyState(application) {
  if (application.status !== 'WITHDRAWN') return null;
  const withdrawalEventId = currentWithdrawalEventId(application);
  const { job, resume, resumeId, resumePathSnapshot } = application;
  let blockedReason = null;
  if (!withdrawalEventId) blockedReason = 'APPLICATION_HISTORY_UNAVAILABLE';
  else if (job?.status !== 'PUBLISHED' || job.company?.status !== 'ACTIVE' ||
      (job.deadline != null && new Date(job.deadline).getTime() < Date.now())) blockedReason = 'JOB_NOT_AVAILABLE';
  else if (resumeId == null && resumePathSnapshot == null) {
    if (job.requiresCv !== false) blockedReason = 'RESUME_REQUIRED';
  } else if (!matchingResumeLineage(application) || dispositionTargets(resumeId)) blockedReason = 'CV_FILE_UNAVAILABLE';
  else if (resume.archivedAt != null) blockedReason = 'CV_NOT_ACTIVE';
  return { withdrawalEventId, blockedReason };
}

async function sendStatusEmailBestEffort({ applicationId, email, jobTitle, status }) {
  if (!email) return;
  try {
    await sendEmail({
      to: email,
      subject: `Cập nhật đơn ứng tuyển: ${jobTitle}`,
      text: `Đơn ứng tuyển của bạn đã chuyển sang trạng thái ${applicationStatusLabel(status)}. Xem chi tiết tại ${config.frontendUrl}/my-jobs?tab=applied`
    });
  } catch (error) {
    console.warn('[application-status-email] delivery failed after commit', {
      applicationId,
      status,
      errorName: error?.name || 'Error'
    });
  }
}

const applicationJobUnavailable = () => new ApiError(404, 'Việc làm không tồn tại hoặc đã hết hạn');
const reapplyJobUnavailable = () => new ApiError(404, 'Tin tuyển dụng không còn nhận hồ sơ.', { code: 'JOB_NOT_AVAILABLE' });

async function readEligibleApplicationJob(database, scope, userId, unavailable = applicationJobUnavailable) {
  const where = demo.enabled()
    ? { OR: [{ AND: [publicJobEligibility(), demo.ordinaryJobWhere()] }, demo.eligibleDemoJobWhere()] }
    : { AND: [publicJobEligibility(), demo.ordinaryJobWhere()] };
  const job = await database.job.findFirst({
    where: { ...scope, ...where },
    include: { skills: { include: { skill: true } }, screeningQuestions: { orderBy: { id: 'asc' } } }
  });
  if (!job) throw unavailable();
  const demoRecruiter = demo.isDemoJob(job) ? await demo.demoJobAccess(database, userId, job) : null;
  return { job, demoRecruiter };
}

async function lockApplicationJob(transaction, jobId, companyId, unavailable = applicationJobUnavailable) {
  // Candidate is already locked. Keep Company before Job, as in invitation writes.
  const companies = await transaction.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR SHARE`;
  if (!companies.length) throw unavailable();
  const jobs = await transaction.$queryRaw`SELECT id FROM jobs WHERE id = ${jobId} AND company_id = ${companyId} FOR SHARE`;
  if (!jobs.length) throw unavailable();
}

function validateApplicationJobInputs(job, resumeId, answersByQuestion) {
  if (job.requiresCv !== false && resumeId === undefined) {
    throw new ApiError(400, 'Vui lòng chọn CV để ứng tuyển', { code: 'RESUME_REQUIRED' });
  }
  const questionIds = new Set(job.screeningQuestions.map((question) => question.id));
  if ([...answersByQuestion.keys()].some((questionId) => !questionIds.has(questionId))) throw new ApiError(400, 'Câu trả lời không thuộc về việc làm này');
  for (const question of job.screeningQuestions) {
    const answer = answersByQuestion.get(question.id);
    if (question.isRequired && !answer) throw new ApiError(400, `Vui lòng trả lời: ${question.question}`);
    if (!answer) continue;
    if (question.type === 'YES_NO' && !['true', 'false', 'yes', 'no', 'Có', 'Không'].includes(answer)) throw new ApiError(400, `Câu trả lời không hợp lệ: ${question.question}`);
    if (question.type === 'NUMBER' && !Number.isFinite(Number(answer))) throw new ApiError(400, `Câu trả lời phải là số: ${question.question}`);
    if (question.type === 'TEXT' && answer.length > 5000) throw new ApiError(400, `Câu trả lời quá dài: ${question.question}`);
    if (question.type === 'SINGLE_CHOICE' && (!Array.isArray(question.options) || !question.options.map(String).includes(answer))) throw new ApiError(400, `Lựa chọn không hợp lệ: ${question.question}`);
  }
}

router.post('/jobs/:jobId', authenticate, authorize('CANDIDATE'), validate(applySchema), asyncHandler(async (req, res) => {
  const { jobId } = req.params;
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id }, include: { skills: { include: { skill: true } } } });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  const { job: precheckJob } = await readEligibleApplicationJob(prisma, { id: jobId }, req.user.id);
  const existing = await prisma.application.findUnique({ where: { candidateId_jobId: { candidateId: candidate.id, jobId } } });
  if (existing) throw new ApiError(409, 'Bạn đã ứng tuyển vào việc làm này');
  const answersByQuestion = new Map(req.body.answers.map((item) => [item.questionId, item.answer.trim()]));
  validateApplicationJobInputs(precheckJob, req.body.resumeId, answersByQuestion);
  const application = await talentWriteTransaction(async (transaction) => {
    if (!await lockTalentCandidate(transaction, candidate.id)) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
    if (demo.isDemoJob(precheckJob)) {
      const { id: userId, tokenVersion } = req.user;
      const { id: sid } = req.authSession;
      const [userRow] = await transaction.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR SHARE`;
      const [sessionRow] = await transaction.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${sid} FOR SHARE`;
      const actor = userRow && sessionRow && await accessSessionUser({ sid, userId, tokenVersion }, transaction);
      if (!actor || actor.user.role !== 'CANDIDATE') throw demo.unavailable();
    }
    const { companyId } = precheckJob;
    await lockApplicationJob(transaction, jobId, companyId);
    const { job, demoRecruiter } = await readEligibleApplicationJob(transaction, { id: jobId, companyId }, req.user.id);
    const duplicate = await transaction.application.findUnique({
      where: { candidateId_jobId: { candidateId: candidate.id, jobId } }, select: { id: true }
    });
    if (duplicate) throw new ApiError(409, 'Bạn đã ứng tuyển vào việc làm này');
    validateApplicationJobInputs(job, req.body.resumeId, answersByQuestion);
    let resumePathSnapshot;
    if (req.body.resumeId) {
      const resume = await transaction.candidateResume.findFirst({
        where: { id: req.body.resumeId, candidateId: candidate.id },
        select: { ...resumeFileSelect, archivedAt: true }
      });
      if (!resume) throw new ApiError(400, 'CV này không thuộc tài khoản của bạn');
      assertReusableResume(resume, req.body.resumeId);
      if (demoRecruiter && !await availableResumeFile(resume)) throw previewUnavailable();
      resumePathSnapshot = resume.path;
    }
    const match = calculateMatchScore(candidate, job);
    const result = await transaction.application.create({
      data: {
        candidateId: candidate.id,
        jobId: job.id,
        coverLetter: req.body.coverLetter,
        resumeId: req.body.resumeId,
        resumePathSnapshot,
        history: { create: { toStatus: 'APPLIED' } }
      },
      select: { id: true }
    });
    if (answersByQuestion.size) {
      await transaction.applicationAnswer.createMany({
        data: [...answersByQuestion.entries()].map(([questionId, answer]) => ({ applicationId: result.id, questionId, answer }))
      });
    }
    await transaction.matchScore.upsert({
      where: { candidateId_jobId: { candidateId: candidate.id, jobId: job.id } },
      create: {
        candidateId: candidate.id,
        jobId: job.id,
        applicationId: result.id,
        score: match.score,
        skillScore: match.skillScore,
        experienceScore: match.experienceScore,
        positionScore: match.positionScore,
        locationScore: match.locationScore,
        salaryScore: match.salaryScore,
        employmentScore: match.employmentScore,
        matchedSkills: match.matchedSkills,
        missingSkills: match.missingSkills,
        explanation: buildRuleExplanation(match),
        computedAt: new Date(),
        algorithmVersion: 'weighted-v1'
      },
      update: {
        applicationId: result.id,
        score: match.score,
        skillScore: match.skillScore,
        experienceScore: match.experienceScore,
        positionScore: match.positionScore,
        locationScore: match.locationScore,
        salaryScore: match.salaryScore,
        employmentScore: match.employmentScore,
        matchedSkills: match.matchedSkills,
        missingSkills: match.missingSkills,
        explanation: buildRuleExplanation(match),
        computedAt: new Date(),
        algorithmVersion: 'weighted-v1'
      }
    });
    const recruiters = demoRecruiter ? [demoRecruiter]
      : await transaction.recruiter.findMany({ where: { companyId: job.companyId }, select: { userId: true } });
    if (recruiters.length) {
      await transaction.notification.createMany({
        data: recruiters.map(({ userId }) => ({
          userId,
          type: 'NEW_APPLICATION',
          title: demoRecruiter ? demo.demoTitle('Có đơn ứng tuyển mới') : 'Có đơn ứng tuyển mới',
          content: `Có hồ sơ ứng tuyển mới cho vị trí ${job.title}.`,
          link: `/recruiter?section=applications&applicationId=${result.id}`
        }))
      });
    }
    return transaction.application.findUnique({ where: { id: result.id }, select: dto.applicationReceipt });
  });
  res.status(201).json({ success: true, data: dto.serialize(application, dto.applicationReceipt) });
}));

function applicationNotFound() {
  return new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển', { code: 'APPLICATION_NOT_FOUND' });
}

function reapplyReceipt(application, withdrawalEventId, statusVersion, event, replayed) {
  return {
    success: true,
    data: {
      id: application.id, jobId: application.jobId, status: application.status, statusVersion,
      appliedAt: application.appliedAt, withdrawalEventId, reapplyEventId: event.id, reappliedAt: event.createdAt
    },
    meta: { replayed }
  };
}

async function validateReapplyInputs(application, job) {
  const hasResume = application.resumeId != null || application.resumePathSnapshot != null;
  const unavailable = () => new ApiError(409, 'CV không còn khả dụng.', { code: 'CV_FILE_UNAVAILABLE' });
  if (hasResume) {
    if (!matchingResumeLineage(application)) throw unavailable();
    try { assertReusableResume(application.resume); }
    catch (error) {
      if (error.details?.code === 'CV_NOT_ACTIVE') {
        throw new ApiError(409, 'Hãy khôi phục CV đã nộp trong Kho CV trước khi ứng tuyển lại.', error.details);
      }
      throw error;
    }
    if (!await availableResumeFile(application.resume)) throw unavailable();
  }
  const answers = new Map(application.answers.map(({ questionId, answer }) => [questionId, answer.trim()]));
  try { validateApplicationJobInputs(job, application.resumeId ?? undefined, answers); }
  catch (error) {
    if (!(error instanceof ApiError) || error.statusCode !== 400) throw error;
    if (error.details?.code === 'RESUME_REQUIRED') {
      throw new ApiError(409, 'Tin tuyển dụng hiện yêu cầu CV.', { code: 'RESUME_REQUIRED' });
    }
    throw new ApiError(409, 'Câu trả lời đã nộp không đáp ứng bộ câu hỏi hiện tại.', {
      code: 'APPLICATION_SCREENING_REAPPLY_INVALID'
    });
  }
}

router.post('/:id/reapply', authenticate, authorize('CANDIDATE'), validate(reapplySchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { id } = req.params;
  const { withdrawalEventId } = req.body;
  const userId = req.user.id;
  const sid = req.authSession.id;
  const hint = await prisma.application.findFirst({
    where: { id, candidate: { userId } },
    select: { candidateId: true, jobId: true, job: { select: { companyId: true } } }
  });
  if (!hint) throw applicationNotFound();

  const receipt = await talentWriteTransaction(async tx => {
    if (!await lockTalentCandidate(tx, hint.candidateId)) throw applicationNotFound();
    const [user] = await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR SHARE`;
    const [session] = await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${sid} FOR SHARE`;
    await lockApplicationJob(tx, hint.jobId, hint.job.companyId, reapplyJobUnavailable);
    const application = await lockApplication(tx, id, {
      candidate: { select: { userId: true } },
      job: { select: { companyId: true } },
      resume: { select: { ...resumeFileSelect, archivedAt: true } },
      answers: { select: { questionId: true, answer: true } }
    });
    const actor = user && session && await accessSessionUser({ sid, userId, tokenVersion: req.user.tokenVersion }, tx);
    if (!actor) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
    if (actor.user.role !== 'CANDIDATE') throw new ApiError(403, 'Bạn không có quyền thực hiện thao tác này');
    if (!application || application.candidate.userId !== userId || application.candidateId !== hint.candidateId ||
        application.jobId !== hint.jobId || application.job.companyId !== hint.job.companyId) throw applicationNotFound();

    const access = await demo.applicationAccess(tx, id, userId, 'CANDIDATE');
    const decision = decideApplicationReapply(application, withdrawalEventId);
    if (decision.event) return reapplyReceipt(application, withdrawalEventId, decision.statusVersion, decision.event, true);
    const { job } = await readEligibleApplicationJob(tx, { id: hint.jobId, companyId: hint.job.companyId }, userId, reapplyJobUnavailable);
    await validateReapplyInputs(application, job);
    const transition = await applyApplicationTransition(tx, {
      application, actor: 'CANDIDATE', targetStatus: 'APPLIED', operation: APPLICATION_TRANSITION_OPERATIONS.REAPPLY,
      activeInterviewCount: await countActiveInterviews(tx, id)
    });
    const event = await tx.applicationStatusHistory.create({
      data: { applicationId: id, fromStatus: 'WITHDRAWN', toStatus: 'APPLIED' }
    });
    await recordApplicationStatusAudit(tx, {
      actorUserId: userId, actorRole: 'CANDIDATE', applicationId: id, fromStatus: 'WITHDRAWN', toStatus: 'APPLIED',
      source: 'CANDIDATE_REAPPLY', withdrawalEventId, reapplyEventId: event.id
    });
    const recruiters = access.demo ? [{ userId: access.recruiterUserId }]
      : await tx.recruiter.findMany({ where: { companyId: job.companyId }, select: { userId: true } });
    if (recruiters.length) {
      await tx.notification.createMany({ data: recruiters.map(({ userId }) => ({
        userId, type: 'APPLICATION_STATUS_CHANGED', title: access.demo ? demo.demoTitle('Hồ sơ đã được ứng tuyển lại') : 'Hồ sơ đã được ứng tuyển lại',
        content: `Người tìm việc đã gửi lại hồ sơ cho vị trí ${job.title}.`,
        link: `/recruiter?section=applications&applicationId=${id}`
      })) });
    }
    return reapplyReceipt(transition.application, withdrawalEventId, event.id, event, false);
  }).catch(error => {
    if (error.details?.code === 'CONCURRENT_UPDATE') {
      throw new ApiError(409, 'Hồ sơ đang được cập nhật. Vui lòng thử lại lần gửi này.', { code: 'APPLICATION_REAPPLY_BUSY' });
    }
    throw error;
  });
  res.status(200).json(receipt);
}));

router.get('/me', authenticate, authorize('CANDIDATE'), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id }, select: { id: true } });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  const [applications] = await prisma.$transaction([prisma.application.findMany({
    where: { candidateId: candidate.id, ...await demo.candidateApplicationWhere(prisma, req.user.id) }, select: withLineageFields(dto.application, true), orderBy: { appliedAt: 'desc' }
  })], repeatableRead);
  res.json({ success: true, data: await Promise.all(applications.map(item => applicationWithResumeAvailability(item, dto.application, true))) });
}));

router.get('/managed', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireApplicationRecruiter, validate(recruiterListSchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
  const { jobId, status, minScore, sort, page, limit } = req.query;
  const where = {
    ...(jobId ? { jobId } : {}),
    ...(status ? { status } : {}),
    AND: [await demo.recruiterApplicationWhere(prisma, req.recruiter, req.user.id)]
  };
  if (minScore !== undefined) where.matchScore = { score: { gte: minScore } };
  const orderBy = sort === 'score' ? { matchScore: { score: 'desc' } } : { appliedAt: 'desc' };
  const [items, total] = await prisma.$transaction([
    prisma.application.findMany({
      where,
      select: withLineageFields(recruiterApplicationFields),
      orderBy,
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.application.count({ where })
  ], repeatableRead);
  res.json({ success: true, data: { items: await Promise.all(items.map(item => applicationWithResumeAvailability(item, recruiterApplicationFields))),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.post('/managed/bulk-reject', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireApplicationRecruiter, validate(bulkRejectSchema), asyncHandler(async (req, res) => {
  const applicationIds = [...new Set(req.body.applicationIds)].sort((left, right) => left - right);
  const updated = await prisma.$transaction(async (transaction) => {
    const changedIds = [];
    for (const applicationId of applicationIds) {
      const application = await lockApplication(transaction, applicationId, {
        job: true,
        candidate: { select: { userId: true } }
      });
      if (!application) throw demo.unavailable();
      const access = await demo.applicationAccess(transaction, applicationId, req.user.id, 'RECRUITER');
      const recruiter = await requireTransactionalRecruiter(transaction, req.user.id, access.demo);
      if (application.job.companyId !== recruiter.companyId) throw demo.unavailable();
      const message = req.body.message;
      assertApplicationStatusVersion(application, req.body.expectedStatusVersions?.[String(application.id)]);
      if (application.status !== 'REJECTED') {
        assertExpectedStatus(application, req.body.expectedStatuses[String(application.id)]);
      }
      const transition = await applyApplicationTransition(transaction, {
        application,
        targetStatus: 'REJECTED',
        actor: 'RECRUITER'
      });
      if (!transition.changed) continue;
      await transaction.applicationStatusHistory.create({ data: { applicationId: application.id, fromStatus: application.status, toStatus: 'REJECTED', note: message } });
      await recordApplicationStatusAudit(transaction, {
        actorUserId: req.user.id,
        actorRole: 'RECRUITER',
        applicationId: application.id,
        fromStatus: application.status,
        toStatus: 'REJECTED',
        source: 'BULK_REJECT',
        reason: message
      });
      await cancelActiveInterviewsForTerminalApplication(transaction, { ...application, status: 'REJECTED' }, message, access.demo);
      await transaction.notification.create({ data: { userId: application.candidate.userId, type: 'APPLICATION_STATUS_CHANGED', title: access.demo ? demo.demoTitle('Đơn ứng tuyển được cập nhật') : 'Đơn ứng tuyển được cập nhật', content: message || `Đơn ứng tuyển vị trí ${application.job.title} đã bị từ chối.`, link: '/my-jobs?tab=applied' } });
      changedIds.push(application.id);
    }
    return changedIds;
  }, readCommitted);
  res.json({ success: true, data: { applicationIds: updated } });
}));

router.post('/:id/notes', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireApplicationRecruiter, validate(noteSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  const application = await prisma.application.findUnique({ where: { id: req.params.id }, include: { job: true } });
  if (!recruiter || !application || application.job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');
  const note = await prisma.$transaction(async tx => {
    const locked = await lockApplication(tx, application.id, { job: true });
    const access = await demo.applicationAccess(tx, application.id, req.user.id, 'RECRUITER');
    const current = await requireTransactionalRecruiter(tx, req.user.id, access.demo);
    if (!locked || locked.job.companyId !== current.companyId) throw demo.unavailable();
    return tx.applicationNote.create({ data: { applicationId: application.id, authorUserId: req.user.id,
      content: req.body.content }, include: { author: { select: { id: true, fullName: true } } } });
  });
  res.status(201).json({ success: true, data: note });
}));

router.delete('/:id/notes/:noteId', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireApplicationRecruiter, validate(noteIdSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  const note = await prisma.applicationNote.findUnique({ where: { id: req.params.noteId }, include: { application: { include: { job: true } } } });
  if (!recruiter || !note || note.application.job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');
  await prisma.$transaction(async tx => {
    const locked = await lockApplication(tx, note.applicationId, { job: true });
    const access = await demo.applicationAccess(tx, note.applicationId, req.user.id, 'RECRUITER');
    const current = await requireTransactionalRecruiter(tx, req.user.id, access.demo);
    if (!locked || locked.job.companyId !== current.companyId) throw demo.unavailable();
    await tx.applicationNote.delete({ where: { id: note.id, applicationId: locked.id } });
  });
  res.json({ success: true });
}));

async function applicationResumeFor(req, unavailable) {
  const application = await prisma.application.findFirst({
    where: {
      id: req.params.applicationId,
      job: { companyId: req.recruiter.companyId }
    },
    select: {
      id: true,
      ...resumeLineageSelect,
      resume: { select: resumeFileSelect }
    }
  });
  if (!application) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển');
  if (!matchingResumeLineage(application)) throw unavailable();
  if (dispositionTargets(application.resumeId)) throw unavailable(unavailableLabel);
  const access = await demo.applicationAccess(prisma, application.id, req.user.id, 'RECRUITER');
  if (!access.demo && req.recruiter.company.verificationStatus !== 'VERIFIED') throw demo.unavailable();
  return application.resume;
}

const previewUnavailable = (message = 'CV không khả dụng') => new ApiError(404, message, { code: 'CV_PREVIEW_NOT_AVAILABLE' });
const downloadUnavailable = (message = 'CV không khả dụng') => new ApiError(404, message, { code: 'CV_DOWNLOAD_NOT_AVAILABLE' });
const recruiterResumeAccess = [authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany,
  requireApplicationRecruiter, validate(resumePreviewSchema)];

router.get('/:applicationId/resume/download', ...recruiterResumeAccess, asyncHandler(async (req, res) => {
  const resume = await applicationResumeFor(req, downloadUnavailable);
  await sendResumeAttachment(res, resume, downloadUnavailable);
}));

router.get('/:applicationId/resume/preview', ...recruiterResumeAccess, asyncHandler(async (req, res) => {
  const resume = await applicationResumeFor(req, previewUnavailable);
  const entry = await storage.open(storage.namespaces.resumes, resume.path);
  if (!entry) throw previewUnavailable();

  let file;
  try {
    const key = entry.key.toLowerCase();
    if (resume.mimeType !== PDF_MIME_TYPE || !key.endsWith('.pdf')) {
      const docx = resume.mimeType === DOCX_MIME_TYPE && key.endsWith('.docx');
      throw new ApiError(415, docx ? 'CV này chưa hỗ trợ xem trực tiếp' : 'Định dạng CV không hỗ trợ xem trực tiếp', {
        code: 'CV_PREVIEW_UNSUPPORTED_TYPE', downloadAvailable: true
      });
    }
    file = await readFileWithinLimit(entry, MAX_PREVIEW_BYTES);
  } finally {
    await entry.handle.close();
  }
  if (!file) throw previewUnavailable();
  if (file.tooLarge) {
    throw new ApiError(422, 'CV vượt quá giới hạn xem trực tiếp', {
      code: 'CV_PREVIEW_TOO_LARGE',
      maxBytes: MAX_PREVIEW_BYTES
    });
  }
  if (!hasValidSignature(file.buffer, '.pdf')) {
    throw new ApiError(422, 'File PDF không hợp lệ để xem trực tiếp', {
      code: 'CV_PREVIEW_INVALID_FILE'
    });
  }

  setPrivateInlinePdfHeaders(res, resume.fileName, file.size);
  res.status(200).send(file.buffer);
}));

router.get('/:id', authenticate, requireActiveRecruiterCompany, requireApplicationRecruiter, validate(idSchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const where = { id: req.params.id };
  if (req.user.role === 'CANDIDATE') {
    const [application] = await prisma.$transaction([prisma.application.findUnique({
      where: { ...where, candidate: { userId: req.user.id }, AND: [await demo.candidateApplicationWhere(prisma, req.user.id)] },
      select: { ...withLineageFields(dto.applicationDetail, true), candidate: { select: { userId: true } } }
    })], repeatableRead);
    if (application?.candidate.userId === req.user.id) {
      return res.json({ success: true, data: await applicationWithResumeAvailability(application, dto.applicationDetail, true) });
    }
  }

  if (req.user.role !== 'RECRUITER') {
    if (!await prisma.application.findUnique({ where, select: { id: true } })) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển');
    throw new ApiError(403, 'Bạn không có quyền xem hồ sơ này');
  }

  const [application] = await prisma.$transaction([prisma.application.findUnique({
    where: { ...where, AND: [await demo.recruiterApplicationWhere(prisma, req.recruiter, req.user.id)] },
    select: { ...withLineageFields(recruiterApplicationFields), job: { include: { company: true } } }
  })], repeatableRead);
  if (!application) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển');
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  if (!recruiter || recruiter.companyId !== application.job.companyId) throw new ApiError(403, 'Bạn không có quyền xem hồ sơ này');
  res.json({ success: true, data: await applicationWithResumeAvailability(application, recruiterApplicationFields) });
}));

router.patch('/:id/withdraw', authenticate, authorize('CANDIDATE'), validate(withdrawSchema), asyncHandler(async (req, res) => {
  const updated = await prisma.$transaction(async (transaction) => {
    const candidate = await transaction.candidate.findUnique({ where: { userId: req.user.id } });
    const application = await lockApplication(transaction, req.params.id);
    if (!application || !candidate || application.candidateId !== candidate.id) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển');
    const access = await demo.applicationAccess(transaction, application.id, req.user.id, 'CANDIDATE');
    assertApplicationStatusVersion(application, req.body.expectedStatusVersion, req.body.expectedStatus);
    if (application.status !== 'WITHDRAWN') assertExpectedStatus(application, req.body.expectedStatus);
    const transition = await applyApplicationTransition(transaction, {
      application,
      targetStatus: 'WITHDRAWN',
      actor: 'CANDIDATE'
    });
    if (!transition.changed) return transition.application;
    await transaction.applicationStatusHistory.create({ data: { applicationId: application.id, fromStatus: application.status, toStatus: 'WITHDRAWN' } });
    await recordApplicationStatusAudit(transaction, {
      actorUserId: req.user.id,
      actorRole: 'CANDIDATE',
      applicationId: application.id,
      fromStatus: application.status,
      toStatus: 'WITHDRAWN',
      source: 'CANDIDATE_WITHDRAW'
    });
    await cancelActiveInterviewsForTerminalApplication(transaction, { ...application, status: 'WITHDRAWN' }, 'Người tìm việc đã rút hồ sơ ứng tuyển.', access.demo);
    const recruiterUsers = access.demo ? [{ userId: access.recruiterUserId }] : await transaction.recruiter.findMany({ where: { company: { jobs: { some: { id: application.jobId } } } }, select: { userId: true } });
    if (recruiterUsers.length) await transaction.notification.createMany({ data: recruiterUsers.map(({ userId }) => ({ userId, type: 'APPLICATION_STATUS_CHANGED', title: access.demo ? demo.demoTitle('Hồ sơ ứng tuyển đã được rút') : 'Hồ sơ ứng tuyển đã được rút', content: 'Một hồ sơ ứng tuyển đã được rút.', link: `/recruiter?section=applications&applicationId=${application.id}` })) });
    return transition.application;
  }, readCommitted);
  res.json({ success: true, data: dto.serialize(updated, dto.withdrawReceipt) });
}));

router.patch('/:id/status', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireApplicationRecruiter, validate(statusSchema), asyncHandler(async (req, res) => {
  const updated = await prisma.$transaction(async (transaction) => {
    const application = await lockApplication(transaction, req.params.id, {
      job: true,
      candidate: { include: { user: { select: { id: true, email: true } } } }
    });
    if (!application) throw new ApiError(404, 'Không tìm thấy hồ sơ ứng tuyển');
    const access = await demo.applicationAccess(transaction, application.id, req.user.id, 'RECRUITER');
    const recruiter = await requireTransactionalRecruiter(transaction, req.user.id, access.demo);
    const note = req.body.note;
    if (application.job.companyId !== recruiter.companyId) throw new ApiError(403, 'Bạn không quản lý việc làm này');
    assertApplicationStatusVersion(application, req.body.expectedStatusVersion);
    if (application.status !== req.body.status) assertExpectedStatus(application, req.body.expectedStatus);
    const activeInterviewCount = application.status !== req.body.status && !TERMINAL_STATUSES.has(req.body.status)
      ? await countActiveInterviews(transaction, application.id)
      : undefined;
    const transition = await applyApplicationTransition(transaction, {
      application,
      targetStatus: req.body.status,
      actor: 'RECRUITER',
      reason: note,
      activeInterviewCount
    });
    if (!transition.changed) {
      return { result: transition.application, email: null, changed: false };
    }
    await transaction.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        fromStatus: application.status,
        toStatus: req.body.status,
        note: candidateSafeHistoryNote(transition, note)
      }
    });
    await recordApplicationStatusAudit(transaction, {
      actorUserId: req.user.id,
      actorRole: 'RECRUITER',
      applicationId: application.id,
      fromStatus: application.status,
      toStatus: req.body.status,
      source: 'STATUS_UPDATE',
      reason: transition.decision.correction ? note : undefined
    });
    await cancelActiveInterviewsForTerminalApplication(transaction, { ...application, status: req.body.status }, note, access.demo);
    await transaction.notification.create({
      data: {
        userId: application.candidate.userId,
        type: 'APPLICATION_STATUS_CHANGED',
        title: access.demo ? demo.demoTitle('Đơn ứng tuyển được cập nhật') : 'Đơn ứng tuyển được cập nhật',
        content: applicationStatusNotificationContent(application.job.title, req.body.status),
        link: `/my-jobs?tab=applied`
      }
    });
    return {
      result: transition.application,
      email: access.demo ? null : application.candidate.user.email,
      jobTitle: application.job.title,
      changed: true
    };
  }, readCommitted);
  if (updated.changed && updated.email) {
    await sendStatusEmailBestEffort({
      applicationId: req.params.id,
      email: updated.email,
      jobTitle: updated.jobTitle,
      status: req.body.status
    });
  }
  const { history, ...receipt } = updated.result;
  res.json({ success: true, data: applicationForViewer(receipt, false) });
}));

module.exports = router;
module.exports.applySchema = applySchema;
module.exports.applicationForViewer = applicationForViewer;
