const { z } = require('zod');
const { Prisma } = require('@prisma/client');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requestSummary, requestDetails, sendLicense, hasValidLicensePdf } = require('../services/companyVerificationDocument.service');
const { verificationKinds, verificationKind, describeVerificationRequest, legalApprovalFields, taxCodeSchema } = require('../services/companyLegalVerification.service');
const { authenticate, authorize } = require('../middleware/auth');
const config = require('../config/env');
const { nextUpdatedAt, jobCategoryInclude, withJobCategory, requireActiveCategory } = require('../services/jobWrite.service');
const { canPublishBatchDemo, demoModerationNote, publicDemoJob } = require('../services/batchDemoPublication.service');
const { lockPublicationControl, captureJobPublication } = require('../services/alertPublication.service');
const { moderationBody, listReviews, moderateReview } = require('../services/companyReview.service');

const listSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    search: z.string().optional(),
    role: z.enum(['CANDIDATE', 'RECRUITER', 'ADMIN']).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE', 'BANNED']).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  })
});

const idSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const userStatusSchema = z.object({
  body: z.object({ status: z.enum(['ACTIVE', 'INACTIVE', 'BANNED']) }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const moderationSchema = z.object({
  body: z.object({
    status: z.enum(['PUBLISHED', 'REJECTED']),
    note: z.string().trim().max(2000).optional(),
    expectedUpdatedAt: z.coerce.date()
  }).refine(({ status, note }) => status !== 'REJECTED' || Boolean(note), { path: ['note'], message: 'Vui lòng nhập lý do từ chối' }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const reviewListSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING') })
});

const reviewModerationSchema = idSchema.extend({ body: moderationBody });

const jobListSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    search: z.string().optional(),
    status: z.enum(['DRAFT', 'PENDING', 'PUBLISHED', 'CLOSED', 'REJECTED']).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    sort: z.enum(['updated_desc', 'updated_asc', 'created_desc']).default('updated_desc')
  })
});

const companyListSchema = z.object({
  body: z.object({}), params: z.object({}),
  query: z.object({
    search: z.string().trim().max(180).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    sort: z.enum(['newest', 'oldest', 'name_asc', 'name_desc']).default('newest'),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  })
});

const companyStatusSchema = z.object({
  body: z.object({
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    reason: z.string().trim().max(2000).optional(),
    expectedUpdatedAt: z.coerce.date()
  }).refine(({ status, reason }) => status !== 'SUSPENDED' || Boolean(reason), { path: ['reason'], message: 'Vui lòng nhập lý do đình chỉ' }),
  params: z.object({ id: z.coerce.number().int().positive() }), query: z.object({})
});

const reportListSchema = z.object({
  body: z.object({}), params: z.object({}),
  query: z.object({
    search: z.string().trim().max(180).optional(),
    status: z.enum(['PENDING', 'REVIEWING', 'RESOLVED', 'REJECTED']).optional(),
    targetType: z.enum(['JOB', 'COMPANY']).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  })
});

const reportStatusSchema = z.object({
  body: z.object({
    status: z.enum(['REVIEWING', 'RESOLVED', 'REJECTED']),
    note: z.string().trim().max(2000).optional(),
    expectedUpdatedAt: z.coerce.date()
  }).refine(({ status, note }) => status === 'REVIEWING' || Boolean(note), { path: ['note'], message: 'Vui lòng nhập ghi chú xử lý' }),
  params: z.object({ id: z.coerce.number().int().positive() }), query: z.object({})
});

async function updateReportStatusAtomic({ report, status, normalizedNote, expectedUpdatedAt, adminUserId }, client = prisma) {
  return client.$transaction(async (transaction) => {
    const changed = await transaction.report.updateMany({ where: { id: report.id, status: report.status, updatedAt: expectedUpdatedAt }, data: { status, resolutionNote: normalizedNote, resolvedByUserId: adminUserId, resolvedAt: ['RESOLVED', 'REJECTED'].includes(status) ? new Date() : null } });
    if (changed.count !== 1) throw new ApiError(409, 'Báo cáo đã được quản trị viên khác xử lý, vui lòng tải lại');
    const result = await transaction.report.findUnique({ where: { id: report.id } });
    await transaction.auditLog.create({ data: { userId: adminUserId, action: 'REPORT_STATUS_UPDATED', entity: 'Report', entityId: report.id, metadata: { fromStatus: report.status, toStatus: status, note: normalizedNote } } });
    await transaction.notification.create({ data: { userId: report.reporterUserId, type: 'REPORT_STATUS', title: 'Báo cáo vi phạm đã được cập nhật', content: status === 'REVIEWING' ? 'Báo cáo của bạn đang được quản trị viên xem xét.' : status === 'RESOLVED' ? 'Báo cáo của bạn đã được giải quyết.' : 'Báo cáo của bạn đã bị từ chối.', link: null } });
    return result;
  });
}

const statsSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    groupBy: z.enum(['day', 'month', 'year']).default('day')
  }).refine(({ from, to }) => !from || !to || from <= to, 'from phải nhỏ hơn hoặc bằng to')
});

const auditSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    action: z.string().max(100).optional(),
    entity: z.string().max(100).optional(),
    userId: z.coerce.number().int().positive().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
  })
});

const verificationListSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20)
  })
});

const verificationDecisionSchema = z.object({
  body: z.object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reason: z.string().trim().max(2000).optional(),
    note: z.string().trim().max(2000).optional()
  }).refine(({ decision, reason }) => decision !== 'REJECTED' || Boolean(reason), { path: ['reason'], message: 'Vui lòng nhập lý do từ chối' }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});

const router = require('express').Router();
router.use(authenticate, authorize('ADMIN'));

// DEMO-DATA-02 created company IDs 12–26 and user IDs 20–34 in matching order.
function isBatchDemo(companyId, userId, email) {
  return companyId >= 12 && companyId <= 26 && userId === companyId + 8 && email === `ntd${companyId - 1}@gmail.com`;
}

async function isBatchDevAuthority(database) {
  if (config.nodeEnv === 'production' || config.bindHost !== '127.0.0.1') return false;
  const [identity] = await database.$queryRaw`SELECT DATABASE() AS db, @@port AS port, SHA2(@@server_uuid, 256) AS uuidHash`;
  return identity?.db === 'job_connect' && Number(identity.port) === 33316
    && identity.uuidHash === 'fe50c99db107b7162353edf5c9dd6b2e84748b110368a50cab60dcbfe7ba0eaa';
}

async function lockAdminEffectUsers(transaction, userIds) {
  const ids = [...new Set(userIds)].sort((a, b) => a - b);
  // Notification/AuditLog inserts take shared User FK locks. A reporter may
  // already hold a User write lock and need a Company or Job FK lock.
  // Fail the whole transaction on contention rather than waiting in reverse order.
  for (let offset = 0; offset < ids.length; offset += 1000) {
    try {
      await transaction.$queryRaw`SELECT id FROM users WHERE id IN (${Prisma.join(ids.slice(offset, offset + 1000))}) ORDER BY id FOR SHARE NOWAIT`;
    } catch (error) {
      if (error.code === 'P2010' && String(error.meta?.code) === '3572') {
        throw new ApiError(409, 'Thao tác đang xung đột với một cập nhật khác, vui lòng thử lại');
      }
      throw error;
    }
  }
}

