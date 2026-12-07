const { z } = require('zod');
const prisma = require('../config/prisma');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { authenticate, authorize, requireActiveRecruiterCompany } = require('../middleware/auth');
const ApiError = require('../utils/apiError');
const multer = require('multer');
const path = require('path');
const storage = require('../storage/localStorage');
const { validLogo } = require('../storage/fileValidation');
const { jobCategoryInclude, withJobCategory } = require('../services/jobWrite.service');
const { publicJobEligibility } = require('../services/publicJobEligibility.service');
const demo = require('../services/demoApplicationLocal.service');
const { demoModerationNote, publicDemoJob, legacyTestCompanyExclusion } = require('../services/batchDemoPublication.service');
const { parseLicense, requestSummary, requestDetails, sendLicense } = require('../services/companyVerificationDocument.service');
const {
  verificationKinds, verificationRequestBody, taxCodeSchema, requestIdentity, describeVerificationRequest,
  legalVerificationState, buildLegalProposal,
} = require('../services/companyLegalVerification.service');
const { reviewBody, expectedVersion, getOwnReview, createReview, resubmitReview } = require('../services/companyReview.service');

const idSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const reviewSchema = idSchema.extend({ body: reviewBody });
const resubmitReviewSchema = idSchema.extend({ body: reviewBody.extend({ expectedVersion }) });
const httpUrl = z.string().url().refine((value) => ['http:', 'https:'].includes(new URL(value).protocol), 'URL phải dùng http hoặc https');

const updateSchema = z.object({
  body: z.object({
    name: z.string().min(2).max(180),
    description: z.string().max(20000).optional(),
    website: httpUrl.optional(),
    address: z.string().max(255).nullable().optional(),
    taxCode: taxCodeSchema.nullable().optional(),
    employeeCount: z.coerce.number().int().nonnegative().nullable().optional(),
    industry: z.string().max(150).nullable().optional()
  }),
  params: z.object({}),
  query: z.object({})
});

const verificationRequestSchema = z.object({
  body: verificationRequestBody,
  params: z.object({}),
  query: z.object({})
});

const router = require('express').Router();
const listSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    search: z.string().trim().max(180).optional(),
    industry: z.string().trim().max(150).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(24).default(12)
  })
});
const allowedLogoTypes = new Map([
  ['image/jpeg', ['.jpg', '.jpeg']],
  ['image/png', ['.png']]
]);
const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    const extensions = allowedLogoTypes.get(file.mimetype);
    if (!extensions?.includes(path.extname(file.originalname).toLowerCase())) {
      return callback(new ApiError(400, 'Logo chỉ được phép ở định dạng JPG hoặc PNG'));
    }
    callback(null, true);
  }
});

function hasValidLogoSignature(fileOrBuffer, mimeType) {
  const buffer = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : require('fs').readFileSync(fileOrBuffer);
  return validLogo(buffer, mimeType);
}

router.get('/me', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({
    where: { userId: req.user.id }, include: { company: { omit: { taxCode: false } } }
  });
  if (!recruiter) return res.status(403).json({ success: false, message: 'Tài khoản chưa được liên kết với nhà tuyển dụng' });
  const legalVerification = await legalVerificationState(prisma, recruiter.company);
  const demoRecruitment = Boolean(await demo.approvedCompany(prisma, recruiter.company.id, req.user.id));
  res.set('Cache-Control', 'private, no-store').json({ success: true, data: { ...recruiter.company, legalVerification, demoRecruitment } });
}));

router.get('/me/verification-requests', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id }, select: { companyId: true } });
  if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với doanh nghiệp');
  const requests = await prisma.companyVerificationRequest.findMany({
    where: { companyId: recruiter.companyId },
    select: { ...requestSummary, requestKey: true },
    orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    take: 20
  });
  res.set('Cache-Control', 'private, no-store').json({ success: true, data: requests.map(describeVerificationRequest) });
}));

router.get('/me/verification-requests/:id/license', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, validate(idSchema), asyncHandler(async (req, res) => {
  await sendLicense(prisma, { id: req.params.id, companyId: req.recruiter.companyId, company: { status: 'ACTIVE' } }, res);
}));

