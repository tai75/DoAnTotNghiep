const { Prisma } = require('@prisma/client');

// Keep the grammar shared by SQL matching and the response projection. Fields
// with recognizable private text are withheld whole, rather than searched raw.
const plainText = String.raw`^[\p{L}\p{M}\p{Nd}\p{Zs}\t\r\n.,()'’+&:!?;#%_–—/•·-]*$`;
const areaText = String.raw`^[\p{L}\p{M}\p{Zs}.,()'’–—-]*$`;
const privateMarker = [
  String.raw`&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);|%[0-9a-f]{2}`,
  String.raw`(?:https?|ftp|file|mailto|data|javascript)\s*:|[a-z][a-z0-9+.-]*\s*://|www[.]|(?<![\p{L}\p{Nd}.-])(?:[\p{L}\p{Nd}-]+[.])+(?!(?:js|jsx|ts|tsx|hcm)(?=$|[^\p{L}\p{Nd}/:]))\p{L}{2,}(?=$|[^\p{L}\p{Nd}])`,
  String.raw`(?:^|[\s(])(?:/(?:[a-z0-9._-]+/)+|[a-z]:/|(?:uploads|storage|resumes)/)`,
  String.raw`(?:^|[^\p{L}\p{M}])(?:e-?mail|gmail|hotmail|sđt|sdt|điện thoại|dien thoai|phone|liên hệ|lien he|địa chỉ|dia chi|đường|duong|ngõ|ngo|hẻm|hem|số nhà|so nha|street|road|alley|ngày sinh|sinh ngày|date of birth|cccd|cmnd)(?=$|[^\p{L}\p{M}])`
].join('|');
const calendarText = String.raw`(?<!\p{Nd})(?:[12][0-9]{3}[-/][0-9]{1,2}[-/][0-9]{1,2}|[0-9]{1,2}[-/][0-9]{1,2}[-/][12][0-9]{3}|[12][0-9]{3}\s*[-–—]\s*[12][0-9]{3})(?!\p{Nd})`;
const phoneText = String.raw`(?:\p{Nd}[\p{Zs}\t\r\n().+\-–—/]*){6,}\p{Nd}`;
const plainPattern = new RegExp(plainText, 'u');
const areaPattern = new RegExp(areaText, 'u');
const privatePattern = new RegExp(privateMarker, 'iu');
const calendarPattern = new RegExp(calendarText, 'gu');
const phonePattern = new RegExp(phoneText, 'u');

function safeText(value, area = false) {
  if (typeof value !== 'string') return null;
  const allowed = area ? areaPattern : plainPattern;
  if (!allowed.test(value) || privatePattern.test(value) || phonePattern.test(value.replace(calendarPattern, ' '))) return null;
  return value.trim() || null;
}

function safeTextMatch(column, needle, area = false) {
  const allowed = area ? areaText : plainText;
  return Prisma.sql`(
    LOCATE(${needle}, ${column}) > 0
    AND REGEXP_LIKE(${column}, ${allowed}, 'c')
    AND NOT REGEXP_LIKE(${column}, ${privateMarker}, 'i')
    AND NOT REGEXP_LIKE(REGEXP_REPLACE(${column}, ${calendarText}, ' '), ${phoneText}, 'c')
  )`;
}

const candidateListSelect = {
  id: true, headline: true, desiredPosition: true, location: true, desiredLocation: true,
  yearsExperience: true, desiredSalary: true, desiredEmploymentType: true,
  user: { select: { fullName: true } },
  skills: { select: { skill: { select: { id: true, name: true } } } }
};

const candidateDetailSelect = {
  ...candidateListSelect,
  bio: true,
  experiences: { select: { title: true, company: true, description: true, fromDate: true, toDate: true, isCurrent: true } },
  educations: { select: { school: true, major: true, degree: true, fromDate: true, toDate: true } },
  projects: { select: { name: true, description: true, technologies: true } }
};

function profileSummary(candidate) {
  const skills = (candidate.skills || []).flatMap(({ skill }) => {
    const name = safeText(skill?.name);
    return name ? [{ id: skill.id, name }] : [];
  });
  return {
    id: candidate.id,
    fullName: safeText(candidate.user?.fullName) || 'Người tìm việc',
    headline: safeText(candidate.headline),
    desiredPosition: safeText(candidate.desiredPosition),
    location: safeText(candidate.location, true),
    desiredLocation: safeText(candidate.desiredLocation, true),
    yearsExperience: candidate.yearsExperience?.toString() ?? null,
    skills
  };
}

function dateOnly(date) {
  return date?.toISOString().slice(0, 10) ?? null;
}

function projectTechnologies(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value.map((item) => safeText(item)).filter(Boolean) : [];
}

function talentProfile(candidate) {
  return {
    ...profileSummary(candidate),
    bio: safeText(candidate.bio),
    desiredSalary: candidate.desiredSalary?.toString() ?? null,
    desiredEmploymentType: candidate.desiredEmploymentType ?? null,
    experiences: (candidate.experiences || []).map((item) => ({
      title: safeText(item.title), company: safeText(item.company), description: safeText(item.description),
      fromDate: dateOnly(item.fromDate), toDate: dateOnly(item.toDate), isCurrent: item.isCurrent
    })),
    educations: (candidate.educations || []).map((item) => ({
      school: safeText(item.school), major: safeText(item.major), degree: safeText(item.degree),
      fromDate: dateOnly(item.fromDate), toDate: dateOnly(item.toDate)
    })),
    projects: (candidate.projects || []).map((item) => ({
      name: safeText(item.name), description: safeText(item.description),
      technologies: projectTechnologies(item.technologies)
    }))
  };
}

function discoveryProfile(candidate) {
  const { fullName, skills, ...summary } = profileSummary(candidate);
  return {
    ...summary,
    bio: safeText(candidate.bio),
    desiredSalary: candidate.desiredSalary?.toString() ?? null,
    desiredEmploymentType: candidate.desiredEmploymentType ?? null,
    user: { fullName },
    skills: skills.map((skill) => ({ candidateId: candidate.id, skillId: skill.id, skill }))
  };
}

module.exports = { safeText, safeTextMatch, candidateListSelect, candidateDetailSelect, profileSummary, talentProfile, discoveryProfile };
