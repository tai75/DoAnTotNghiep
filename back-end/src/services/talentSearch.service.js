const { Prisma } = require('@prisma/client');
const { z } = require('zod');
const prisma = require('../config/prisma');
const ApiError = require('../utils/apiError');
const { calculateMatchScore } = require('./matching.service');
const {
  safeText, safeTextMatch, candidateListSelect, candidateDetailSelect,
  profileSummary, talentProfile, discoveryProfile
} = require('./talentProjection.service');

const MAX_ID = 2147483647;
const MAX_QUERY_BYTES = 4096;
const readSnapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const eligibility = { isSearchable: true, user: { role: 'CANDIDATE', status: 'ACTIVE' } };
const employmentTypes = ['FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'CONTRACT', 'REMOTE', 'HYBRID'];
const blankToUndefined = (value) => typeof value === 'string' ? value.trim() || undefined : value;

function optionalText(max) {
  return z.preprocess(blankToUndefined, z.string().refine((value) => Array.from(value).length <= max).optional());
}

function positiveInt(max = MAX_ID) {
  return z.union([z.number(), z.string().regex(/^[0-9]+$/).transform(Number)]).pipe(z.number().int().min(1).max(max));
}

function decimal(integerDigits, scale, max) {
  const format = new RegExp(`^[0-9]{1,${integerDigits}}(?:[.][0-9]{1,${scale}})?$`);
  return z.preprocess(blankToUndefined, z.union([z.string(), z.number().finite()])
    .transform(String).refine((value) => format.test(value))
    .transform((value) => new Prisma.Decimal(value)).refine((value) => value.lte(max)).optional());
}

const skillsCsv = z.preprocess(blankToUndefined, z.string().max(600).optional().transform((value, ctx) => {
  if (value === undefined) return [];
  const parts = value.split(',').map((part) => part.trim());
  if (parts.length > 50 || parts.some((part) => !positiveInt().safeParse(part).success)) {
    ctx.addIssue({ code: 'custom', message: 'Danh sách kỹ năng không hợp lệ' });
    return z.NEVER;
  }
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}));
const jobId = z.preprocess(blankToUndefined, positiveInt().optional());
const commonFields = { location: optionalText(150), desiredPosition: optionalText(180) };
const paginationFields = { page: positiveInt().default(1), limit: positiveInt(50).default(20) };
const talentFilterFields = {
  ...commonFields,
  q: optionalText(120), skillIds: skillsCsv, jobId,
  employmentType: z.preprocess(blankToUndefined, z.enum(employmentTypes).optional()),
  minExperience: decimal(2, 1, '99.9'), maxExperience: decimal(2, 1, '99.9'),
  minSalary: decimal(13, 2, '9999999999999.99'), maxSalary: decimal(13, 2, '9999999999999.99')
};
function checkTalentRanges(filters, ctx) {
  for (const [min, max] of [['minExperience', 'maxExperience'], ['minSalary', 'maxSalary']]) {
    if (filters[min] !== undefined && filters[max] !== undefined && filters[min].gt(filters[max])) {
      ctx.addIssue({
        code: 'custom', path: [max], params: { reason: 'INVALID_RANGE' },
        message: 'Giá trị tối đa phải lớn hơn hoặc bằng giá trị tối thiểu'
      });
    }
  }
}
const talentFilters = z.strictObject(talentFilterFields).superRefine(checkTalentRanges);
const searchQuery = z.strictObject({ ...talentFilterFields, ...paginationFields }).superRefine(checkTalentRanges);
const discoveryQuery = z.strictObject({ ...commonFields, ...paginationFields, search: optionalText(120) });
const detailQuery = z.strictObject({ jobId });

function invalidFilters(fields = {}) {
  return new ApiError(400, 'Bộ lọc không hợp lệ', { code: 'INVALID_FILTERS', fields });
}

function exceedsTalentQueryLimit(raw) {
  return Buffer.byteLength(raw, 'utf8') > MAX_QUERY_BYTES;
}

function parseTalentRead(req, schema) {
  const questionMark = req.originalUrl.indexOf('?');
  const raw = questionMark < 0 ? '' : req.originalUrl.slice(questionMark + 1);
  if (exceedsTalentQueryLimit(raw)) throw invalidFilters();
  if (req.body !== undefined && !z.strictObject({}).safeParse(req.body).success) {
    throw new ApiError(400, 'Dữ liệu đầu vào không hợp lệ', { code: 'INVALID_INPUT' });
  }
  const query = Object.create(null);
  for (const [key, value] of new URLSearchParams(raw)) {
    if (!Object.hasOwn(schema.shape, key) || Object.hasOwn(query, key)) throw invalidFilters();
    query[key] = value;
  }
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    const fields = Object.fromEntries(parsed.error.issues
      .filter((issue) => issue.path.length)
      .map((issue) => [issue.path[0], 'Giá trị không hợp lệ']));
    throw invalidFilters(fields);
  }
  return parsed.data;
}

function privateNoStore(_req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  next();
}