router.post('/me/verification-requests', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, parseLicense, validate(verificationRequestSchema), asyncHandler(async (req, res) => {
  const { companyId } = req.recruiter;
  const { kind, expectedVerificationVersion } = req.body;
  const initial = kind === verificationKinds.INITIAL;
  const licensePdf = req.file?.buffer ?? null;
  const licenseFileName = req.licenseFileName ?? null;
  if (!initial && !licensePdf) throw new ApiError(422, 'Vui lòng chọn giấy phép kinh doanh');
  const identity = requestIdentity(companyId, req.body, licenseFileName, licensePdf);

  const result = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR UPDATE`;
    const company = await transaction.company.findUnique({ where: { id: companyId }, omit: { taxCode: false } });
    if (!company || company.status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ hoạt động');
    const [owner] = await transaction.$queryRaw`
      SELECT id FROM recruiters WHERE user_id = ${req.user.id} AND company_id = ${companyId} FOR SHARE`;
    if (!owner) throw new ApiError(403, 'Bạn không quản lý hồ sơ doanh nghiệp này');

    // All modes share a UUID namespace within the company, even when their storage keys differ.
    const prior = await transaction.companyVerificationRequest.findFirst({
      where: { companyId, OR: identity.family },
      select: { ...requestDetails, ...(initial && { licensePdf: true }) },
    });
    if (prior) {
      const { licensePdf: previousPdf, ...request } = prior;
      const samePdf = licensePdf === null ? !previousPdf : previousPdf && Buffer.from(previousPdf).equals(licensePdf);
      if (request.requestKey !== identity.key || request.companyVersion !== expectedVerificationVersion + 1
        || (initial && (request.licenseFileName !== licenseFileName || !samePdf))) {
        throw new ApiError(409, 'Yêu cầu đã được dùng cho một lần gửi khác. Vui lòng tải lại hồ sơ.', { code: 'COMPANY_VERIFICATION_REPLAY_CONFLICT' });
      }
      return { request, idempotent: true };
    }

    if (initial && company.verificationStatus === 'VERIFIED') {
      throw new ApiError(409, 'Doanh nghiệp đã được xác minh');
    }
    const allowedStatuses = initial ? ['UNVERIFIED', 'REJECTED'] : ['VERIFIED'];
    if (company.verificationVersion !== expectedVerificationVersion || !allowedStatuses.includes(company.verificationStatus)) {
      throw new ApiError(409, 'Trạng thái xác minh vừa thay đổi, vui lòng tải lại');
    }
    const pending = await transaction.companyVerificationRequest.findFirst({
      where: { companyId, status: 'PENDING' }, select: { id: true }
    });
    if (pending) throw new ApiError(409, 'Doanh nghiệp đã có yêu cầu đang chờ duyệt');

    if (initial && !company.name?.trim()) {
      throw new ApiError(422, 'Vui lòng lưu tên doanh nghiệp trước khi gửi xác minh');
    }
    if (initial && company.taxCode?.trim() && !taxCodeSchema.safeParse(company.taxCode).success) {
      throw new ApiError(422, 'Vui lòng cập nhật mã số thuế đã lưu về đúng định dạng');
    }
    const proposal = initial ? company : await buildLegalProposal(transaction, company, req.body);
    const nextVersion = company.verificationVersion + 1;
    const changed = await transaction.company.updateMany({
      where: { id: companyId, status: 'ACTIVE', verificationVersion: company.verificationVersion, verificationStatus: company.verificationStatus },
      data: {
        verificationVersion: nextVersion,
        ...(initial && { verificationStatus: 'PENDING', verifiedAt: null, verificationSource: null }),
      },
    });
    if (changed.count !== 1) throw new ApiError(409, 'Trạng thái xác minh vừa thay đổi, vui lòng tải lại');
    const request = await transaction.companyVerificationRequest.create({
      data: {
        companyId,
        submittedByUserId: req.user.id,
        companyName: proposal.name,
        taxCode: initial ? proposal.taxCode?.trim() || null : proposal.taxCode,
        licenseFileName,
        licensePdf,
        website: company.website,
        address: initial ? proposal.address?.trim() || null : proposal.address,
        industry: company.industry,
        description: company.description,
        requestKey: identity.key,
        companyVersion: nextVersion
      },
      select: requestDetails
    });
    await transaction.auditLog.create({
      data: { userId: req.user.id, action: 'COMPANY_VERIFICATION_SUBMITTED', entity: 'CompanyVerificationRequest',
        entityId: request.id, metadata: { companyId, companyVersion: nextVersion, kind } },
    });
    const admins = await transaction.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true } });
    if (admins.length) await transaction.notification.createMany({ data: admins.map(({ id }) => ({
      userId: id, type: 'COMPANY_VERIFICATION',
      title: initial ? 'Yêu cầu xác minh doanh nghiệp mới' : 'Yêu cầu cập nhật hồ sơ pháp lý',
      content: `${company.name} đã gửi yêu cầu xác minh.`, link: '/admin?section=verification'
    })) });
    return { request, idempotent: false };
  });
  res.set('Cache-Control', 'private, no-store').status(result.idempotent ? 200 : 201)
    .json({ success: true, data: describeVerificationRequest(result.request), meta: { idempotent: result.idempotent } });
}));

router.get('/', validate(listSchema), asyncHandler(async (req, res) => {
  const { search, industry, page, limit } = req.query;
  const activeJobs = publicJobEligibility(new Date(), { includeDemo: true });
  const eligibleCompanies = {
    status: 'ACTIVE',
    ...legacyTestCompanyExclusion(),
    jobs: { some: activeJobs }
  };
  const where = {
    ...eligibleCompanies,
    ...(search ? { OR: [{ name: { contains: search } }, { industry: { contains: search } }, { address: { contains: search } }] } : {}),
    ...(industry ? { industry: { equals: industry } } : {})
  };
  const [items, total, industries] = await prisma.$transaction([
    prisma.company.findMany({
      where,
      select: {
        id: true, name: true, description: true, logoUrl: true, address: true,
        employeeCount: true, industry: true,
        jobs: { where: { ...activeJobs, moderationNote: demoModerationNote }, take: 1,
          select: { id: true, companyId: true, moderationNote: true } },
        _count: { select: { jobs: { where: activeJobs } } }
      },
      orderBy: [{ jobs: { _count: 'desc' } }, { name: 'asc' }],
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.company.count({ where }),
    prisma.company.findMany({
      where: { ...eligibleCompanies, industry: { not: null } },
      distinct: ['industry'],
      select: { industry: true },
      orderBy: { industry: 'asc' }
    })
  ]);
  res.json({
    success: true,
    data: {
      items: items.map(({ _count, jobs, ...company }) => ({ ...company, activeJobCount: _count.jobs,
        ...(jobs.some(job => publicDemoJob(job).isDevDemo) && { isDevDemo: true }) })),
      industries: industries.map(({ industry: value }) => value).filter(Boolean),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    }
  });
}));

router.post('/:id/follow', authenticate, authorize('CANDIDATE'), validate(idSchema), asyncHandler(async (req, res) => {
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id } });
  const company = await prisma.company.findFirst({ where: { id: req.params.id, status: 'ACTIVE' } });
  if (!candidate || !company) return res.status(404).json({ success: false, message: 'Không tìm thấy công ty' });
  const follow = await prisma.companyFollow.upsert({ where: { candidateId_companyId: { candidateId: candidate.id, companyId: company.id } }, create: { candidateId: candidate.id, companyId: company.id }, update: {} });
  res.json({ success: true, data: { following: true, follow } });
}));

router.delete('/:id/follow', authenticate, authorize('CANDIDATE'), validate(idSchema), asyncHandler(async (req, res) => {
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id } });
  await prisma.companyFollow.deleteMany({ where: { candidateId: candidate?.id || 0, companyId: req.params.id } });
  res.json({ success: true, data: { following: false } });
}));

router.get('/:id/following', authenticate, authorize('CANDIDATE'), validate(idSchema), asyncHandler(async (req, res) => {
  const candidate = await prisma.candidate.findUnique({ where: { userId: req.user.id } });
  const follow = await prisma.companyFollow.findUnique({ where: { candidateId_companyId: { candidateId: candidate?.id || 0, companyId: req.params.id } } });
  res.json({ success: true, data: { following: Boolean(follow) } });
}));

router.get('/:id/reviews/me', authenticate, authorize('CANDIDATE'), validate(idSchema), asyncHandler(async (req, res) => {
  const data = await getOwnReview(prisma, req.params.id, req.user.id);
  res.set('Cache-Control', 'private, no-store').json({ success: true, data });
}));

router.post('/:id/reviews', authenticate, authorize('CANDIDATE'), validate(reviewSchema), asyncHandler(async (req, res) => {
  const data = await createReview(prisma, req.params.id, req.user.id, req.body);
  res.set('Cache-Control', 'private, no-store').status(201).json({ success: true, data });
}));

router.patch('/:id/reviews/me', authenticate, authorize('CANDIDATE'), validate(resubmitReviewSchema), asyncHandler(async (req, res) => {
  const data = await resubmitReview(prisma, req.params.id, req.user.id, req.body);
  res.set('Cache-Control', 'private, no-store').json({ success: true, data });
}));

router.get('/:id', validate(idSchema), asyncHandler(async (req, res) => {
  const company = await prisma.company.findFirst({
    where: { id: req.params.id, status: 'ACTIVE' },
    select: {
      id: true, name: true, description: true, website: true, logoUrl: true,
      address: true, employeeCount: true, industry: true, verificationStatus: true,
      jobs: {
        where: publicJobEligibility(new Date(), { includeDemo: true }),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, companyId: true, title: true, description: true, location: true, employmentType: true, moderationNote: true,
          minSalary: true, maxSalary: true, requiredYearsExperience: true, deadline: true, createdAt: true, updatedAt: true,
          jobCategoryId: true, ...jobCategoryInclude,
          skills: { select: { jobId: true, skillId: true, isRequired: true, skill: { select: { id: true, name: true } } } },
          _count: { select: { applications: true } }
        }
      },
      reviews: { where: { status: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { id: true, rating: true, title: true, pros: true, cons: true, isAnonymous: true, createdAt: true, user: { select: { id: true, fullName: true } } } },
      _count: { select: { followers: true } }
    }
  });
  if (!company) return res.status(404).json({ success: false, message: 'Không tìm thấy công ty' });
  const reviews = company.reviews.map(({ user, ...review }) => ({ ...review, author: review.isAnonymous ? null : { id: user.id, fullName: user.fullName } }));
  const averageRating = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : null;
  const { id, name, description, website, logoUrl, address, employeeCount, industry, verificationStatus } = company;
  const jobs = company.jobs.map(({ _count, ...job }) => withJobCategory({ ...publicDemoJob(job), applicantCount: _count.applications }));
  res.json({ success: true, data: {
    id, name, description, website, logoUrl, address, employeeCount, industry,
    isVerified: verificationStatus === 'VERIFIED',
    ...(jobs.some(job => job.isDevDemo) && { isDevDemo: true }),
    reviews, averageRating, followerCount: company._count.followers,
    jobs
  } });
}));

router.patch('/me', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, validate(updateSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({
    where: { userId: req.user.id },
    include: { company: { select: {
      status: true, verificationStatus: true, verificationVersion: true, name: true, taxCode: true, address: true
    } } }
  });
  if (!recruiter) return res.status(403).json({ success: false, message: 'Tài khoản chưa được liên kết với nhà tuyển dụng' });
  const { status, verificationStatus, verificationVersion } = recruiter.company;
  if (status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể cập nhật hồ sơ');
  if (verificationStatus === 'PENDING') throw new ApiError(409, 'Hồ sơ đang được xét duyệt; vui lòng chờ kết quả trước khi chỉnh sửa');
  if (verificationStatus === 'VERIFIED' && ['name', 'taxCode', 'address'].some((field) =>
    req.body[field] !== undefined && req.body[field] !== recruiter.company[field])) {
    throw new ApiError(409, 'Tên công ty, mã số thuế và địa chỉ đã xác minh không thể thay đổi.', { code: 'COMPANY_VERIFIED_IDENTITY_LOCKED' });
  }
  let changed;
  try {
    changed = await prisma.company.updateMany({
      where: { id: recruiter.companyId, status, verificationStatus, verificationVersion },
      data: req.body
    });
  } catch (error) {
    // Profile updates can only change one unique field: the tax code.
    if (error.code === 'P2002') {
      throw new ApiError(409, 'Mã số thuế này đã được sử dụng bởi doanh nghiệp khác.', { code: 'COMPANY_TAX_CODE_ALREADY_USED' });
    }
    throw error;
  }
  if (changed.count !== 1) throw new ApiError(409, 'Trạng thái xác minh vừa thay đổi, vui lòng tải lại');
  const company = await prisma.company.findUnique({ where: { id: recruiter.companyId }, omit: { taxCode: false } });
  res.set('Cache-Control', 'private, no-store').json({ success: true, data: { ...company, legalVerification: await legalVerificationState(prisma, company) } });
}));

router.post('/me/logo', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, (req, res, next) => {
  logoUpload.single('file')(req, res, (error) => {
    if (!error) return next();
    return res.status(400).json({ success: false, message: error.message || 'Logo không hợp lệ' });
  });
}, asyncHandler(async (req, res) => {
  let newKey;
  let logoCommitted = false;
  try {
    if (!req.file) throw new ApiError(400, 'Vui lòng chọn logo');
    if (!hasValidLogoSignature(req.file.buffer, req.file.mimetype)) throw new ApiError(400, 'Nội dung logo không đúng định dạng');
    const recruiter = await prisma.recruiter.findUnique({
      where: { userId: req.user.id },
      include: { company: { select: { status: true, verificationStatus: true, verificationVersion: true, logoUrl: true } } }
    });
    if (!recruiter) throw new ApiError(403, 'Tài khoản chưa được liên kết với nhà tuyển dụng');
    const { status, verificationStatus, verificationVersion, logoUrl } = recruiter.company;
    if (status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể cập nhật biểu trưng');
    if (verificationStatus === 'PENDING') throw new ApiError(409, 'Hồ sơ đang được xét duyệt; vui lòng chờ kết quả trước khi thay đổi biểu trưng');
    newKey = storage.createKey(req.file.mimetype === 'image/png' ? '.png' : '.jpg');
    await storage.put(storage.namespaces.logos, newKey, req.file.buffer);
    const changed = await prisma.company.updateMany({
      where: { id: recruiter.companyId, status, verificationStatus, verificationVersion, logoUrl },
      data: { logoUrl: `/assets/logos/${newKey}` }
    });
    if (changed.count !== 1) throw new ApiError(409, 'Hồ sơ doanh nghiệp vừa thay đổi. Vui lòng tải lại trước khi đổi biểu trưng.');
    logoCommitted = true;
    const company = await prisma.company.findUnique({ where: { id: recruiter.companyId }, omit: { taxCode: false } });
    if (logoUrl) {
      const remainingReferences = await prisma.company.count({ where: { logoUrl } });
      if (!remainingReferences) {
        await storage.removeManaged(storage.namespaces.logos, logoUrl).catch((error) => {
          console.error({ name: error.name, code: error.code, component: 'logo-cleanup', companyId: recruiter.companyId });
        });
      }
    }
    res.json({ success: true, data: { ...company, legalVerification: await legalVerificationState(prisma, company) } });
  } catch (error) {
    if (newKey && !logoCommitted) await storage.removeManaged(storage.namespaces.logos, newKey).catch(() => {});
    throw error;
  }
}));

module.exports = router;
module.exports.hasValidLogoSignature = hasValidLogoSignature;
