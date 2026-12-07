const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const prisma = require('../config/prisma');
const { ordinaryJobWhere } = require('../services/demoApplicationLocal.service');
const ApiError = require('../utils/apiError');
const asyncHandler = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { authenticate, authorize, requireActiveRecruiterCompany, requireVerifiedRecruiterCompany,
  accessSessionUser, recruiterCompanyAccess } = require('../middleware/auth');

const messageFields = { id: true, conversationId: true, senderUserId: true, content: true, readAt: true, createdAt: true };
const messageReceipt = { ...messageFields, sender: { select: { id: true, fullName: true, role: true } } };

const idSchema = z.object({
  body: z.object({}),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const messageSchema = z.object({
  body: z.object({ content: z.string().trim().min(1).max(2000),
    clientMessageId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).optional() }),
  params: z.object({ id: z.coerce.number().int().positive() }),
  query: z.object({})
});
const sendMessageLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user.id),
  message: { success: false, message: 'Bạn đã gửi quá nhiều tin nhắn trong giờ này' }
});

function stripHtml(value) {
  return value.replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|amp|quot|#39);/gi, (entity) => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" }[entity.toLowerCase()] || entity)).trim();
}

async function participant(conversationId, user) {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { application: { include: { candidate: true, job: true } } }
  });
  if (!conversation) throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện');
  if (user.role === 'CANDIDATE' && conversation.application.candidate.userId !== user.id) throw new ApiError(403, 'Bạn không có quyền truy cập cuộc trò chuyện này');
  if (user.role === 'RECRUITER') {
    const recruiter = await prisma.recruiter.findUnique({ where: { userId: user.id } });
    if (!recruiter || recruiter.companyId !== conversation.application.job.companyId) throw new ApiError(403, 'Bạn không có quyền truy cập cuộc trò chuyện này');
  }
  return conversation;
}

async function lockSendAuthority(tx, req, hint) {
  const { id: userId, role, tokenVersion } = req.user;
  const sid = req.authSession.id;
  const [user] = await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR SHARE`;
  const [session] = await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${sid} FOR SHARE`;
  const actor = user && session && await accessSessionUser({ sid, userId, tokenVersion }, tx);
  if (!actor) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
  if (actor.user.role !== role) throw new ApiError(403, 'Bạn không có quyền thực hiện thao tác này');
  const { candidateId, jobId } = hint.application;
  if (role === 'CANDIDATE') {
    const [owner] = await tx.$queryRaw`
      SELECT id FROM candidates WHERE id = ${candidateId} AND user_id = ${userId} FOR SHARE NOWAIT`;
    if (!owner) throw new ApiError(403, 'Bạn không có quyền truy cập cuộc trò chuyện này');
  } else {
    const { companyId } = hint.application.job;
    const [company] = await tx.$queryRaw`
      SELECT status, verification_status AS verificationStatus FROM companies WHERE id = ${companyId} FOR SHARE`;
    const access = recruiterCompanyAccess(company, true);
    if (access.reason === 'SUSPENDED') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ hoạt động');
    if (!access.allowed) throw new ApiError(403, 'Doanh nghiệp phải được xác minh trước khi thực hiện thao tác này',
      { code: 'COMPANY_VERIFICATION_REQUIRED', verificationStatus: access.verificationStatus });
    const [recruiter] = await tx.$queryRaw`
      SELECT id FROM recruiters WHERE user_id = ${userId} AND company_id = ${companyId} FOR SHARE NOWAIT`;
    const [job] = await tx.$queryRaw`
      SELECT id FROM jobs WHERE id = ${jobId} AND company_id = ${companyId} FOR SHARE NOWAIT`;
    if (!recruiter || !job) throw new ApiError(403, 'Bạn không có quyền truy cập cuộc trò chuyện này');
  }
  const [application] = await tx.$queryRaw`
    SELECT id FROM applications WHERE id = ${hint.applicationId} AND candidate_id = ${candidateId}
      AND job_id = ${jobId} FOR SHARE NOWAIT`;
  const [conversation] = await tx.$queryRaw`
    SELECT id FROM conversations WHERE id = ${hint.id} AND application_id = ${hint.applicationId} FOR UPDATE`;
  if (!application || !conversation) throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện');
}

const router = require('express').Router();

router.get('/unread-count', authenticate, authorize('CANDIDATE', 'RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, asyncHandler(async (req, res) => {
  const count = await prisma.message.count({
    where: {
      readAt: null,
      senderUserId: { not: req.user.id },
      conversation: {
        application: {
          OR: [
            { candidate: { userId: req.user.id } },
            { job: { company: { recruiters: { some: { userId: req.user.id } } } } }
          ]
        }
      }
    }
  });
  res.json({ success: true, data: { count } });
}));

