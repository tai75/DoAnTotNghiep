const { z } = require('zod');
const ApiError = require('../utils/apiError');

const entity = 'CompanyReview';
const moderation = 'COMPANY_REVIEW_MODERATION_UPDATED';
const resubmission = 'COMPANY_REVIEW_RESUBMITTED';
const auditWhere = { entity, action: { in: [moderation, resubmission] } };
const readCommitted = { isolationLevel: 'ReadCommitted' };
const reviewSnapshot = { isolationLevel: 'RepeatableRead' };

const reviewBody = z.object({
  rating: z.union([z.number(), z.enum(['1', '2', '3', '4', '5']).transform(Number)]).pipe(z.number().int().min(1).max(5)),
  title: z.string().trim().min(1).max(180),
  pros: z.string().trim().min(1).max(10000),
  cons: z.string().trim().min(1).max(10000),
  isAnonymous: z.boolean().default(false)
});
const expectedVersion = z.number().int().min(0).max(2147483647);
const moderationBody = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(2000).optional(),
  expectedVersion
}).refine(({ status, note }) => status !== 'REJECTED' || Boolean(note), {
  path: ['note'], message: 'Vui lòng nhập lý do từ chối'
});

function reviewConflict() {
  return new ApiError(409, 'Đánh giá đã thay đổi. Vui lòng kiểm tra trạng thái mới nhất.');
}

function companyNotFound() {
  return new ApiError(404, 'Không tìm thấy doanh nghiệp');
}

function canModerate(from, to) {
  return (from === 'PENDING' && ['APPROVED', 'REJECTED'].includes(to)) ||
    (from === 'APPROVED' && to === 'REJECTED');
}

function ownerReview(review, version) {
  const { id, companyId, rating, title, pros, cons, isAnonymous, status, createdAt, moderationNote } = review;
  return {
    id, companyId, rating, title, pros, cons, isAnonymous, status, createdAt, version,
    rejectionReason: status === 'REJECTED' ? moderationNote : null
  };
}

async function reviewVersion(tx, id) {
  const latest = await tx.auditLog.findFirst({
    where: { ...auditWhere, entityId: id }, select: { id: true }, orderBy: { id: 'desc' }
  });
  return latest?.id ?? 0;
}

async function lockReview(tx, id) {
  // Both writers serialize on this row before reading the status or the latest audit ID.
  await tx.$queryRaw`SELECT id FROM company_reviews WHERE id = ${id} FOR UPDATE`;
  return tx.companyReview.findUnique({ where: { id } });
}

async function lockEligibility(tx, companyId, userId) {
  const [company] = await tx.$queryRaw`
    SELECT id FROM companies WHERE id = ${companyId} AND status = 'ACTIVE' FOR SHARE`;
  if (!company) throw companyNotFound();
  // Hold one qualifying application through commit so a concurrent withdrawal cannot invalidate the write.
  const [application] = await tx.$queryRaw`
    SELECT a.id FROM applications a
    JOIN candidates c ON c.id = a.candidate_id
    JOIN jobs j ON j.id = a.job_id
    WHERE c.user_id = ${userId} AND j.company_id = ${companyId} AND a.status <> 'WITHDRAWN'
    ORDER BY a.id LIMIT 1 FOR SHARE`;
  if (!application) throw new ApiError(403, 'Bạn cần có hồ sơ ứng tuyển chưa rút tại doanh nghiệp này để gửi đánh giá.');
}

async function getOwnReview(db, companyId, userId) {
  return db.$transaction(async tx => {
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
    if (!company) throw companyNotFound();
    const review = await tx.companyReview.findUnique({ where: { companyId_userId: { companyId, userId } } });
    if (!review && company.status !== 'ACTIVE') throw companyNotFound();
    const application = company.status === 'ACTIVE' && await tx.application.findFirst({
      where: { candidate: { userId }, job: { companyId }, status: { not: 'WITHDRAWN' } }, select: { id: true }
    });
    return { eligible: Boolean(application), review: review ? ownerReview(review, await reviewVersion(tx, review.id)) : null };
  }, reviewSnapshot);
}

async function createReview(db, companyId, userId, body) {
  try {
    const review = await db.$transaction(async tx => {
      await lockEligibility(tx, companyId, userId);
      return tx.companyReview.create({ data: { ...body, companyId, userId } });
    }, readCommitted);
    return { ...ownerReview(review, 0), moderationNote: null, author: review.isAnonymous ? null : { id: userId } };
  } catch (error) {
    if (error.code === 'P2002') throw new ApiError(409, 'Bạn đã gửi đánh giá cho doanh nghiệp này.');
    throw error;
  }
}

async function resubmitReview(db, companyId, userId, { expectedVersion: version, ...body }) {
  return db.$transaction(async tx => {
    await lockEligibility(tx, companyId, userId);
    const own = await tx.companyReview.findUnique({ where: { companyId_userId: { companyId, userId } }, select: { id: true } });
    if (!own) throw new ApiError(404, 'Không tìm thấy đánh giá của bạn');
    const review = await lockReview(tx, own.id);
    if (!review || review.companyId !== companyId || review.userId !== userId) {
      throw new ApiError(404, 'Không tìm thấy đánh giá của bạn');
    }
    if (review.status !== 'REJECTED' || await reviewVersion(tx, review.id) !== version) throw reviewConflict();
    const updated = await tx.companyReview.update({
      where: { id: review.id }, data: { ...body, status: 'PENDING', moderationNote: null }
    });
    const event = await tx.auditLog.create({ data: {
      // Ownership is on the review. The admin audit feed must not reveal the author.
      action: resubmission, entity, entityId: review.id,
      metadata: { fromStatus: review.status, toStatus: updated.status }
    } });
    return ownerReview(updated, event.id);
  }, readCommitted);
}

async function listReviews(db, status) {
  return db.$transaction(async tx => {
    const reviews = await tx.companyReview.findMany({
      where: { status }, include: { company: { select: { id: true, name: true } }, user: { select: { id: true, fullName: true, email: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
    });
    if (!reviews.length) return [];
    const events = await tx.auditLog.groupBy({
      by: ['entityId'], where: { ...auditWhere, entityId: { in: reviews.map(({ id }) => id) } }, _max: { id: true }
    });
    const versions = new Map(events.map(event => [event.entityId, event._max.id]));
    return reviews.map(({ user, userId, ...review }) => ({
      ...review, author: review.isAnonymous ? null : user, version: versions.get(review.id) ?? 0
    }));
  }, reviewSnapshot);
}

async function moderateReview(db, id, userId, { status, note, expectedVersion: version }) {
  return db.$transaction(async tx => {
    const review = await lockReview(tx, id);
    if (!review) throw new ApiError(404, 'Không tìm thấy đánh giá');
    if (!canModerate(review.status, status) || await reviewVersion(tx, id) !== version) throw reviewConflict();
    const updated = await tx.companyReview.update({ where: { id }, data: { status, moderationNote: note || null } });
    const event = await tx.auditLog.create({ data: {
      userId, action: moderation, entity, entityId: id,
      metadata: { fromStatus: review.status, toStatus: status, note: note || null }
    } });
    const { userId: authorId, ...safeReview } = updated;
    return { ...safeReview, version: event.id };
  }, readCommitted);
}

module.exports = { reviewBody, expectedVersion, moderationBody, canModerate, getOwnReview, createReview, resubmitReview, listReviews, moderateReview };