// The same clause drives count and page IDs. Fixed identifiers and bound
// parameters keep data out of SQL syntax and preserve literal substring matching.
function candidateSearchClause(filters) {
  const conditions = [Prisma.sql`c.is_searchable = ${eligibility.isSearchable}
    AND u.role = ${eligibility.user.role} AND u.status = ${eligibility.user.status}`];
  if (filters.q) {
    const fields = [Prisma.sql`u.full_name`, Prisma.sql`c.headline`, Prisma.sql`c.desired_position`];
    conditions.push(Prisma.sql`(${Prisma.join(fields.map((field) => safeTextMatch(field, filters.q)), ' OR ')})`);
  }
  if (filters.desiredPosition) conditions.push(safeTextMatch(Prisma.sql`c.desired_position`, filters.desiredPosition));
  if (filters.location) {
    conditions.push(Prisma.sql`(
      ${safeTextMatch(Prisma.sql`c.location`, filters.location, true)}
      OR ${safeTextMatch(Prisma.sql`c.desired_location`, filters.location, true)}
    )`);
  }
  if (filters.employmentType) conditions.push(Prisma.sql`c.desired_employment_type = ${filters.employmentType}`);
  if (filters.minExperience !== undefined) conditions.push(Prisma.sql`c.years_experience >= ${filters.minExperience}`);
  if (filters.maxExperience !== undefined) conditions.push(Prisma.sql`c.years_experience <= ${filters.maxExperience}`);
  if (filters.minSalary !== undefined) conditions.push(Prisma.sql`c.desired_salary >= ${filters.minSalary}`);
  if (filters.maxSalary !== undefined) conditions.push(Prisma.sql`c.desired_salary <= ${filters.maxSalary}`);
  if (filters.skillIds?.length) {
    conditions.push(Prisma.sql`(
      SELECT COUNT(*) FROM candidate_skills cs
      WHERE cs.candidate_id = c.id AND cs.skill_id IN (${Prisma.join(filters.skillIds)})
    ) = ${filters.skillIds.length}`);
  }
  return Prisma.sql`FROM candidates c INNER JOIN users u ON u.id = c.user_id
    WHERE ${Prisma.join(conditions, ' AND ')}`;
}

async function candidatePage(transaction, filters, select) {
  const { page, limit } = filters;
  const clause = candidateSearchClause(filters);
  const [{ total }] = await transaction.$queryRaw(Prisma.sql`SELECT COUNT(*) AS total ${clause}`);
  const pagination = { page, limit, total: Number(total), totalPages: Math.ceil(Number(total) / limit) };
  if (page > pagination.totalPages) return { candidates: [], pagination };

  const pageRows = await transaction.$queryRaw(Prisma.sql`SELECT c.id ${clause}
    ORDER BY c.updated_at DESC, c.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`);
  const ids = pageRows.map(({ id }) => Number(id));
  const rows = await transaction.candidate.findMany({ where: { ...eligibility, id: { in: ids } }, select });
  const byId = new Map(rows.map((candidate) => [candidate.id, candidate]));
  return { candidates: ids.map((id) => byId.get(id)).filter(Boolean), pagination };
}

const talentJobEligibilitySelect = { id: true, status: true, deadline: true };
const talentScoringJobSelect = {
  ...talentJobEligibilitySelect, title: true, location: true, employmentType: true,
  minSalary: true, maxSalary: true, requiredYearsExperience: true,
  skills: { select: { isRequired: true, skill: { select: { id: true, name: true } } } }
};

function talentJobError(job, now = new Date()) {
  if (!job) return new ApiError(404, 'Không tìm thấy việc làm thuộc công ty của bạn', { code: 'JOB_NOT_FOUND' });
  if (job.status !== 'PUBLISHED' || (job.deadline && job.deadline <= now)) {
    return new ApiError(409, 'Việc làm không còn đủ điều kiện để mời ứng tuyển', { code: 'JOB_INELIGIBLE' });
  }
  return null;
}

async function ownedOpenJob(transaction, requestedJobId, companyId, select = talentScoringJobSelect) {
  if (requestedJobId === undefined) return null;
  const job = await transaction.job.findFirst({
    where: { id: requestedJobId, companyId }, select
  });
  const error = talentJobError(job);
  if (error) throw error;
  return job;
}

const talentSkillSelect = { id: true, name: true };

function availableTalentSkillIds(skills) {
  return new Set(skills.filter(({ name }) => safeText(name)).map(({ id }) => id));
}

async function validateTalentSkills(transaction, skillIds) {
  if (!skillIds.length) return;
  const available = availableTalentSkillIds(await transaction.skill.findMany({
    where: { id: { in: skillIds } }, select: talentSkillSelect
  }));
  if (skillIds.some((id) => !available.has(id))) throw invalidFilters({ skillIds: 'Kỹ năng không khả dụng' });
}

function jobContext(job) {
  return job ? { id: job.id, title: job.title, deadline: job.deadline ?? null } : null;
}

