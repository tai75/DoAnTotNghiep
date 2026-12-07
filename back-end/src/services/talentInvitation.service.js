const { Prisma } = require('@prisma/client');
const { z } = require('zod');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const { accessSessionUser, recruiterCompanyAccess } = require('../middleware/auth');
const { safeText } = require('./talentProjection.service');

const invitationId = z.union([z.number(), z.string().regex(/^[0-9]+$/).transform(Number)])
  .pipe(z.number().int().min(1).max(2147483647));
const candidateSelect = {
  id: true, userId: true, isSearchable: true, user: { select: { role: true, status: true } }
};
const companySelect = { status: true, verificationStatus: true };
const invitationSelect = {
  id: true, status: true, message: true, createdAt: true, respondedAt: true, recruiterUserId: true,
  recruiter: { select: { role: true, status: true, recruiter: { select: { companyId: true } } } },
  job: { select: {
    id: true, title: true, location: true, employmentType: true, status: true, deadline: true,
    company: { select: { id: true, name: true, logoUrl: true, ...companySelect } }
  } }
};
const readSnapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const writeIsolation = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

const concurrentUpdate = () => new ApiError(409, 'Dữ liệu vừa thay đổi. Vui lòng tải lại và thử lại.', { code: 'CONCURRENT_UPDATE' });
const alreadyApplied = () => new ApiError(409, 'Người tìm việc đã ứng tuyển vào việc làm này', { code: 'ALREADY_APPLIED' });
const alreadyResponded = () => new ApiError(409, 'Lời mời đã được phản hồi và không thể thay đổi trạng thái', { code: 'INVITATION_ALREADY_RESPONDED' });
const invitationNotFound = () => new ApiError(404, 'Không tìm thấy lời mời', { code: 'INVITATION_NOT_FOUND' });
const talentUnavailable = () => new ApiError(404, 'Hồ sơ người tìm việc không còn khả dụng', { code: 'TALENT_UNAVAILABLE' });

const activeUser = (user, role) => user?.role === role && user.status === 'ACTIVE';
const searchableCandidate = (candidate) => candidate?.isSearchable === true && activeUser(candidate.user, 'CANDIDATE');
function jobUnavailable(job, now) {
  if (job.status !== 'PUBLISHED') return 'Việc làm không còn được đăng tuyển';
  if (job.deadline && job.deadline <= now) return 'Lời mời đã hết hạn theo hạn ứng tuyển';
  return null;
}

function invitationAvailability(invitation, now = new Date()) {
  const unavailableReason = invitation.status === 'PENDING' ? jobUnavailable(invitation.job, now) : null;
  return { isActionable: invitation.status === 'PENDING' && !unavailableReason, unavailableReason };
}

async function lockTalentCandidate(transaction, candidateId) {
  const rows = await transaction.$queryRaw`SELECT id FROM candidates WHERE id = ${candidateId} FOR UPDATE`;
  return rows.length === 1;
}

async function talentWriteTransaction(work) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, writeIsolation);
    } catch (error) {
      const retryable = error.code === 'P2034'
        || (error.code === 'P2010' && ['1213', '1205'].includes(String(error.meta?.code)));
      if (!retryable) throw error;
      if (attempt === 2) throw concurrentUpdate();
    }
  }
}

