'use strict';

const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const { BuilderError } = require('./errors');
const { compactCanonical, emptyDocument, exact, fields, httpUrl, MONTH, normalize, RECORD_LIMIT,
  SURROGATE, UNSAFE, validateDraft } = require('./document');

const PREVIEW_TTL = 10 * 60_000;
const MAPPING_VERSION = 'profile-v1';
const selectionKeys = ['fullName', 'headline', 'email', 'phone', 'location', 'target', 'summary', 'skills',
  'experience', 'education', 'projects'];

function selection(input) {
  exact(input, [], selectionKeys);
  return Object.fromEntries(selectionKeys.map(key => {
    const value = Object.hasOwn(input, key) ? input[key] : false;
    if (typeof value !== 'boolean') throw new BuilderError('INVALID_REQUEST');
    return [key, value];
  }));
}

function profileSelect(chosen) {
  const select = { id: true };
  const user = Object.fromEntries(['fullName', 'email', 'phone'].filter(key => chosen[key]).map(key => [key, true]));
  if (Object.keys(user).length) select.user = { select: user };
  for (const [key, field] of Object.entries({ headline: 'headline', location: 'location', target: 'desiredPosition',
    summary: 'bio', education: 'education' })) {
    if (chosen[key]) select[field] = true;
  }
  if (chosen.skills) select.skills = { orderBy: { skillId: 'asc' }, select: { skill: { select: { name: true } } } };
  if (chosen.experience) select.experiences = { orderBy: { id: 'desc' }, select: {
    company: true, title: true, description: true, fromDate: true, toDate: true, isCurrent: true
  } };
  if (chosen.education) select.educations = { orderBy: { id: 'desc' }, select: {
    school: true, major: true, degree: true, fromDate: true, toDate: true
  } };
  if (chosen.projects) select.projects = { orderBy: { id: 'desc' }, select: {
    name: true, description: true, link: true, technologies: true
  } };
  return select;
}

const legacyUnsafe = new RegExp(UNSAFE.source + '|' + SURROGATE.source, 'gu');

function mapProfile(profile, chosen) {
  const document = emptyDocument();
  const data = Object.fromEntries(document.sections.map(section => [section.id, section.data]));
  const warnings = new Map();
  function warn(code, field, count = 1) {
    const key = code + ':' + field;
    warnings.set(key, { code, field, count: (warnings.get(key)?.count || 0) + count });
  }
  function importText(value, max, field) {
    if (value == null) return null;
    if (typeof value !== 'string') {
      warn('LEGACY_VALUE_DROPPED', field);
      return null;
    }
    const clean = value.replace(legacyUnsafe, '');
    let normalized = normalize(clean);
    if (max !== 3000) normalized = normalized.replace(/[\n\t]+/g, ' ');
    if (clean !== value || (max !== 3000 && /[\n\t]/.test(normalize(clean)))) {
      warn('LEGACY_TEXT_SANITIZED', field);
    }
    const scalars = [...normalized];
    if (scalars.length > max) {
      warn('TEXT_TRUNCATED', field);
      return scalars.slice(0, max).join('').trim() || null;
    }
    return normalized || null;
  }
  function importMonth(value, field, required = false) {
    const month = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 7) : null;
    if (month && MONTH.test(month)) return month;
    if (required || value != null) warn('LEGACY_MONTH_MISSING_OR_INVALID', field);
    return null;
  }
  let sequence = 0;
  function importRecords(id, values, mapper, mainKey) {
    const field = id + '.records';
    for (const value of values) {
      const record = mapper(value);
      if (!Object.values(record).some(item => Array.isArray(item) ? item.length : Boolean(item))) {
        warn('RECORD_DROPPED', field);
        continue;
      }
      if (data[id].records.length >= RECORD_LIMIT) {
        warn('RECORD_LIMIT', field);
        continue;
      }
      if (!record[mainKey]) warn('RECORD_INCOMPLETE', field + '.' + mainKey);
      const placeholder = '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');
      data[id].records.push({ id: placeholder, ...record });
    }
  }
  for (const [key, max] of Object.entries(fields.personal)) {
    const source = ['fullName', 'email', 'phone'].includes(key) ? profile.user : profile;
    if (chosen[key]) data.personal[key] = importText(source?.[key], max, 'personal.' + key);
  }
  if (chosen.target) data.target.title = importText(profile.desiredPosition, 180, 'target.title');
  if (chosen.summary) data.summary.text = importText(profile.bio, 3000, 'summary.text');
  if (chosen.skills) importRecords('skills', profile.skills || [], item => ({
    name: importText(item.skill?.name, 120, 'skills.records.name')
  }), 'name');

  function dates(id, row, current = false) {
    const path = id + '.records.';
    const startMonth = importMonth(row.fromDate, path + 'startMonth', true);
    const endMonth = current ? null : importMonth(row.toDate, path + 'endMonth');
    if (startMonth && endMonth && startMonth > endMonth) warn('LEGACY_MONTH_ORDER', path + 'endMonth');
    return { startMonth, endMonth };
  }
  if (chosen.experience) importRecords('experience', profile.experiences || [], row => ({
    company: importText(row.company, 180, 'experience.records.company'),
    title: importText(row.title, 180, 'experience.records.title'),
    description: importText(row.description, 3000, 'experience.records.description'),
    ...dates('experience', row, row.isCurrent === true), current: row.isCurrent === true
  }), 'company');
  if (chosen.education) {
    importRecords('education', profile.educations || [], row => ({
      school: importText(row.school, 255, 'education.records.school'),
      major: importText(row.major, 180, 'education.records.major'),
      degree: importText(row.degree, 120, 'education.records.degree'),
      ...dates('education', row), description: null
    }), 'school');
    if (!data.education.records.some(row => row.school)) data.education.note = importText(profile.education, 255, 'education.note');
  }
  if (chosen.projects) importRecords('projects', profile.projects || [], row => {
    let link = importText(row.link, 500, 'projects.records.link');
    if (link && !httpUrl(link)) {
      link = null;
      warn('LEGACY_VALUE_DROPPED', 'projects.records.link');
    }
    const technologies = [];
    const path = 'projects.records.technologies';
    if (row.technologies != null && !Array.isArray(row.technologies)) warn('LEGACY_VALUE_DROPPED', path);
    for (const item of Array.isArray(row.technologies) ? row.technologies : []) {
      if (typeof item !== 'string') {
        warn('LEGACY_VALUE_DROPPED', path);
        continue;
      }
      const technology = importText(item, 100, path);
      if (!technology) warn('LEGACY_VALUE_DROPPED', path);
      else if (technologies.length < 12) technologies.push(technology);
      else warn('TECHNOLOGY_LIMIT', path);
    }
    return {
      name: importText(row.name, 180, 'projects.records.name'),
      description: importText(row.description, 3000, 'projects.records.description'),
      startMonth: null, endMonth: null, link, technologies
    };
  }, 'name');

  return { documentPreview: validateDraft(document), warnings: [...warnings.values()] };
}