router.get('/verification-requests', validate(verificationListSchema), asyncHandler(async (req, res) => {
  const { status, page, limit } = req.query;
  const [items, total] = await prisma.$transaction([
    prisma.companyVerificationRequest.findMany({
      where: { status },
      select: {
        ...requestSummary, requestKey: true, companyName: true, website: true, address: true, industry: true, description: true,
        company: { select: { id: true, name: true, taxCode: true, address: true, status: true, verificationStatus: true, verificationVersion: true } },
        submittedBy: { select: { id: true, fullName: true, email: true } },
        reviewedBy: { select: { id: true, fullName: true } }
      },
      orderBy: { submittedAt: 'asc' },
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.companyVerificationRequest.count({ where: { status } })
  ]);
  const requests = items.map(item => {
    const request = describeVerificationRequest(item);
    return { ...request, devDemo: request.kind === verificationKinds.INITIAL
      && isBatchDemo(item.company.id, item.submittedBy.id, item.submittedBy.email) };
  });
  res.set('Cache-Control', 'private, no-store').json({ success: true, data: { items: requests, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/verification-requests/:id/license', validate(idSchema), asyncHandler(async (req, res) => {
  await sendLicense(prisma, { id: req.params.id }, res);
}));

router.patch('/verification-requests/:id', validate(verificationDecisionSchema), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { decision, reason, note } = req.body;
  const owner = await prisma.companyVerificationRequest.findUnique({
    where: { id: req.params.id }, select: { companyId: true },
  });
  if (!owner) throw new ApiError(404, 'Không tìm thấy yêu cầu xác minh');

  const result = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM companies WHERE id = ${owner.companyId} FOR UPDATE`;
    const company = await transaction.company.findUnique({ where: { id: owner.companyId }, omit: { taxCode: false } });
    const current = await transaction.companyVerificationRequest.findUnique({ where: { id: req.params.id }, select: requestDetails });
    if (!current || current.companyId !== company?.id) throw new ApiError(404, 'Không tìm thấy yêu cầu xác minh');
    const kind = verificationKind(current.requestKey);
    const initial = kind === verificationKinds.INITIAL;
    const rejectionReason = decision === 'REJECTED' ? reason : null;
    const reviewNote = note || null;
    if (current.status !== 'PENDING') {
      if (current.status === decision && current.rejectionReason === rejectionReason && current.reviewNote === reviewNote) {
        return { request: current, idempotent: true };
      }
      throw new ApiError(409, 'Yêu cầu xác minh đã được xử lý');
    }
    const requiredStatus = initial ? 'PENDING' : 'VERIFIED';
    if (company.status !== 'ACTIVE' || company.verificationStatus !== requiredStatus || company.verificationVersion !== current.companyVersion) {
      throw new ApiError(409, 'Doanh nghiệp đã thay đổi trạng thái; quyết định chưa được áp dụng');
    }
    const companyData = { verificationVersion: { increment: 1 } };
    let devDemo = false;
    let incomplete = false;
    if (initial) {
      if (decision === 'APPROVED') {
        const [submitter] = await transaction.$queryRaw`
          SELECT r.id, u.email FROM recruiters r JOIN users u ON u.id = r.user_id
          WHERE r.user_id = ${current.submittedByUserId} AND r.company_id = ${company.id} FOR SHARE`;
        const { licensePdf } = await transaction.companyVerificationRequest.findUnique({ where: { id: current.id }, select: { licensePdf: true } });
        const clean = value => value?.trim() || null;
        const taxCode = clean(current.taxCode);
        const address = clean(current.address);
        const documentProvided = Boolean(current.licenseFileName || licensePdf);
        if (!submitter || !clean(current.companyName) || clean(current.companyName) !== clean(company.name)
          || address !== clean(company.address) || taxCode !== clean(company.taxCode)
          || (taxCode && !taxCodeSchema.safeParse(taxCode).success)
          || (documentProvided && !hasValidLicensePdf(current.licenseFileName, licensePdf))) {
          throw new ApiError(409, 'Cần đối chiếu lại người gửi, thông tin doanh nghiệp và giấy phép trước khi phê duyệt', { code: 'COMPANY_INITIAL_EVIDENCE_INVALID' });
        }
        devDemo = isBatchDemo(company.id, current.submittedByUserId, submitter.email);
        if (devDemo && !(await isBatchDevAuthority(transaction))) {
          throw new ApiError(409, 'Yêu cầu kiểm thử chỉ được xét duyệt trên môi trường DEV local đã duyệt', { code: 'COMPANY_DEMO_DEV_REQUIRED' });
        }
        incomplete = !address || !taxCode || !documentProvided;
        if ((incomplete || devDemo) && !reviewNote) {
          throw new ApiError(422, 'Vui lòng ghi căn cứ xét duyệt', { code: 'COMPANY_VERIFICATION_BASIS_REQUIRED' });
        }
      }
      Object.assign(companyData, decision === 'APPROVED'
        ? (devDemo ? { verificationStatus: 'UNVERIFIED', verifiedAt: null, verificationSource: null }
          : { verificationStatus: 'VERIFIED', verifiedAt: new Date(), verificationSource: 'ADMIN_REVIEW' })
        : { verificationStatus: 'REJECTED', verifiedAt: null, verificationSource: null });
    } else if (decision === 'APPROVED') {
      const [owner] = await transaction.$queryRaw`
        SELECT id FROM recruiters WHERE user_id = ${current.submittedByUserId} AND company_id = ${company.id} FOR SHARE`;
      const [license] = await transaction.$queryRaw`
        SELECT OCTET_LENGTH(license_pdf) AS bytes FROM company_verification_requests WHERE id = ${current.id}`;
      if (!owner || !current.licenseFileName || !Number(license?.bytes)) {
        throw new ApiError(409, 'Cần kiểm tra lại người gửi hoặc giấy phép trước khi duyệt');
      }
      Object.assign(companyData, legalApprovalFields(company, current, kind));
    }
    const claimed = await transaction.companyVerificationRequest.updateMany({
      where: { id: current.id, status: 'PENDING', companyVersion: current.companyVersion },
      data: { status: decision, reviewedByUserId: req.user.id, reviewedAt: new Date(), rejectionReason, reviewNote }
    });
    if (claimed.count !== 1) throw new ApiError(409, 'Yêu cầu vừa được quản trị viên khác xử lý');
    let companyChanged;
    try {
      companyChanged = await transaction.company.updateMany({
        where: { id: company.id, status: 'ACTIVE', verificationStatus: requiredStatus, verificationVersion: current.companyVersion },
        data: companyData,
      });
    } catch (error) {
      if (error.code === 'P2002' && companyData.taxCode !== undefined) {
        throw new ApiError(409, 'Mã số thuế này đã được sử dụng bởi doanh nghiệp khác', { code: 'COMPANY_TAX_CODE_ALREADY_USED' });
      }
      throw error;
    }
    if (companyChanged.count !== 1) throw new ApiError(409, 'Doanh nghiệp đã thay đổi trạng thái; quyết định chưa được áp dụng');
    const request = await transaction.companyVerificationRequest.findUnique({
      where: { id: current.id }, select: requestDetails,
    });
    const recruiters = await transaction.recruiter.findMany({ where: { companyId: company.id }, select: { userId: true } });
    await lockAdminEffectUsers(transaction, [req.user.id, ...recruiters.map(({ userId }) => userId)]);
    const approved = decision === 'APPROVED';
    await transaction.auditLog.create({
      data: {
        userId: req.user.id, action: devDemo ? 'COMPANY_VERIFICATION_DEMO_APPROVED'
          : approved ? 'COMPANY_VERIFICATION_APPROVED' : 'COMPANY_VERIFICATION_REJECTED',
        entity: 'CompanyVerificationRequest', entityId: current.id,
        metadata: { companyId: company.id, companyVersion: current.companyVersion, kind,
          ...(initial ? { reason: rejectionReason, note: reviewNote, ...(approved && { incomplete, devDemo }) } : {
            fields: Object.keys(companyData).filter(field => field !== 'verificationVersion'),
          }) },
      },
    });
    if (recruiters.length) await transaction.notification.createMany({ data: recruiters.map(({ userId }) => ({
      userId, type: 'COMPANY_VERIFICATION',
      title: approved
        ? (devDemo ? 'Hồ sơ DEV đã được duyệt để kiểm thử' : initial ? 'Doanh nghiệp đã được xác minh' : 'Hồ sơ pháp lý đã được cập nhật')
        : 'Yêu cầu xác minh bị từ chối',
      content: approved
        ? (devDemo ? 'Kết quả xét duyệt chỉ phục vụ kiểm thử trên DEV local.'
          : initial ? 'Doanh nghiệp của bạn đã được xác minh.' : 'Quản trị viên đã duyệt yêu cầu cập nhật hồ sơ pháp lý.')
        : `Yêu cầu xác minh bị từ chối. Lý do: ${reason}`,
      link: '/recruiter?section=company'
    })) });
    return { request, idempotent: false };
  });
  res.json({ success: true, data: describeVerificationRequest(result.request), meta: { idempotent: result.idempotent } });
}));

router.get('/stats', validate(statsSchema), asyncHandler(async (req, res) => {
  const { from, to, groupBy } = req.query;
  const start = from || new Date(new Date().setDate(new Date().getDate() - 30));
  const end = to || new Date();
  end.setHours(23, 59, 59, 999);
  const dateWhere = { gte: start, lte: end };
  const formatDate = (date) => groupBy === 'year'
    ? String(date.getFullYear())
    : groupBy === 'month'
      ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
      : date.toISOString().slice(0, 10);
  const [userRows, jobRows, applicationRows] = await prisma.$transaction([
    prisma.user.findMany({ where: { createdAt: dateWhere }, select: { createdAt: true, role: true, status: true } }),
    prisma.job.findMany({ where: { createdAt: dateWhere }, select: { createdAt: true, status: true } }),
    prisma.application.findMany({ where: { appliedAt: dateWhere }, select: { appliedAt: true, status: true } })
  ]);
  const seriesMap = new Map();
  const add = (date, category, status) => {
    const key = formatDate(date);
    if (!seriesMap.has(key)) seriesMap.set(key, { period: key, users: {}, jobs: {}, applications: {} });
    const bucket = seriesMap.get(key)[category];
    bucket[status] = (bucket[status] || 0) + 1;
  };
  userRows.forEach((row) => add(row.createdAt, 'users', `${row.role}_${row.status}`));
  jobRows.forEach((row) => add(row.createdAt, 'jobs', row.status));
  applicationRows.forEach((row) => add(row.appliedAt, 'applications', row.status));
  const [users, candidates, recruiters, companies, jobs, applications, pendingJobs] = await prisma.$transaction([
    prisma.user.count(),
    prisma.user.count({ where: { role: 'CANDIDATE' } }),
    prisma.user.count({ where: { role: 'RECRUITER' } }),
    prisma.company.count(),
    prisma.job.count(),
    prisma.application.count(),
    prisma.job.count({ where: { status: 'PENDING' } })
  ]);
  res.json({ success: true, data: { users, candidates, recruiters, companies, jobs, applications, pendingJobs, from: start, to: end, groupBy, series: [...seriesMap.values()].sort((a, b) => a.period.localeCompare(b.period)) } });
}));

router.get('/users', validate(listSchema), asyncHandler(async (req, res) => {
  const { search, role, status, page, limit } = req.query;
  const where = {
    ...(role ? { role } : {}),
    ...(status ? { status } : {}),
    ...(search ? { OR: [{ email: { contains: search } }, { fullName: { contains: search } }] } : {})
  };
  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      select: { id: true, email: true, fullName: true, phone: true, role: true, status: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.user.count({ where })
  ]);
  res.json({ success: true, data: { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/users/:id', validate(idSchema), asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: {
      id: true, email: true, fullName: true, phone: true, role: true, status: true, createdAt: true,
      candidate: { include: { skills: { include: { skill: true } }, educations: true, experiences: true, projects: true, resumes: { select: { id: true, fileName: true, mimeType: true, size: true, isDefault: true, createdAt: true } } } },
      recruiter: { include: { company: true } }
    }
  });
  if (!user) throw new ApiError(404, 'Không tìm thấy tài khoản');
  res.json({ success: true, data: user });
}));

router.get('/audit-logs', validate(auditSchema), asyncHandler(async (req, res) => {
  const { action, entity, userId, from, to, page, limit } = req.query;
  const where = {
    ...(action ? { action } : {}),
    ...(entity ? { entity } : {}),
    ...(userId ? { userId } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {})
  };
  const [items, total] = await prisma.$transaction([
    prisma.auditLog.findMany({ where, include: { user: { select: { id: true, fullName: true, email: true } } }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.auditLog.count({ where })
  ]);
  res.json({ success: true, data: { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.patch('/users/:id/status', validate(userStatusSchema), asyncHandler(async (req, res) => {
  if (req.params.id === req.user.id) throw new ApiError(400, 'Không thể thay đổi trạng thái tài khoản đang đăng nhập');
  const updated = await prisma.$transaction(async (transaction) => {
    const [user] = await transaction.$queryRaw`SELECT id, \`role\`, status FROM users WHERE id = ${req.params.id} FOR UPDATE`;
    if (!user) throw new ApiError(404, 'Không tìm thấy tài khoản');
    if (user.role === 'ADMIN') {
      throw new ApiError(403, 'Không thể thay đổi trạng thái tài khoản quản trị viên.', { code: 'ADMIN_STATUS_CHANGE_FORBIDDEN' });
    }

    const result = await transaction.user.update({
      where: { id: user.id },
      data: { status: req.body.status, tokenVersion: { increment: 1 } },
      select: { id: true, email: true, fullName: true, role: true, status: true }
    });
    await transaction.auditLog.create({
      data: { userId: req.user.id, action: 'USER_STATUS_UPDATED', entity: 'User', entityId: user.id, metadata: { fromStatus: user.status, toStatus: req.body.status } }
    });
    await transaction.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await transaction.authSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return result;
  });
  res.json({ success: true, data: updated });
}));

router.get('/companies', validate(companyListSchema), asyncHandler(async (req, res) => {
  const { search, status, sort, page, limit } = req.query;
  const where = { ...(search ? { name: { contains: search } } : {}), ...(status ? { status } : {}) };
  const orderBy = sort === 'oldest' ? { createdAt: 'asc' } : sort === 'name_asc' ? { name: 'asc' } : sort === 'name_desc' ? { name: 'desc' } : { createdAt: 'desc' };
  const [items, total] = await prisma.$transaction([
    prisma.company.findMany({
      where,
      select: { id: true, name: true, logoUrl: true, address: true, industry: true, status: true, verificationStatus: true, statusReason: true, statusChangedAt: true, createdAt: true, updatedAt: true, _count: { select: { recruiters: true, jobs: true } } },
      orderBy,
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.company.count({ where })
  ]);
  res.json({ success: true, data: { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/companies/:id', validate(idSchema), asyncHandler(async (req, res) => {
  const company = await prisma.company.findUnique({
    where: { id: req.params.id },
    select: {
      id: true, name: true, description: true, website: true, logoUrl: true, address: true, employeeCount: true, industry: true,
      status: true, verificationStatus: true, statusReason: true, statusChangedAt: true, createdAt: true, updatedAt: true,
      recruiters: { select: { id: true, jobTitle: true, user: { select: { id: true, fullName: true, email: true, status: true, createdAt: true } } } },
      jobs: { select: { id: true, title: true, status: true, createdAt: true, updatedAt: true, _count: { select: { applications: true } } }, orderBy: { updatedAt: 'desc' }, take: 50 },
      _count: { select: { recruiters: true, jobs: true, reports: true } }
    }
  });
  if (!company) throw new ApiError(404, 'Không tìm thấy doanh nghiệp');
  const history = await prisma.auditLog.findMany({ where: { entity: 'Company', entityId: company.id }, select: { id: true, action: true, metadata: true, createdAt: true, user: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' }, take: 50 });
  res.json({ success: true, data: { ...company, history } });
}));

router.patch('/companies/:id/status', validate(companyStatusSchema), asyncHandler(async (req, res) => {
  const { status, reason, expectedUpdatedAt } = req.body;
  const company = await prisma.company.findUnique({ where: { id: req.params.id } });
  if (!company) throw new ApiError(404, 'Không tìm thấy doanh nghiệp');
  const normalizedReason = status === 'SUSPENDED' ? reason : null;
  if (company.status === status && (company.statusReason || null) === normalizedReason) {
    return res.json({ success: true, data: company, meta: { idempotent: true } });
  }
  const updated = await prisma.$transaction(async (transaction) => {
    const changed = await transaction.company.updateMany({ where: { id: company.id, updatedAt: expectedUpdatedAt }, data: { status, statusReason: normalizedReason, statusChangedAt: new Date() } });
    if (changed.count !== 1) throw new ApiError(409, 'Doanh nghiệp đã được quản trị viên khác cập nhật, vui lòng tải lại');
    const result = await transaction.company.findUnique({ where: { id: company.id } });
    const metadata = { fromStatus: company.status, toStatus: status, reason: normalizedReason };
    if (company.status === 'SUSPENDED' && status === 'ACTIVE' && reason) metadata.restoreNote = reason;
    const recruiters = await transaction.recruiter.findMany({ where: { companyId: company.id }, select: { userId: true } });
    await lockAdminEffectUsers(transaction, [req.user.id, ...recruiters.map(({ userId }) => userId)]);
    await transaction.auditLog.create({ data: { userId: req.user.id, action: 'COMPANY_STATUS_UPDATED', entity: 'Company', entityId: company.id, metadata } });
    if (recruiters.length) await transaction.notification.createMany({ data: recruiters.map(({ userId }) => ({ userId, type: 'COMPANY_STATUS', title: status === 'SUSPENDED' ? 'Doanh nghiệp đã bị đình chỉ' : 'Doanh nghiệp đã được khôi phục', content: status === 'SUSPENDED' ? `Doanh nghiệp ${company.name} đã bị đình chỉ. Lý do: ${normalizedReason}` : `Doanh nghiệp ${company.name} đã được phép hoạt động trở lại.`, link: '/recruiter?section=company' })) });
    return result;
  });
  res.json({ success: true, data: updated });
}));

router.get('/jobs', validate(jobListSchema), asyncHandler(async (req, res) => {
  const { search, status, sort, page, limit } = req.query;
  const where = {
    ...(status ? { status } : {}),
    ...(search ? { OR: [{ title: { contains: search } }, { company: { name: { contains: search } } }] } : {})
  };
  const [items, total] = await prisma.$transaction([
    prisma.job.findMany({
      where,
      select: { id: true, companyId: true, title: true, description: true, location: true, employmentType: true, minSalary: true, maxSalary: true, status: true, moderationNote: true, deadline: true, createdAt: true, updatedAt: true, requiredYearsExperience: true, requiresCv: true, ...jobCategoryInclude, company: { select: { id: true, name: true, status: true } }, skills: { select: { isRequired: true, skill: { select: { id: true, name: true } } } }, _count: { select: { applications: true } } },
      orderBy: sort === 'updated_asc' ? { updatedAt: 'asc' } : sort === 'created_desc' ? { createdAt: 'desc' } : { updatedAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.job.count({ where })
  ]);
  res.json({ success: true, data: { items: items.map(job => withJobCategory(job.moderationNote === demoModerationNote
    ? publicDemoJob(job) : job)), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.patch('/jobs/:id/moderation', validate(moderationSchema), asyncHandler(async (req, res) => {
  const { status, note, expectedUpdatedAt } = req.body;
  const jobId = req.params.id;
  const owner = await prisma.job.findUnique({ where: { id: jobId }, select: { companyId: true } });
  if (!owner) throw new ApiError(404, 'Không tìm thấy tin tuyển dụng');
  const normalizedNote = note || null;
  if (normalizedNote?.trim().toUpperCase() === demoModerationNote) {
    throw new ApiError(400, 'Ghi chú sử dụng giá trị dành riêng cho hệ thống');
  }
  const { job: updated, idempotent } = await prisma.$transaction(async (transaction) => {
    const control = status === 'PUBLISHED' ? await lockPublicationControl(transaction) : null;
    // Company status and verification writers must wait for this shared lock.
    // Keep the same Company -> Job order as Apply and Talent Invitation.
    const [company] = await transaction.$queryRaw`
      SELECT id, status, verification_status AS verificationStatus, verification_source AS verificationSource,
        verification_version AS verificationVersion
      FROM companies WHERE id = ${owner.companyId} FOR SHARE`;
    if (!company) throw new ApiError(409, 'Doanh nghiệp của tin tuyển dụng đã thay đổi, vui lòng tải lại');
    const [job] = await transaction.$queryRaw`
      SELECT id, company_id AS companyId, title, status, moderation_note AS moderationNote, updated_at AS updatedAt,
        deadline, job_category_id AS jobCategoryId
      FROM jobs WHERE id = ${jobId} AND company_id = ${company.id} FOR UPDATE`;
    if (!job) throw new ApiError(409, 'Tin tuyển dụng đã thay đổi, vui lòng tải lại');
    const demo = status === 'PUBLISHED' && await canPublishBatchDemo(transaction, company, job.id);
    const storedNote = demo ? demoModerationNote : normalizedNote;
    if (job.status === status && (job.moderationNote || null) === storedNote) {
      const existing = await transaction.job.findUnique({ where: { id: job.id }, include: { ...jobCategoryInclude, company: { select: { id: true, name: true, status: true, verificationStatus: true } } } });
      return { job: existing, idempotent: true };
    }
    if (job.status !== 'PENDING') throw new ApiError(409, 'Tin tuyển dụng đã được xử lý, vui lòng tải lại');
    if (status === 'PUBLISHED' && company.status !== 'ACTIVE') throw new ApiError(409, 'Không thể duyệt tin của doanh nghiệp đang bị đình chỉ');
    if (status === 'PUBLISHED' && !demo && company.verificationStatus !== 'VERIFIED') throw new ApiError(409, 'Không thể duyệt tin của doanh nghiệp chưa xác minh');
    if (demo) {
      if (job.deadline && job.deadline.getTime() < Date.now()) throw new ApiError(409, 'Tin tuyển dụng đã hết hạn');
      await requireActiveCategory(transaction, job.jobCategoryId);
    }
    if (job.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new ApiError(409, 'Tin tuyển dụng đã được quản trị viên khác xử lý, vui lòng tải lại');
    }
    const changed = await transaction.job.updateMany({
      where: { id: job.id, companyId: company.id, status: 'PENDING', updatedAt: expectedUpdatedAt },
      data: { status, moderationNote: storedNote, updatedAt: nextUpdatedAt(expectedUpdatedAt) }
    });
    if (changed.count !== 1) throw new ApiError(409, 'Tin tuyển dụng đã được quản trị viên khác xử lý, vui lòng tải lại');
    if (!demo) await captureJobPublication(transaction, control, job.id);
    const result = await transaction.job.findUnique({ where: { id: job.id }, include: { company: true, ...jobCategoryInclude } });
    const recruiters = demo ? [] : await transaction.recruiter.findMany({ where: { companyId: job.companyId }, select: { userId: true } });
    const followers = status === 'PUBLISHED' && !demo ? await transaction.companyFollow.findMany({
      where: { companyId: job.companyId }, select: { candidate: { select: { userId: true } } }
    }) : [];
    await lockAdminEffectUsers(transaction, [req.user.id, ...recruiters.map(({ userId }) => userId),
      ...followers.map(({ candidate }) => candidate.userId)]);
    if (recruiters.length) {
      await transaction.notification.createMany({
        data: recruiters.map(({ userId }) => ({
          userId,
          type: 'JOB_MODERATION',
          title: status === 'PUBLISHED' ? 'Tin tuyển dụng đã được duyệt' : 'Tin tuyển dụng bị từ chối',
          content: `Tin "${job.title}" ${status === 'PUBLISHED' ? 'đã được đăng' : 'bị từ chối'} bởi quản trị viên.`,
          link: `/recruiter?section=jobs&jobId=${job.id}`
        }))
      });
    }
    if (followers.length) {
      await transaction.notification.createMany({ data: followers.map(({ candidate }) => ({ userId: candidate.userId, type: 'NEW_COMPANY_JOB', title: 'Công ty bạn theo dõi có việc mới', content: `${job.title} đang tuyển dụng tại công ty bạn theo dõi.`, link: `/jobs/${job.id}` })) });
    }
    await transaction.auditLog.create({
      data: { userId: req.user.id, action: 'JOB_MODERATION_UPDATED', entity: 'Job', entityId: job.id,
        metadata: { fromStatus: job.status, toStatus: status, note: normalizedNote, ...(demo && { devDemo: true }) } }
    });
    return { job: result, idempotent: false };
  }, { isolationLevel: 'ReadCommitted' });
  res.json({ success: true, data: withJobCategory(updated), ...(idempotent ? { meta: { idempotent } } : {}) });
}));

router.get('/reports', validate(reportListSchema), asyncHandler(async (req, res) => {
  const { search, status, targetType, page, limit } = req.query;
  const where = {
    ...(status ? { status } : {}),
    ...(targetType ? { targetType } : {}),
    ...(search ? { OR: [{ description: { contains: search } }, { job: { title: { contains: search } } }, { company: { name: { contains: search } } }] } : {})
  };
  const [items, total] = await prisma.$transaction([
    prisma.report.findMany({ where, select: { id: true, targetType: true, reason: true, description: true, status: true, resolutionNote: true, createdAt: true, updatedAt: true, resolvedAt: true, reporter: { select: { id: true, fullName: true, email: true, role: true } }, resolvedBy: { select: { id: true, fullName: true } }, job: { select: { id: true, title: true, status: true, company: { select: { id: true, name: true } } } }, company: { select: { id: true, name: true, status: true } } }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.report.count({ where })
  ]);
  res.json({ success: true, data: { items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
}));

router.get('/reports/:id', validate(idSchema), asyncHandler(async (req, res) => {
  const report = await prisma.report.findUnique({ where: { id: req.params.id }, select: { id: true, targetType: true, reason: true, description: true, status: true, resolutionNote: true, createdAt: true, updatedAt: true, resolvedAt: true, reporter: { select: { id: true, fullName: true, email: true, role: true, status: true } }, resolvedBy: { select: { id: true, fullName: true } }, job: { select: { id: true, title: true, description: true, status: true, updatedAt: true, company: { select: { id: true, name: true, status: true } } } }, company: { select: { id: true, name: true, description: true, status: true, updatedAt: true } } } });
  if (!report) throw new ApiError(404, 'Không tìm thấy báo cáo');
  const history = await prisma.auditLog.findMany({ where: { entity: 'Report', entityId: report.id }, select: { id: true, action: true, metadata: true, createdAt: true, user: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' } });
  res.json({ success: true, data: { ...report, history } });
}));

router.patch('/reports/:id/status', validate(reportStatusSchema), asyncHandler(async (req, res) => {
  const { status, note, expectedUpdatedAt } = req.body;
  const report = await prisma.report.findUnique({ where: { id: req.params.id } });
  if (!report) throw new ApiError(404, 'Không tìm thấy báo cáo');
  const normalizedNote = note || null;
  if (report.status === status && (report.resolutionNote || null) === normalizedNote) return res.json({ success: true, data: report, meta: { idempotent: true } });
  const allowed = report.status === 'PENDING' ? ['REVIEWING', 'RESOLVED', 'REJECTED'] : report.status === 'REVIEWING' ? ['RESOLVED', 'REJECTED'] : [];
  if (!allowed.includes(status)) throw new ApiError(409, 'Báo cáo không thể chuyển sang trạng thái này');
  const updated = await updateReportStatusAtomic({ report, status, normalizedNote, expectedUpdatedAt, adminUserId: req.user.id });
  res.json({ success: true, data: updated });
}));

router.get('/reviews', validate(reviewListSchema), asyncHandler(async (req, res) => {
  const data = await listReviews(prisma, req.query.status);
  res.set('Cache-Control', 'private, no-store').json({ success: true, data });
}));

router.patch('/reviews/:id/moderation', validate(reviewModerationSchema), asyncHandler(async (req, res) => {
  const data = await moderateReview(prisma, req.params.id, req.user.id, req.body);
  res.set('Cache-Control', 'private, no-store').json({ success: true, data });
}));

module.exports = router;
module.exports.updateReportStatusAtomic = updateReportStatusAtomic;
