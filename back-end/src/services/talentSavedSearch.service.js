const prisma = require('../config/prisma');
const {
  talentFilters, invalidFilters, exceedsTalentQueryLimit, readSnapshot,
  ownedOpenJob, talentJobEligibilitySelect, talentJobError,
  validateTalentSkills, talentSkillSelect, availableTalentSkillIds
} = require('./talentSearch.service');

const presetSelect = { id: true, name: true, filters: true, updatedAt: true };
const filterFields = Object.entries(talentFilters.shape);
const referenceBatchSize = 500;

function serializeFilters(filters) {
  const result = {};
  for (const [field] of filterFields) {
    const value = filters[field];
    if (value === undefined) continue;
    if (field === 'skillIds') {
      if (value.length) result.skillIds = value.join(',');
    } else {
      result[field] = typeof value === 'object' ? value.toString() : value;
    }
  }
  return result;
}

function queryTooLong(filters) {
  return exceedsTalentQueryLimit(new URLSearchParams({ ...filters, page: '1', limit: '20' }).toString());
}

function invalidFieldIssues(error) {
  const fields = new Map();
  for (const issue of error.issues) {
    const field = issue.path[0] ?? 'filters';
    if (fields.has(field)) continue;
    const range = issue.params?.reason === 'INVALID_RANGE';
    fields.set(field, {
      field, code: range ? 'INVALID_RANGE' : 'INVALID_FILTERS',
      message: range ? issue.message : 'Tiêu chí không hợp lệ'
    });
  }
  return [...fields.values()];
}

function inspectLegacyFilters(raw) {
  const parsed = talentFilters.safeParse(raw);
  const issues = parsed.success ? [] : invalidFieldIssues(parsed.error);
  let criteria = parsed.data;
  if (!parsed.success) {
    criteria = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [field, schema] of filterFields) {
        if (!Object.hasOwn(raw, field)) continue;
        const value = schema.safeParse(raw[field]);
        if (value.success) criteria[field] = value.data;
      }
    }
  }
  const draft = serializeFilters(criteria);
  if (!parsed.success) {
    const recovered = talentFilters.safeParse(draft);
    if (!recovered.success) {
      for (const issue of invalidFieldIssues(recovered.error)) {
        if (!issues.some(({ field }) => field === issue.field)) issues.push(issue);
      }
    }
  }
  if (queryTooLong(draft)) {
    issues.push({ field: 'filters', code: 'QUERY_TOO_LONG', message: 'Bộ lọc vượt giới hạn độ dài tìm kiếm' });
  }
  return { criteria, draft, issues };
}

function presetView(row, draft, issues = []) {
  const { id, name, updatedAt } = row;
  if (!issues.length) {
    return { id, name, updatedAt, filters: { skillIds: '', ...draft }, validation: { status: 'VALID', issues } };
  }
  // The current client submits filters without reading validation and expects
  // skillIds to be a string. Force a validation error on that path.
  const skillIds = draft.skillIds ? `${draft.skillIds},NEEDS_REVIEW` : 'NEEDS_REVIEW';
  return {
    id, name, updatedAt, filters: { ...draft, skillIds },
    validation: { status: 'NEEDS_REVIEW', issues, draftFilters: draft }
  };
}

async function readReferences(model, ids, select, scope = {}) {
  const uniqueIds = [...new Set(ids)];
  const rows = [];
  for (let offset = 0; offset < uniqueIds.length; offset += referenceBatchSize) {
    const batch = uniqueIds.slice(offset, offset + referenceBatchSize);
    rows.push(...await model.findMany({ where: { ...scope, id: { in: batch } }, select }));
  }
  return rows;
}

async function listTalentSavedSearches(req) {
  const { companyId } = req.recruiter;
  return prisma.$transaction(async (transaction) => {
    const rows = await transaction.recruiterSavedSearch.findMany({
      where: { recruiterUserId: req.user.id }, select: presetSelect,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }]
    });
    const presets = rows.map((row) => ({ row, ...inspectLegacyFilters(row.filters) }));
    const skills = availableTalentSkillIds(await readReferences(
      transaction.skill, presets.flatMap(({ criteria }) => criteria.skillIds ?? []), talentSkillSelect
    ));
    const jobs = await readReferences(
      transaction.job, presets.map(({ criteria }) => criteria.jobId).filter((id) => id !== undefined),
      talentJobEligibilitySelect, { companyId }
    );
    const jobsById = new Map(jobs.map((job) => [job.id, job]));
    const now = new Date();
    return presets.map(({ row, criteria, draft, issues }) => {
      if (criteria.jobId !== undefined) {
        const error = talentJobError(jobsById.get(criteria.jobId), now);
        if (error) issues.push({ field: 'jobId', code: error.details.code, message: error.message });
      }
      if (criteria.skillIds?.some((id) => !skills.has(id))) {
        issues.push({ field: 'skillIds', code: 'SKILL_UNAVAILABLE', message: 'Có kỹ năng không còn khả dụng' });
      }
      return presetView(row, draft, issues);
    });
  }, readSnapshot);
}

async function createTalentSavedSearch(req) {
  const parsed = talentFilters.safeParse(req.body.filters);
  if (!parsed.success) {
    throw invalidFilters(Object.fromEntries(invalidFieldIssues(parsed.error).map(({ field, message }) => [field, message])));
  }
  const criteria = parsed.data;
  const filters = serializeFilters(criteria);
  if (queryTooLong(filters)) throw invalidFilters({ filters: 'Bộ lọc vượt giới hạn độ dài tìm kiếm' });

  return prisma.$transaction(async (transaction) => {
    await ownedOpenJob(transaction, criteria.jobId, req.recruiter.companyId, talentJobEligibilitySelect);
    await validateTalentSkills(transaction, criteria.skillIds);
    const row = await transaction.recruiterSavedSearch.create({
      data: { recruiterUserId: req.user.id, name: req.body.name, filters },
      select: presetSelect
    });
    return presetView(row, filters);
  }, readSnapshot);
}

module.exports = { listTalentSavedSearches, createTalentSavedSearch };
