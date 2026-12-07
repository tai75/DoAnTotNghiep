'use strict';

const { validateExportReadiness, settings } = require('./document');
const { BuilderError } = require('./errors');

const PLAYWRIGHT_VERSION = '1.64.1';
const BROWSER_VERSION = '156.0.8078.4';
const BROWSER_REVISION = '1248';
const RENDERER = 'playwright-1.64.1-chromium-headless-shell-1248';
const PAGE = 'a4-v1';
const FONT_VERSIONS = { lexend: '1.007', 'noto-serif': '2.015' };
const PALETTES = { navy: '#1e4f83', teal: '#1b655b', graphite: '#394457' };
const LABELS = { target: 'Vị trí ứng tuyển', summary: 'Giới thiệu', experience: 'Kinh nghiệm', education: 'Học vấn',
  skills: 'Kỹ năng', projects: 'Dự án', certificates: 'Chứng chỉ', activities: 'Hoạt động', languages: 'Ngoại ngữ' };
const formatMonth = month => month && month.slice(5) + '/' + month.slice(0, 4);
const joined = values => values.filter(Boolean).join(' · ');
const dates = ({ startMonth, endMonth, current }) =>
  [formatMonth(startMonth), current ? 'Hiện tại' : formatMonth(endMonth)].filter(Boolean).join(' – ');

function recordFor(id, r) {
  switch (id) {
    case 'experience': return [r.company, joined([r.title, dates(r)]), [r.description]];
    case 'education': return [r.school, joined([r.major, r.degree, dates(r)]), [r.description]];
    case 'projects': return [r.name, dates(r), [r.description, joined(r.technologies), r.link]];
    case 'certificates': return [r.name, joined([r.issuer, formatMonth(r.issuedMonth)]), [r.link]];
    case 'activities': return [r.organization, joined([r.role, dates(r)]), [r.description]];
    case 'languages': return [r.name, r.level, []];
    default: return [r.name, '', []];
  }
}

function sectionItems({ id, data }) {
  const rows = data.records ? data.records.map(r => recordFor(id, r)) : [[null, '', [data.title || data.text]]];
  if (data.note) rows.push([null, '', [data.note]]);
  return rows.map(([title, context, paragraphs]) => ({ title, context, paragraphs: paragraphs.filter(Boolean) }))
    .filter(row => row.title || row.context || row.paragraphs.length);
}

function exportSnapshot(draft, now) {
  const document = validateExportReadiness(draft.document, now);
  const presentation = settings({ templateId: draft.templateId, fontId: draft.fontId, paletteId: draft.paletteId });
  const versions = { ...presentation, templateVersion: presentation.templateId + '-v1',
    fontVersion: FONT_VERSIONS[presentation.fontId], rendererVersion: RENDERER, pageSpecVersion: PAGE };
  const p = document.sections[0].data;
  const projection = { schemaVersion: 1, personal: { name: p.fullName, headline: p.headline,
    contact: [p.email, p.phone, p.location].filter(Boolean) },
    sections: document.sections.slice(1).filter(section => !section.hidden)
      .map(section => ({ label: LABELS[section.id], items: sectionItems(section) })).filter(section => section.items.length) };
  return { versions, projection };
}

function verifyVersions(versions) {
  const v = settings({ templateId: versions?.templateId, fontId: versions?.fontId, paletteId: versions?.paletteId });
  if (versions.templateVersion !== v.templateId + '-v1' || versions.fontVersion !== FONT_VERSIONS[v.fontId] ||
    versions.rendererVersion !== RENDERER || versions.pageSpecVersion !== PAGE) {
    throw new BuilderError('RENDERER_UNAVAILABLE');
  }
  return v;
}

module.exports = { PLAYWRIGHT_VERSION, BROWSER_VERSION, BROWSER_REVISION, PALETTES, exportSnapshot, verifyVersions };