function candidateSelectForJob(base, job, companyId, recruiterUserId, detail = false) {
  if (!job) return base;
  return {
    ...base,
    applications: {
      where: { jobId: job.id, job: { companyId } },
      select: detail ? {
        id: true, status: true, resumeId: true, resumePathSnapshot: true,
        resume: { select: { candidateId: true, path: true } }
      } : { id: true },
      take: 1
    },
    talentInvitations: {
      where: { jobId: job.id, recruiterUserId }, select: { id: true, status: true }, take: 1
    }
  };
}

function talentJobState(candidate, profile, job) {
  if (!job) return null;
  const appliedToJob = Boolean(candidate.applications[0]);
  const invitationStatus = candidate.talentInvitations[0]?.status ?? null;
  const blockReason = appliedToJob ? 'ALREADY_APPLIED' : invitationStatus ? 'INVITATION_EXISTS' : null;
  return {
    appliedToJob, invitationStatus, canInvite: blockReason === null, blockReason,
    ruleScore: calculateMatchScore({
      ...profile,
      desiredSalary: candidate.desiredSalary,
      desiredEmploymentType: candidate.desiredEmploymentType
    }, job).score
  };
}

async function searchTalent(req) {
  const filters = parseTalentRead(req, searchQuery);
  const { companyId } = req.recruiter;
  return prisma.$transaction(async (transaction) => {
    const job = await ownedOpenJob(transaction, filters.jobId, companyId);
    await validateTalentSkills(transaction, filters.skillIds);
    const select = candidateSelectForJob(candidateListSelect, job, companyId, req.user.id);
    const { candidates, pagination } = await candidatePage(transaction, filters, select);
    const items = candidates.map((candidate) => {
      const summary = profileSummary(candidate);
      const jobState = talentJobState(candidate, summary, job);
      // The current React page uses these display aliases until FE01. No
      // contact, company-wide application state, or file metadata is included.
      return {
        ...summary, jobState,
        skills: summary.skills.map((skill) => ({ ...skill, skill })),
        applied: jobState?.appliedToJob ?? false,
        invitation: !jobState?.appliedToJob && jobState?.invitationStatus ? { status: jobState.invitationStatus } : null,
        match: jobState ? { score: jobState.ruleScore } : null
      };
    });
    return { items, job: jobContext(job), pagination };
  }, readSnapshot);
}

async function discoverCandidates(req) {
  const { search, ...filters } = parseTalentRead(req, discoveryQuery);
  return prisma.$transaction(async (transaction) => {
    const select = { ...candidateListSelect, bio: true };
    const { candidates, pagination } = await candidatePage(transaction, { ...filters, q: search }, select);
    return { items: candidates.map(discoveryProfile), pagination };
  }, readSnapshot);
}

function applicationReference(application, candidateId) {
  if (!application) return null;
  const hasAttachedCv = Boolean(application.resumeId && application.resumePathSnapshot
    && application.resume?.candidateId === candidateId && application.resume.path === application.resumePathSnapshot);
  return { id: application.id, hasAttachedCv };
}

async function readTalentDetail(req) {
  const { jobId: requestedJobId } = parseTalentRead(req, detailQuery);
  const candidateId = positiveInt().safeParse(req.params.candidateId);
  if (!candidateId.success) throw new ApiError(400, 'Mã hồ sơ không hợp lệ', { code: 'INVALID_INPUT' });
  const { companyId } = req.recruiter;
  return prisma.$transaction(async (transaction) => {
    const job = await ownedOpenJob(transaction, requestedJobId, companyId);
    const where = { ...eligibility, id: candidateId.data };
    const candidate = await transaction.candidate.findFirst({
      where, select: candidateSelectForJob(candidateDetailSelect, job, companyId, req.user.id, true)
    });
    if (!candidate) throw new ApiError(404, 'Hồ sơ người tìm việc không còn khả dụng', { code: 'TALENT_UNAVAILABLE' });

    const profile = talentProfile(candidate);
    const jobState = talentJobState(candidate, profile, job);
    const application = job ? candidate.applications[0] : null;
    let via = null;
    if (application && application.status !== 'WITHDRAWN') via = 'APPLICATION';
    else if (jobState?.invitationStatus === 'ACCEPTED') via = 'ACCEPTED_INVITATION';
    let contact = null;
    if (via) {
      const row = await transaction.candidate.findFirst({ where, select: { user: { select: { email: true, phone: true } } } });
      if (row) contact = { email: row.user.email?.trim() || null, phone: row.user.phone?.trim() || null, via };
    }
    return { job: jobContext(job), profile, jobState, contact, application: applicationReference(application, candidate.id) };
  }, readSnapshot);
}

module.exports = {
  privateNoStore, searchTalent, discoverCandidates, readTalentDetail,
  positiveInt, talentFilters, invalidFilters, exceedsTalentQueryLimit, readSnapshot,
  ownedOpenJob, talentJobEligibilitySelect, talentJobError,
  validateTalentSkills, talentSkillSelect, availableTalentSkillIds
};