router.get('/', authenticate, authorize('CANDIDATE', 'RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, asyncHandler(async (req, res) => {
  const where = req.user.role === 'CANDIDATE'
    ? { application: { candidate: { userId: req.user.id } } }
    : { application: { job: { company: { recruiters: { some: { userId: req.user.id } } } } } };
  const conversations = await prisma.conversation.findMany({
    where,
    include: {
      application: {
        include: {
          job: { select: { id: true, title: true, companyId: true, company: { select: { name: true } } } },
          candidate: { include: { user: { select: { id: true, fullName: true } } } }
        }
      },
      messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: messageFields },
      _count: { select: { messages: { where: { readAt: null, senderUserId: { not: req.user.id } } } } }
    },
    orderBy: { updatedAt: 'desc' }
  });
  res.json({ success: true, data: conversations.map((conversation) => ({
    id: conversation.id,
    applicationId: conversation.applicationId,
    job: conversation.application.job,
    candidate: conversation.application.candidate.user,
    lastMessage: conversation.messages[0] || null,
    unreadCount: conversation._count.messages
  })) });
}));

router.post('/applications/:id', authenticate, authorize('RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, validate(idSchema), asyncHandler(async (req, res) => {
  const recruiter = await prisma.recruiter.findUnique({ where: { userId: req.user.id } });
  const application = await prisma.application.findUnique({ where: { id: req.params.id, job: ordinaryJobWhere() }, include: { job: true } });
  if (!recruiter || !application || recruiter.companyId !== application.job.companyId) throw new ApiError(403, 'Bạn không có quyền mở cuộc trò chuyện này');
  const conversation = await prisma.conversation.upsert({
    where: { applicationId: application.id },
    update: {},
    create: { applicationId: application.id }
  });
  res.status(201).json({ success: true, data: conversation });
}));

router.get('/:id/messages', authenticate, authorize('CANDIDATE', 'RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, validate(idSchema), asyncHandler(async (req, res) => {
  const conversation = await participant(req.params.id, req.user);
  const messages = await prisma.message.findMany({ where: { conversationId: conversation.id }, select: messageReceipt,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  res.json({ success: true, data: messages });
}));

router.post('/:id/messages', authenticate, authorize('CANDIDATE', 'RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, sendMessageLimit, validate(messageSchema), asyncHandler(async (req, res) => {
  const content = stripHtml(req.body.content);
  if (!content) throw new ApiError(400, 'Tin nhắn không được để trống');
  const conversation = await participant(req.params.id, req.user);
  const { clientMessageId } = req.body;
  const scope = { conversationId: conversation.id, senderUserId: req.user.id };
  const receipt = await prisma.$transaction(async (tx) => {
    try {
      await lockSendAuthority(tx, req, conversation);
    } catch (error) {
      if (error.code === 'P2010' && ['1205', '1213', '3572'].includes(String(error.meta?.code))) {
        throw new ApiError(409, 'Hội thoại đang được cập nhật. Vui lòng thử lại.', { code: 'MESSAGE_SEND_BUSY' });
      }
      throw error;
    }
    if (clientMessageId) {
      const existing = await tx.message.findUnique({
        where: { conversationId_senderUserId_clientMessageId: { ...scope, clientMessageId } }, select: messageReceipt
      });
      if (existing) {
        if (existing.content !== content) throw new ApiError(409, 'Lần gửi này đã được dùng cho nội dung khác.',
          { code: 'MESSAGE_INTENT_CONFLICT' });
        return { data: existing, replay: true };
      }
    }
    const message = await tx.message.create({
      data: { ...scope, content, ...(clientMessageId ? { clientMessageId } : {}) }, select: messageReceipt
    });
    await tx.conversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } });
    return { data: message, replay: false };
  }, { isolationLevel: 'ReadCommitted' });
  res.status(receipt.replay ? 200 : 201).json({
    success: true, data: receipt.data, ...(receipt.replay ? { meta: { idempotent: true } } : {})
  });
}));

router.patch('/:id/read', authenticate, authorize('CANDIDATE', 'RECRUITER'), requireActiveRecruiterCompany, requireVerifiedRecruiterCompany, validate(idSchema), asyncHandler(async (req, res) => {
  const conversation = await participant(req.params.id, req.user);
  await prisma.message.updateMany({ where: { conversationId: conversation.id, senderUserId: { not: req.user.id }, readAt: null }, data: { readAt: new Date() } });
  res.json({ success: true, data: { conversationId: conversation.id } });
}));

module.exports = router;
module.exports.stripHtml = stripHtml;
