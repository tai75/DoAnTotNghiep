'use strict';

const { z } = require('zod');
const { BuilderError } = require('./errors');

const DOCUMENT_LIMIT = 131072;
const RECORD_LIMIT = 20;
const TEMPLATE_IDS = ['standard', 'modern'];
const FONT_IDS = ['lexend', 'noto-serif'];
const PALETTE_IDS = ['navy', 'teal', 'graphite'];
const defaults = Object.freeze({ templateId: 'standard', fontId: 'lexend', paletteId: 'navy' });
const DEFAULT_NAME = 'CV chưa đặt tên';
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MONTH = /^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/;
const SURROGATE = /[\ud800-\udfff]/u;
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e]/u;
const email = z.string().email();

const fields = {
  personal: { fullName: 150, headline: 180, email: 191, phone: 30, location: 150 },
  target: { title: 180 },
  summary: { text: 3000 },
  experience: { company: 180, title: 180, description: 3000, startMonth: 'month', endMonth: 'month', current: 'boolean' },
  education: { school: 255, major: 180, degree: 120, startMonth: 'month', endMonth: 'month', description: 3000 },
  skills: { name: 120 },
  projects: { name: 180, description: 3000, startMonth: 'month', endMonth: 'month', link: 500, technologies: 'technologies' },
  certificates: { name: 180, issuer: 180, issuedMonth: 'month', link: 500 },
  activities: { organization: 180, role: 180, description: 3000, startMonth: 'month', endMonth: 'month' },
  languages: { name: 80, level: 80 }
};
const mainFields = {
  experience: 'company', education: 'school', skills: 'name', projects: 'name',
  certificates: 'name', activities: 'organization', languages: 'name'
};

