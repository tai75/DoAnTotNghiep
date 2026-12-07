const crypto = require('node:crypto');

function normalize(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

function skillIds(alert) {
  return Array.isArray(alert.skillIds) ? alert.skillIds.map(Number).filter(Number.isInteger) : [];
}

function matchesAlert(alert, job) {
  const keyword = normalize(alert.keyword);
  const haystack = normalize(`${job.title || ''} ${job.description || ''}`);
  if (keyword && !haystack.includes(keyword)) return false;
  if (alert.location && !normalize(job.location).includes(normalize(alert.location))) return false;
  if (alert.employmentType && job.employmentType !== alert.employmentType) return false;
  if (alert.minSalary !== null && alert.minSalary !== undefined && job.maxSalary !== null && job.maxSalary !== undefined && Number(job.maxSalary) < Number(alert.minSalary)) return false;
  const requiredSkills = skillIds(alert);
  if (requiredSkills.length && !(job.skills || []).some((item) => requiredSkills.includes(Number(item.skillId || item.skill?.id)))) return false;
  return true;
}

function dueSince(alert, now = new Date()) {
  return alert.lastSentAt || new Date(now.getTime() - alertIntervalMs(alert.frequency));
}

function alertIntervalMs(frequency) {
  return frequency === 'INSTANT' ? 60_000 : (frequency === 'WEEKLY' ? 7 : 1) * 86_400_000;
}

function isDue(alert, now = new Date()) {
  return !alert.lastSentAt || now.getTime() - new Date(alert.lastSentAt).getTime() >= alertIntervalMs(alert.frequency);
}

function buildEventKey(alertId, jobIds) {
  return crypto.createHash('sha256').update(`${alertId}:${[...jobIds].sort((a, b) => a - b).join(',')}`).digest('hex');
}

function sameAlertFilters(current, next) {
  const text = item => [normalize(item.keyword), normalize(item.location), item.employmentType ?? null];
  const skills = item => [...new Set(skillIds(item))].sort((a, b) => a - b);
  const salary = value => value == null ? null : Number(value);
  return JSON.stringify([text(current), skills(current), salary(current.minSalary)]) ===
    JSON.stringify([text(next), skills(next), salary(next.minSalary)]);
}

module.exports = { matchesAlert, dueSince, isDue, alertIntervalMs, buildEventKey, sameAlertFilters };
