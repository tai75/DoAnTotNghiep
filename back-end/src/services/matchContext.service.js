const criterion = (state, reasonCode) => ({ state, reasonCode });
const declaredNumber = (value) => value == null || value === '' ? null : Number(value);
const hasPositionTokens = (value) => /[a-z0-9À-ỹ]/i.test(String(value || '').trim().toLocaleLowerCase());

function skillContext(candidate, job, result) {
  const jobSkillCount = job.skills?.length ?? 0;
  if (!jobSkillCount) return criterion('NOT_APPLICABLE', 'JOB_SKILLS_NOT_DECLARED');
  if (!candidate.skills?.length) return criterion('UNKNOWN', 'CANDIDATE_SKILLS_NOT_DECLARED');
  if (!result.matchedSkills.length) return criterion('MISMATCH', 'SKILLS_NO_OVERLAP');
  if (result.matchedSkills.length < jobSkillCount) return criterion('PARTIAL_MATCH', 'SKILLS_SOME_MATCH');
  return criterion('MATCH', 'SKILLS_ALL_MATCH');
}

function experienceContext(candidate, job) {
  const required = declaredNumber(job.requiredYearsExperience ?? job.requiredExperienceYears);
  if (required === null) return criterion('UNKNOWN', 'JOB_EXPERIENCE_NOT_DECLARED');
  if (required === 0) return criterion('NOT_APPLICABLE', 'JOB_EXPERIENCE_NOT_REQUIRED');
  const years = declaredNumber(candidate.yearsExperience);
  if (years === null) return criterion('UNKNOWN', 'CANDIDATE_EXPERIENCE_NOT_DECLARED');
  if (years === 0) return criterion('MISMATCH', 'EXPERIENCE_BELOW_REQUIREMENT');
  if (years < required) return criterion('PARTIAL_MATCH', 'EXPERIENCE_PARTIAL');
  return criterion('MATCH', 'EXPERIENCE_MEETS_REQUIREMENT');
}

function salaryContext(candidate, job) {
  const desired = declaredNumber(candidate.desiredSalary);
  const min = declaredNumber(job.minSalary);
  const max = declaredNumber(job.maxSalary);
  if (desired === null) return criterion('UNKNOWN', 'CANDIDATE_SALARY_NOT_DECLARED');
  if (max !== null && desired > max) return criterion('MISMATCH', 'SALARY_ABOVE_MAX');
  if (min === null && max === null) return criterion('UNKNOWN', 'JOB_SALARY_NOT_DECLARED');
  if (min === null) return criterion('UNKNOWN', 'JOB_SALARY_MIN_NOT_DECLARED');
  if (desired === 0 && min > 0) return criterion('MISMATCH', 'SALARY_BELOW_MIN');
  if (desired < min) return criterion('PARTIAL_MATCH', 'SALARY_PARTIALLY_MATCHES');
  return criterion('MATCH', 'SALARY_MEETS_RANGE');
}

function positionContext(candidate, job, result) {
  if (!hasPositionTokens(candidate.desiredPosition) || !hasPositionTokens(job.title)) {
    return criterion('UNKNOWN', 'POSITION_DATA_MISSING');
  }
  if (result.positionScore === 0) return criterion('MISMATCH', 'POSITION_NO_OVERLAP');
  if (result.positionScore < 100) return criterion('PARTIAL_MATCH', 'POSITION_SOME_MATCH');
  return criterion('MATCH', 'POSITION_MATCHES');
}

function locationContext(candidate, job, result) {
  if (!String(candidate.desiredLocation || candidate.location || '').trim() || !String(job.location || '').trim()) {
    return criterion('UNKNOWN', 'LOCATION_DATA_MISSING');
  }
  return result.locationScore === 100 ? criterion('MATCH', 'LOCATION_MATCHES') : criterion('MISMATCH', 'LOCATION_DIFFERS');
}

function employmentContext(candidate, job, result) {
  if (!candidate.desiredEmploymentType || !job.employmentType) return criterion('UNKNOWN', 'EMPLOYMENT_DATA_MISSING');
  return result.employmentScore === 100 ? criterion('MATCH', 'EMPLOYMENT_MATCHES') : criterion('MISMATCH', 'EMPLOYMENT_DIFFERS');
}

// Use the same validated inputs and result as V1, before serialization or historical reads.
function buildMatchContext(candidate, job, result) {
  const criteria = {
    skill: skillContext(candidate, job, result),
    experience: experienceContext(candidate, job),
    position: positionContext(candidate, job, result),
    location: locationContext(candidate, job, result),
    salary: salaryContext(candidate, job),
    employment: employmentContext(candidate, job, result)
  };
  const applicable = Object.values(criteria).filter(({ state }) => state !== 'NOT_APPLICABLE');
  return {
    comparedCount: applicable.filter(({ state }) => state !== 'UNKNOWN').length,
    applicableCount: applicable.length,
    criteria
  };
}

module.exports = { buildMatchContext };