// Candidate first. Actor and counterparty IDs are ordered before the actor session.
async function lockInvitationUsers(transaction, req, otherUserId) {
  const ids = [...new Set([req.user.id, otherUserId])].sort((a, b) => a - b);
  for (const id of ids) {
    await transaction.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR SHARE`;
  }
  await transaction.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${req.authSession.id} FOR SHARE`;
}

async function recheckActor(transaction, req, role, now) {
  const actor = await accessSessionUser({
    sid: req.authSession.id, userId: req.user.id, tokenVersion: req.user.tokenVersion
  }, transaction, now);
  if (!actor) throw new ApiError(401, 'Tài khoản không hợp lệ hoặc đã bị khóa');
  if (actor.user.role !== role) throw new ApiError(403, 'Bạn không có quyền thực hiện thao tác này');
  return actor.user;
}

async function lockInvitationContext(transaction, recruiterUserId, jobId) {
  await transaction.$queryRaw`SELECT id FROM recruiters WHERE user_id = ${recruiterUserId} FOR SHARE`;
  const recruiter = await transaction.recruiter.findUnique({ where: { userId: recruiterUserId }, select: { companyId: true } });
  if (!recruiter) return { company: null, job: null };
  const { companyId } = recruiter;
  await transaction.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR SHARE`;
  const company = await transaction.company.findUnique({ where: { id: companyId }, select: companySelect });
  // Avoid locking a job outside the sender's current company.
  if (!recruiterCompanyAccess(company, true).allowed) return { company, job: null };
  const jobs = await transaction.$queryRaw`SELECT id FROM jobs WHERE id = ${jobId} AND company_id = ${companyId} FOR SHARE`;
  const job = jobs.length ? await transaction.job.findFirst({
    where: { id: jobId, companyId }, select: { id: true, title: true, status: true, deadline: true }
  }) : null;
  return { company, job };
}

function requireCompany(company) {
  const access = recruiterCompanyAccess(company, true);
  if (access.reason === 'SUSPENDED') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ hoạt động');
  if (!access.allowed) throw new ApiError(403, 'Doanh nghiệp phải được xác minh trước khi thực hiện thao tác này', {
    code: 'COMPANY_VERIFICATION_REQUIRED', verificationStatus: access.verificationStatus
  });
}

function sameJobApplication(transaction, candidateId, jobId) {
  return transaction.application.findUnique({
    where: { candidateId_jobId: { candidateId, jobId } }, select: { id: true }
  });
}

class InvitationUniqueConflict extends Error {}

async function createInvitation(req) {
  const { candidateId, jobId } = req.body;
  const recruiterUserId = req.user.id;
  const key = { candidateId, recruiterUserId, jobId };
  const message = req.body.message || null;

  const send = (allowCreate) => talentWriteTransaction(async (transaction) => {
    if (!await lockTalentCandidate(transaction, candidateId)) throw talentUnavailable();
    // Read only the target user's immutable association before locking the users.
    const owner = await transaction.candidate.findUnique({ where: { id: candidateId }, select: { userId: true } });
    if (!owner) throw talentUnavailable();
    await lockInvitationUsers(transaction, req, owner.userId);
    const { company, job } = await lockInvitationContext(transaction, recruiterUserId, jobId);
    const now = new Date();
    await recheckActor(transaction, req, 'RECRUITER', now);
    requireCompany(company);
    if (!job) throw new ApiError(404, 'Không tìm thấy việc làm thuộc công ty của bạn', { code: 'JOB_NOT_FOUND' });
    if (jobUnavailable(job, now)) throw new ApiError(409, 'Việc làm không còn đủ điều kiện để mời ứng tuyển', { code: 'JOB_INELIGIBLE' });
    const candidate = await transaction.candidate.findUnique({ where: { id: candidateId }, select: candidateSelect });
    if (!searchableCandidate(candidate)) throw talentUnavailable();
    if (await sameJobApplication(transaction, candidateId, jobId)) throw alreadyApplied();

    const existing = await transaction.talentInvitation.findUnique({
      where: { candidateId_recruiterUserId_jobId: key }
    });
    if (existing?.status === 'PENDING') return { ...existing, idempotent: true };
    if (existing) throw alreadyResponded();
    if (!allowCreate) throw concurrentUpdate();

    let created;
    try {
      created = await transaction.talentInvitation.create({ data: { ...key, message } });
    } catch (error) {
      if (error.code !== 'P2002') throw error;
      throw new InvitationUniqueConflict();
    }
    const safeTitle = safeText(job.title);
    await transaction.notification.create({ data: {
      userId: candidate.userId, type: 'TALENT_INVITATION', title: 'Bạn được mời ứng tuyển',
      content: safeText(message) || (safeTitle ? `Nhà tuyển dụng mời bạn ứng tuyển vị trí ${safeTitle}.` : 'Nhà tuyển dụng mời bạn ứng tuyển.'),
      link: `/invitations/${created.id}`
    } });
    return { ...created, idempotent: false };
  });

  try {
    return await send(true);
  } catch (error) {
    if (!(error instanceof InvitationUniqueConflict)) throw error;
    // Read the winner only in a fresh transaction and through every guard.
    return send(false);
  }
}

function acceptanceUnavailable(candidate, invitation, now) {
  const { job, recruiter } = invitation;
  if (!searchableCandidate(candidate)) return 'Hồ sơ của bạn cần bật quyền tìm kiếm để chấp nhận lời mời';
  if (!activeUser(recruiter, 'RECRUITER') || recruiter.recruiter?.companyId !== job.company.id
      || !recruiterCompanyAccess(job.company, true).allowed) return 'Nhà tuyển dụng không còn đủ điều kiện cho lời mời này';
  return jobUnavailable(job, now);
}

function serializeInvitation(invitation, candidate, applied, now) {
  const { recruiter, recruiterUserId, job, ...data } = invitation;
  const { id, name, logoUrl } = job.company;
  const pending = data.status === 'PENDING';
  const unavailableReason = pending && applied
    ? 'Bạn đã ứng tuyển vào việc làm này'
    : data.status === 'DECLINED' ? null : acceptanceUnavailable(candidate, invitation, now);
  let displayStatus = data.status;
  if (pending && applied) displayStatus = 'APPLIED';
  else if (pending && unavailableReason) displayStatus = 'UNAVAILABLE';
  return {
    ...data, job: { ...job, company: { id, name, logoUrl } }, displayStatus,
    isActionable: displayStatus === 'PENDING', canDecline: pending,
    canApply: activeUser(candidate.user, 'CANDIDATE') && !applied
      && job.status === 'PUBLISHED' && job.company.status === 'ACTIVE'
      && (!job.deadline || job.deadline >= now),
    unavailableReason
  };
}

async function findInvitationOwner(transaction, userId) {
  const candidate = await transaction.candidate.findUnique({ where: { userId }, select: candidateSelect });
  if (!candidate) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
  return candidate;
}

async function ownedInvitation(transaction, id, candidateId) {
  const invitation = await transaction.talentInvitation.findFirst({ where: { id, candidateId }, select: invitationSelect });
  if (!invitation) throw invitationNotFound();
  return invitation;
}

async function listInvitations(userId, { page, limit, status }) {
  return prisma.$transaction(async (transaction) => {
    const candidate = await findInvitationOwner(transaction, userId);
    const where = { candidateId: candidate.id, ...(status ? { status } : {}) };
    const rows = await transaction.talentInvitation.findMany({
      where, select: invitationSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit
    });
    const total = await transaction.talentInvitation.count({ where });
    const pendingCount = status === 'PENDING' ? total : await transaction.talentInvitation.count({ where: { candidateId: candidate.id, status: 'PENDING' } });
    const jobIds = [...new Set(rows.map(({ job }) => job.id))];
    const applications = jobIds.length ? await transaction.application.findMany({
      where: { candidateId: candidate.id, jobId: { in: jobIds } }, select: { jobId: true }
    }) : [];
    const applied = new Set(applications.map(({ jobId }) => jobId));
    const now = new Date();
    const items = rows.map((row) => serializeInvitation(row, candidate, applied.has(row.job.id), now));
    return { items, page, limit, total, totalPages: Math.ceil(total / limit), pendingCount };
  }, readSnapshot);
}

async function readInvitation(userId, id) {
  return prisma.$transaction(async (transaction) => {
    const candidate = await findInvitationOwner(transaction, userId);
    const invitation = await ownedInvitation(transaction, id, candidate.id);
    const application = await sameJobApplication(transaction, candidate.id, invitation.job.id);
    return serializeInvitation(invitation, candidate, Boolean(application), new Date());
  }, readSnapshot);
}

async function respondToInvitation(req) {
  const { status } = req.body;
  const owner = await findInvitationOwner(prisma, req.user.id);
  return talentWriteTransaction(async (transaction) => {
    if (!await lockTalentCandidate(transaction, owner.id)) throw invitationNotFound();
    let invitation = await ownedInvitation(transaction, req.params.id, owner.id);
    await lockInvitationUsers(transaction, req, invitation.recruiterUserId);
    const context = status === 'ACCEPTED' && invitation.status !== 'DECLINED'
      ? await lockInvitationContext(transaction, invitation.recruiterUserId, invitation.job.id) : null;
    const candidate = await findInvitationOwner(transaction, req.user.id);
    if (candidate.id !== owner.id) throw invitationNotFound();
    invitation = await ownedInvitation(transaction, req.params.id, candidate.id);
    const now = new Date();
    const actor = await recheckActor(transaction, req, 'CANDIDATE', now);
    const application = await sameJobApplication(transaction, candidate.id, invitation.job.id);
    const applied = Boolean(application);

    if (invitation.status !== 'PENDING' && invitation.status !== status) throw alreadyResponded();
    if (status === 'ACCEPTED') {
      if (invitation.status === 'PENDING' && applied) throw alreadyApplied();
      const reason = acceptanceUnavailable(candidate, invitation, now);
      if (reason) throw new ApiError(409, reason, { code: 'INVITATION_UNAVAILABLE' });
      if (!context?.job) throw new ApiError(409, 'Nhà tuyển dụng không còn đủ điều kiện cho lời mời này', { code: 'INVITATION_UNAVAILABLE' });
    }
    if (invitation.status === status) return { ...serializeInvitation(invitation, candidate, applied, now), idempotent: true };

    const claimed = await transaction.talentInvitation.updateMany({
      where: { id: invitation.id, candidateId: candidate.id, status: 'PENDING' }, data: { status, respondedAt: now }
    });
    const current = await ownedInvitation(transaction, invitation.id, candidate.id);
    if (!claimed.count) {
      if (current.status === status) return { ...serializeInvitation(current, candidate, applied, now), idempotent: true };
      if (current.status !== 'PENDING') throw alreadyResponded();
      throw concurrentUpdate();
    }
    const accepted = status === 'ACCEPTED';
    const candidateName = safeText(actor.fullName) || 'Người tìm việc';
    const jobTitle = safeText(current.job.title);
    await transaction.notification.create({ data: {
      userId: invitation.recruiterUserId, type: 'TALENT_INVITATION_RESPONSE',
      title: accepted ? 'Người được mời đã chấp nhận lời mời' : 'Người được mời đã từ chối lời mời',
      content: `${candidateName} đã ${accepted ? 'chấp nhận' : 'từ chối'} lời mời${jobTitle ? ` cho vị trí ${jobTitle}` : ''}.`,
      link: `/recruiter/talent?jobId=${current.job.id}&candidateId=${candidate.id}`
    } });
    return { ...serializeInvitation(current, candidate, applied, now), idempotent: false };
  });
}

module.exports = {
  invitationId, invitationAvailability, lockTalentCandidate, talentWriteTransaction,
  createInvitation, listInvitations, readInvitation, respondToInvitation
};
