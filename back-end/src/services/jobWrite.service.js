const ApiError = require('../utils/apiError');
const { canPublishBatchDemo } = require('./batchDemoPublication.service');
const { maxSkillNames, skillNameKey, resolveSkillNames } = require('./skillCatalog.service');

const JOB_EDIT_CONFLICT = 'JOB_EDIT_CONFLICT';
const SCREENING_HISTORY_PROTECTED = 'SCREENING_HISTORY_PROTECTED';
const jobCategorySelect = { id: true, slug: true, nameVi: true, isActive: true };
const jobCategoryInclude = { jobCategory: { select: jobCategorySelect } };
const screeningQuestionOrder = { orderBy: { id: 'asc' } };

function categoryDto(category) {
  if (!category) return null;
  return { id: category.id, slug: category.slug, name: category.nameVi, active: category.isActive };
}

function withJobCategory({ jobCategory, ...job }) {
  return { ...job, jobCategory: categoryDto(jobCategory) };
}

function categoryFieldError(message) {
  return new ApiError(400, 'Dữ liệu đầu vào không hợp lệ', {
    formErrors: [], fieldErrors: { body: [message] }, issues: [{ path: ['body', 'jobCategoryId'], message }]
  });
}

function editConflict() {
  return new ApiError(409, 'Tin tuyển dụng đã được cập nhật ở phiên khác.', { code: JOB_EDIT_CONFLICT });
}