const own = (object, key) => Object.hasOwn(object, key);
function exact(value, required, optional = [], invalid = () => { throw new BuilderError('INVALID_REQUEST'); }) {
  if (!value || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
    required.some(key => !own(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) invalid();
}
const normalize = s => s.replace(/\r\n?/g, '\n').normalize('NFC').trim();
const scalarLength = s => [...s].length;
function text(value, max, invalid) {
  if (value === null) return null;
  if (typeof value !== 'string' || SURROGATE.test(value) || UNSAFE.test(value)) invalid();
  const normalized = normalize(value);
  if (max !== 3000 && /[\n\t]/.test(normalized)) invalid();
  if (scalarLength(normalized) > max) invalid();
  return normalized || null;
}

function draftName(value) {
  const invalid = () => { throw new BuilderError('INVALID_REQUEST'); };
  const name = text(value, 120, invalid);
  if (!name) invalid();
  return name;
}

function settings(value) {
  exact(value, ['templateId', 'fontId', 'paletteId']);
  if (!TEMPLATE_IDS.includes(value.templateId) || !FONT_IDS.includes(value.fontId) || !PALETTE_IDS.includes(value.paletteId)) {
    throw new BuilderError('INVALID_REQUEST');
  }
  return { templateId: value.templateId, fontId: value.fontId, paletteId: value.paletteId };
}

function compactCanonical(value) {
  if (Array.isArray(value)) return '[' + value.map(compactCanonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + compactCanonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function invalidDocument(path, code = 'INVALID_VALUE') {
  throw new BuilderError('DOCUMENT_INVALID', { issues: [{ path, code }] });
}

function fieldValue(value, rule, path) {
  const invalid = () => invalidDocument(path);
  if (rule === 'month') {
    const month = text(value, 7, invalid);
    if (month !== null && !MONTH.test(month)) invalid();
    return month;
  }
  if (rule === 'boolean') {
    if (typeof value !== 'boolean') invalid();
    return value;
  }
  if (rule === 'technologies') {
    if (!Array.isArray(value) || value.length > 12) invalid();
    return value.map(item => text(item, 100, invalid) || invalid());
  }
  return text(value, rule, invalid);
}

function normalizeFields(source, shape, path) {
  return Object.fromEntries(Object.entries(shape).map(([key, rule]) => [key, fieldValue(source[key], rule, path + '.' + key)]));
}

function validateDraft(value) {
  exact(value, ['schemaVersion', 'sections'], [], () => invalidDocument('document', 'INVALID_SHAPE'));
  if (value.schemaVersion !== 1) {
    if (Number.isSafeInteger(value.schemaVersion)) throw new BuilderError('SCHEMA_VERSION_UNSUPPORTED');
    invalidDocument('document.schemaVersion');
  }
  if (!Array.isArray(value.sections) || value.sections.length < 1 || value.sections.length > 10) {
    invalidDocument('document.sections');
  }
  const sectionIds = new Set();
  const recordIds = new Set();
  const sections = value.sections.map((section, index) => {
    exact(section, ['id', 'hidden', 'data'], [], () => invalidDocument('document.sections', 'INVALID_SHAPE'));
    const { id, hidden, data } = section;
    if (typeof id !== 'string' || !own(fields, id) || sectionIds.has(id) || typeof hidden !== 'boolean' ||
      (index === 0 && (id !== 'personal' || hidden))) invalidDocument('document.sections');
    sectionIds.add(id);
    const path = 'document.sections.' + id;
    if (!own(mainFields, id)) {
      exact(data, Object.keys(fields[id]), [], () => invalidDocument(path, 'INVALID_SHAPE'));
      return { id, hidden, data: normalizeFields(data, fields[id], path) };
    }
    exact(data, id === 'education' ? ['records', 'note'] : ['records'], [], () => invalidDocument(path, 'INVALID_SHAPE'));
    if (!Array.isArray(data.records) || data.records.length > RECORD_LIMIT) invalidDocument(path + '.records');
    const records = data.records.map(record => {
      const recordPath = path + '.records';
      exact(record, ['id', ...Object.keys(fields[id])], [], () => invalidDocument(recordPath, 'INVALID_SHAPE'));
      if (typeof record.id !== 'string' || !UUID4.test(record.id) || recordIds.has(record.id)) {
        invalidDocument(recordPath + '.id');
      }
      recordIds.add(record.id);
      const normalized = normalizeFields(record, fields[id], recordPath);
      if (normalized.current && normalized.endMonth !== null) invalidDocument(recordPath + '.endMonth');
      return { id: record.id, ...normalized };
    });
    return { id, hidden, data: id === 'education' ? { records, note: text(data.note, 255, () => invalidDocument(path + '.note')) } : { records } };
  });
  const document = { schemaVersion: 1, sections };
  if (Buffer.byteLength(compactCanonical(document), 'utf8') > DOCUMENT_LIMIT) throw new BuilderError('DOCUMENT_TOO_LARGE');
  return document;
}

function emptyDocument() {
  return {
    schemaVersion: 1,
    sections: ['personal', 'target', 'summary', 'experience', 'education', 'skills', 'projects'].map(id => ({
      id, hidden: false,
      data: id === 'education' ? { records: [], note: null } :
        own(mainFields, id) ? { records: [] } : Object.fromEntries(Object.keys(fields[id]).map(key => [key, null]))
    }))
  };
}

function complete({ id, data }) {
  if (id === 'personal') return data.fullName !== null && scalarLength(data.fullName) >= 2;
  if (id === 'target') return data.title !== null;
  if (id === 'summary') return data.text !== null;
  return Boolean(data.note || data.records.some(record => record[mainFields[id]] !== null));
}

function completion(value) {
  const visible = validateDraft(value).sections.filter(section => !section.hidden);
  return Math.round(100 * visible.filter(complete).length / visible.length);
}

function httpUrl(value) {
  if (!/^https?:\/\//i.test(value) || /\s/.test(value) || value.includes('\\')) return false;
  try {
    const url = new URL(value);
    const authority = value.slice(value.indexOf('://') + 3).split(/[/?#]/, 1)[0];
    return Boolean(authority && url.hostname && !authority.includes('@') && !url.username && !url.password);
  } catch {
    return false;
  }
}

const populated = record => Object.entries(record).some(([key, value]) =>
  key !== 'id' && value !== null && value !== false && (!Array.isArray(value) || value.length > 0));

function validateExportReadiness(value, now = new Date()) {
  const document = validateDraft(value);
  const visible = document.sections.filter(section => !section.hidden);
  const issues = [];
  const add = (path, code) => issues.push({ path: 'document.sections.' + path, code });
  const personal = visible[0];
  if (!complete(personal)) add('personal.fullName', 'REQUIRED');
  if (!visible.some(section => !['personal', 'target'].includes(section.id) && complete(section))) {
    issues.push({ path: 'document.sections', code: 'PROFESSIONAL_CONTENT_REQUIRED' });
  }
  const contact = personal.data;
  if (contact.email && !email.safeParse(contact.email).success) add('personal.email', 'INVALID_EMAIL');
  if (contact.phone && (!/^\+?[0-9 ().-]+$/.test(contact.phone) ||
    !/^\d{7,15}$/.test(contact.phone.replace(/\D/g, '')))) add('personal.phone', 'INVALID_PHONE');
  const month = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(now);
  for (const { id, data } of visible.filter(section => own(mainFields, section.id))) {
    const path = id + '.records.';
    for (const record of data.records.filter(populated)) {
      if (!record[mainFields[id]]) add(path + mainFields[id], 'REQUIRED');
      if (record.link && !httpUrl(record.link)) add(path + 'link', 'INVALID_URL');
      if (record.startMonth && record.endMonth && record.startMonth > record.endMonth) add(path + 'endMonth', 'MONTH_ORDER');
      if (record.current && (!record.startMonth || record.startMonth > month)) add(path + 'startMonth', 'CURRENT_START_MONTH');
    }
  }
  if (issues.length) throw new BuilderError('EXPORT_INVALID', { issues });
  return document;
}

module.exports = { DOCUMENT_LIMIT, RECORD_LIMIT, UUID4, MONTH, SURROGATE, UNSAFE, fields, defaults, DEFAULT_NAME,
  exact, own, normalize, scalarLength, draftName, settings, compactCanonical, validateDraft, emptyDocument,
  completion, validateExportReadiness, httpUrl };