const tokenPattern = /^v1\.([1-9]\d{0,14})\.([A-Za-z0-9_-]{43})$/;
function tokenParts(token) {
  if (typeof token !== 'string') throw new BuilderError('INVALID_REQUEST');
  const match = tokenPattern.exec(token);
  if (!match) throw new BuilderError('INVALID_REQUEST');
  return { deadline: Number(match[1]), mac: match[2] };
}

function makeMac(secret, owner, chosen, mapped, deadline) {
  if (!secret || secret.length !== 32) throw new BuilderError('SERVICE_UNAVAILABLE');
  return createHmac('sha256', secret).update('job-connect.cv-builder.profile-preview.v1\0')
    .update(compactCanonical({ owner, chosen, ...mapped, mappingVersion: MAPPING_VERSION, deadline })).digest('base64url');
}

function createPreview(secret, owner, chosen, mapped, now) {
  const deadline = now.getTime() + PREVIEW_TTL;
  const mac = makeMac(secret, owner, chosen, mapped, deadline);
  return { ...mapped, importToken: 'v1.' + deadline + '.' + mac, expiresAt: new Date(deadline).toISOString() };
}

function assertPreviewCurrent(secret, owner, chosen, mapped, token, now) {
  const { deadline, mac } = tokenParts(token);
  if (deadline <= now.getTime()) throw new BuilderError('PROFILE_PREVIEW_EXPIRED');
  const expected = makeMac(secret, owner, chosen, mapped, deadline);
  if (!timingSafeEqual(Buffer.from(mac, 'ascii'), Buffer.from(expected, 'ascii'))) {
    throw new BuilderError('PROFILE_PREVIEW_STALE');
  }
  return deadline;
}

function allocateRecordIds(document) {
  return { ...document, sections: document.sections.map(section => {
    if (!section.data.records) return section;
    return { ...section, data: { ...section.data, records: section.data.records.map(record => ({ ...record, id: randomUUID() })) } };
  }) };
}

module.exports = { selection, profileSelect, mapProfile, tokenParts, createPreview, assertPreviewCurrent, allocateRecordIds };