async function lockJobVersion(transaction, { jobId, companyId, expectedUpdatedAt }) {
  const [job] = await transaction.$queryRaw`
    SELECT status, updated_at AS updatedAt, job_category_id AS jobCategoryId, deadline
    FROM jobs WHERE id = ${jobId} AND company_id = ${companyId} FOR UPDATE`;
  if (!job || job.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw editConflict();
  return job;
}

async function requireActiveCategory(transaction, id, message = 'Ngành nghề đã chọn không tồn tại hoặc đã ngừng sử dụng.') {
  if (id == null) throw categoryFieldError(message);
  // Read the current row and keep a shared lock until the job write commits.
  const [active] = await transaction.$queryRaw`
    SELECT id FROM job_categories WHERE id = ${id} AND is_active = TRUE FOR SHARE`;
  if (!active) throw categoryFieldError(message);
}

async function resolveJobSkills(transaction, skillIds, requiredSkills, requiredSkillNames = [], preferredSkillNames = []) {
  const existing = [...new Set(skillIds)];
  const names = [...requiredSkillNames, ...preferredSkillNames];
  if (!names.length) return { ids: existing, required: requiredSkills };

  const available = await transaction.skill.findMany({ where: { id: { in: existing } }, select: { id: true } });
  if (available.length !== existing.length) throw new ApiError(400, 'Một hoặc nhiều kỹ năng không tồn tại');
  const named = await resolveSkillNames(transaction, names);
  const ids = [...new Set([...existing, ...named.values()])];
  if (ids.length > maxSkillNames) throw new ApiError(400, 'Chỉ được lưu tối đa 100 kỹ năng.');
  const required = [...new Set([
    ...(requiredSkills ?? existing), ...requiredSkillNames.map((name) => named.get(skillNameKey(name)))
  ])];
  return { ids, required };
}

function skillWrites(skillIds, requiredSkills) {
  return skillIds.map((skillId) => ({
    isRequired: requiredSkills ? requiredSkills.includes(skillId) : true,
    skill: { connect: { id: skillId } },
  }));
}

function jobSkillWrites(skillIds, requiredSkills, jobId) {
  return skillIds.map((skillId) => ({
    jobId,
    skillId,
    isRequired: requiredSkills ? requiredSkills.includes(skillId) : true,
  }));
}

function questionWrites(screeningQuestions, jobId) {
  return screeningQuestions.map(({ id, ...question }) => ({
    ...question,
    jobId,
    options: question.options || undefined,
  }));
}

function screeningSemantics(questions) {
  return JSON.stringify(questions.map(question => [
    question.type, question.question, question.options ?? null,
    question.isRequired ?? false, question.isKnockout ?? false, question.idealAnswer ?? null
  ]));
}

async function screeningSetChanged(transaction, jobId, proposed) {
  const current = await transaction.jobScreeningQuestion.findMany({
    where: { jobId }, ...screeningQuestionOrder,
    select: { type: true, question: true, options: true, isRequired: true, isKnockout: true, idealAnswer: true }
  });
  if (screeningSemantics(current) === screeningSemantics(proposed)) return false;

  const answer = await transaction.applicationAnswer.findFirst({
    where: { question: { jobId } }, select: { questionId: true }
  });
  if (answer) {
    throw new ApiError(409, 'Bộ câu hỏi sàng lọc đã có câu trả lời.', { code: SCREENING_HISTORY_PROTECTED });
  }
  return true;
}

async function createJobAtomic(database, { companyId, jobData, skillIds, requiredSkills, requiredSkillNames, preferredSkillNames, screeningQuestions }) {
  return database.$transaction(async (transaction) => {
    if (jobData.jobCategoryId != null) await requireActiveCategory(transaction, jobData.jobCategoryId);
    const { ids, required } = await resolveJobSkills(transaction, skillIds, requiredSkills, requiredSkillNames, preferredSkillNames);
    const job = await transaction.job.create({
      data: {
        ...jobData,
        companyId,
        skills: { create: skillWrites(ids, required) },
      },
      include: { company: true, skills: { include: { skill: true } }, ...jobCategoryInclude },
    });
    if (screeningQuestions.length) {
      await transaction.jobScreeningQuestion.createMany({ data: questionWrites(screeningQuestions, job.id) });
    }
    return {
      ...job,
      screeningQuestions: screeningQuestions.length
        ? await transaction.jobScreeningQuestion.findMany({ where: { jobId: job.id }, ...screeningQuestionOrder })
        : []
    };
  }, requiredSkillNames?.length || preferredSkillNames?.length ? { isolationLevel: 'ReadCommitted' } : undefined);
}

function nextUpdatedAt(expectedUpdatedAt, now = Date.now()) {
  return new Date(Math.max(now, expectedUpdatedAt.getTime() + 1));
}

async function updateJobAtomic(database, { jobId, companyId, expectedUpdatedAt, jobData, skillIds, requiredSkills, requiredSkillNames, preferredSkillNames, screeningQuestions }) {
  const checksScreening = screeningQuestions !== undefined;
  return database.$transaction(async (transaction) => {
    let replaceScreening = false;
    if (checksScreening || jobData.jobCategoryId !== undefined) {
      const job = await lockJobVersion(transaction, { jobId, companyId, expectedUpdatedAt });
      // Apply holds a shared lock on this Job until its Answer writes commit.
      if (checksScreening) replaceScreening = await screeningSetChanged(transaction, jobId, screeningQuestions);
      if (jobData.jobCategoryId !== undefined && jobData.jobCategoryId !== job.jobCategoryId) {
        if (jobData.jobCategoryId !== null) {
          await requireActiveCategory(transaction, jobData.jobCategoryId);
        } else if (job.status !== 'DRAFT') {
          throw categoryFieldError('Không thể xóa ngành nghề của tin đã gửi duyệt.');
        }
      }
    }
    const updatedAt = nextUpdatedAt(expectedUpdatedAt);
    const changed = await transaction.job.updateMany({
      where: { id: jobId, companyId, updatedAt: expectedUpdatedAt },
      data: { ...jobData, updatedAt },
    });

    if (changed.count !== 1) {
      throw editConflict();
    }

    if (skillIds !== undefined) {
      const { ids, required } = await resolveJobSkills(transaction, skillIds, requiredSkills, requiredSkillNames, preferredSkillNames);
      await transaction.jobSkill.deleteMany({ where: { jobId } });
      if (ids.length) {
        await transaction.jobSkill.createMany({ data: jobSkillWrites(ids, required, jobId) });
      }
    }
    if (replaceScreening) {
      await transaction.jobScreeningQuestion.deleteMany({ where: { jobId } });
      if (screeningQuestions.length) {
        await transaction.jobScreeningQuestion.createMany({ data: questionWrites(screeningQuestions, jobId) });
      }
    }

    return transaction.job.findUnique({
      where: { id: jobId },
      include: { company: true, skills: { include: { skill: true } }, screeningQuestions: screeningQuestionOrder, ...jobCategoryInclude },
    });
  // Each Prisma read here must see commits made before the exclusive lock was granted.
  }, checksScreening || requiredSkillNames?.length || preferredSkillNames?.length ? { isolationLevel: 'ReadCommitted' } : undefined);
}

async function submitJobAtomic(database, { jobId, companyId, recruiterUserId, expectedUpdatedAt }) {
  return database.$transaction(async (transaction) => {
    const [company] = await transaction.$queryRaw`
      SELECT id, status, verification_status AS verificationStatus, verification_source AS verificationSource,
        verification_version AS verificationVersion FROM companies WHERE id = ${companyId} FOR SHARE`;
    if (company?.status !== 'ACTIVE') throw new ApiError(403, 'Doanh nghiệp đang bị đình chỉ, không thể gửi tin để duyệt');
    const [owner] = await transaction.$queryRaw`
      SELECT id FROM recruiters WHERE user_id = ${recruiterUserId} AND company_id = ${companyId} FOR SHARE`;
    if (!owner) throw new ApiError(403, 'Bạn không quản lý việc làm này');
    const demo = await canPublishBatchDemo(transaction, company, jobId);
    if (!demo && company.verificationStatus !== 'VERIFIED') {
      throw new ApiError(403, 'Doanh nghiệp phải được xác minh trước khi gửi tin để duyệt', {
        code: 'COMPANY_VERIFICATION_REQUIRED', verificationStatus: company.verificationStatus,
      });
    }
    const job = await lockJobVersion(transaction, { jobId, companyId, expectedUpdatedAt });
    if (job.status !== 'DRAFT') throw editConflict();
    if (demo && job.deadline && job.deadline.getTime() < Date.now()) throw new ApiError(409, 'Tin tuyển dụng đã hết hạn');
    await requireActiveCategory(transaction, job.jobCategoryId, 'Chọn một ngành nghề đang sử dụng trước khi gửi duyệt.');
    const changed = await transaction.job.updateMany({
      where: { id: jobId, companyId, status: 'DRAFT', updatedAt: expectedUpdatedAt },
      data: { status: 'PENDING', updatedAt: nextUpdatedAt(expectedUpdatedAt) }
    });
    if (changed.count !== 1) throw editConflict();
    return transaction.job.findUnique({ where: { id: jobId }, include: jobCategoryInclude });
  });
}

module.exports = {
  JOB_EDIT_CONFLICT, SCREENING_HISTORY_PROTECTED, createJobAtomic, nextUpdatedAt, updateJobAtomic, submitJobAtomic,
  jobCategorySelect, jobCategoryInclude, categoryDto, withJobCategory, requireActiveCategory
};
