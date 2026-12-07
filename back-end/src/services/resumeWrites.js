'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const config = require('../config/env');
const ApiError = require('../utils/apiError');
const dto = require('../utils/candidateDto');
const storage = require('../storage/localStorage');
const { setPrivateFileHeaders } = require('../storage/httpHeaders');
const { resumeExtensionForMimeType } = require('./resumeFile.service');
const { currentLineage, unavailableLabel } = require('./legacyResumeDisposition');
const { lockTalentCandidate, talentWriteTransaction } = require('./talentInvitation.service');

const ACTIVE_RESUME_LIMIT = 10;
const newestResume = [{ createdAt: 'desc' }, { id: 'desc' }];
const lifecycleFields = { archivedAt: true, lifecycleVersion: true };
const resumeFileSelect = { id: true, candidateId: true, path: true, fileName: true, mimeType: true, size: true };
const resumeLineageSelect = { resumeId: true, candidateId: true, resumePathSnapshot: true };
const activeResumes = candidateId => ({ candidateId, archivedAt: null });
const resumeLifecycle = resume => resume.archivedAt == null ? 'ACTIVE' : 'ARCHIVED';
const cvConflict = (code, message, details) => new ApiError(409, message, { code, ...details });
const stale = () => cvConflict('CV_LIFECYCLE_STALE', 'CV vừa thay đổi. Vui lòng tải lại danh sách CV.');
const notFound = () => new ApiError(404, 'Không tìm thấy CV');
const quota = activeCount => ({ activeCount, activeLimit: ACTIVE_RESUME_LIMIT });
const policy = config.legacyResumeDisposition;
const dispositionTargets = id => Boolean(policy && id === policy.resumeId);
const reusableResumes = candidateId => ({ ...activeResumes(candidateId), ...(policy && { id: { not: policy.resumeId } }) });
const unavailableConflict = () => cvConflict('CV_FILE_UNAVAILABLE', unavailableLabel);

function withResumeOwner(candidateId, work) {
  return talentWriteTransaction(async transaction => {
    if (!await lockTalentCandidate(transaction, candidateId)) throw new ApiError(404, 'Không tìm thấy hồ sơ người tìm việc');
    return work(transaction);
  });
}

async function resumePathReferenced(database, key) {
  const resume = await database.candidateResume.findFirst({ where: { path: key }, select: { id: true } });
  return Boolean(resume || await database.application.findFirst({ where: { resumePathSnapshot: key }, select: { id: true } }));
}

async function resumeApplicationReferenced(database, { id, path }) {
  return Boolean(await database.application.findFirst({
    where: { OR: [{ resumeId: id }, { resumePathSnapshot: path }] },
    select: { id: true }
  }));
}

function assertActiveResume(resume) {
  if (resumeLifecycle(resume) === 'ARCHIVED') {
    throw cvConflict('CV_NOT_ACTIVE', 'CV đã được lưu trữ. Vui lòng chọn CV đang dùng.');
  }
}

function assertReusableResume(resume, id = resume.id) {
  if (dispositionTargets(id)) throw unavailableConflict();
  assertActiveResume(resume);
}

function activeResumeCount(tx, candidateId) {
  return tx.candidateResume.count({ where: activeResumes(candidateId) });
}

async function clearActiveResumeDefault(tx, candidateId) {
  await tx.candidateResume.updateMany({ where: { ...activeResumes(candidateId), isDefault: true },
    data: { isDefault: false } });
}

async function ensureActiveResumeDefault(tx, candidateId) {
  const where = reusableResumes(candidateId);
  if (policy?.candidateId === candidateId) {
    await tx.candidateResume.updateMany({
      where: { ...activeResumes(candidateId), id: policy.resumeId, isDefault: true }, data: { isDefault: false }
    });
  }
  const select = { id: true };
  const current = await tx.candidateResume.findFirst({ where: { ...where, isDefault: true }, select, orderBy: newestResume });
  if (current) return current.id;
  const latest = await tx.candidateResume.findFirst({ where, select, orderBy: newestResume });
  if (!latest) return null;
  await tx.candidateResume.update({ where: { id: latest.id }, data: { isDefault: true } });
  return latest.id;
}

function matchingResumeLineage(application, resume = application.resume) {
  return Boolean(resume && application.resumeId && application.resumePathSnapshot
    && resume.id === application.resumeId && resume.candidateId === application.candidateId
    && resume.path === application.resumePathSnapshot);
}

async function sendResumeAttachment(res, resume, unavailable) {
  if (dispositionTargets(resume.id)) throw unavailable();
  const file = await storage.open(storage.namespaces.resumes, resume.path);
  if (!file) throw unavailable();
  try { setPrivateFileHeaders(res, resume.mimeType, resume.fileName); }
  catch (error) {
    await file.handle.close();
    throw error;
  }
  await storage.send(file, res);
}

// A keyset cursor is scoped to one owner and state. It survives removal of its anchor row.
function cursorProof(candidateId, state, position) {
  return createHmac('sha256', config.jwtSecret).update(['cv-library', candidateId, state, position].join(':')).digest();
}

function encodeLibraryCursor(candidateId, state, row, dateField) {
  const position = Buffer.from(`${+row[dateField]}:${row.id}`).toString('base64url');
  return position + '.' + cursorProof(candidateId, state, position).toString('base64url');
}

function libraryPosition(candidateId, state, cursor, dateField) {
  if (!cursor) return {};
  const [position, proof = ''] = cursor.split('.');
  const decoded = Buffer.from(position, 'base64url').toString('ascii');
  const parsed = /^(-?\d{1,15}):([1-9]\d{0,9})$/.exec(decoded);
  const supplied = Buffer.from(proof, 'base64url');
  const expected = cursorProof(candidateId, state, position);
  if (!parsed || Buffer.from(decoded).toString('base64url') !== position ||
    supplied.toString('base64url') !== proof || supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected) || Number(parsed[2]) > 2_147_483_647) {
    throw new ApiError(400, 'Trang CV không hợp lệ. Vui lòng tải lại danh sách.', { code: 'CV_LIBRARY_CURSOR_INVALID' });
  }
  const date = new Date(Number(parsed[1]));
  return { OR: [{ [dateField]: { lt: date } }, { [dateField]: date, id: { lt: Number(parsed[2]) } }] };
}

function resumeLibrary(database, candidateId, { state, cursor, limit }) {
  const active = state === 'ACTIVE';
  const dateField = active ? 'createdAt' : 'archivedAt';
  const position = libraryPosition(candidateId, state, cursor, dateField);
  return database.$transaction(async tx => {
    const activeCount = await activeResumeCount(tx, candidateId);
    const rows = await tx.candidateResume.findMany({
      where: { candidateId, archivedAt: active ? null : { not: null }, ...position },
      select: { ...dto.resume, ...lifecycleFields, path: true },
      orderBy: [{ [dateField]: 'desc' }, { id: 'desc' }], take: limit + 1
    });
    const items = [];
    for (const row of rows.slice(0, limit)) {
      const targeted = dispositionTargets(row.id);
      const verified = targeted && await currentLineage(tx, policy, { ...row, candidateId });
      const referenced = active && (targeted ? verified : await resumeApplicationReferenced(tx, row));
      items.push({ ...dto.serialize(row, dto.resume), lifecycle: state, lifecycleVersion: row.lifecycleVersion,
        archivedAt: row.archivedAt, canArchive: referenced, canDelete: active && !targeted && !referenced,
        ...(targeted && { availability: 'UNAVAILABLE', isDefault: false }) });
    }
    const nextCursor = rows.length > limit ? encodeLibraryCursor(candidateId, state, rows[limit - 1], dateField) : null;
    return { items, quota: quota(activeCount), nextCursor };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

async function availableResumeFile(resume) {
  try {
    const entry = await storage.open(storage.namespaces.resumes, resume.path);
    if (!entry) return false;
    try {
      const extension = resumeExtensionForMimeType(resume.mimeType);
      return Boolean(extension && entry.key.toLowerCase().endsWith(extension) &&
        resume.size > 0 && Number(entry.stat.size) === resume.size);
    } finally {
      await entry.handle.close();
    }
  } catch {
    return false;
  }
}

async function changeResumeLifecycle(database, candidateId, id, target, expectedLifecycleVersion) {
  const where = { candidateId, id };
  const select = { id: true, path: true, mimeType: true, size: true, isDefault: true, ...lifecycleFields };
  const restoring = target === 'ACTIVE';
  let verifiedPath;
  if (restoring && !dispositionTargets(id)) {
    const resume = await database.candidateResume.findFirst({ where, select });
    if (resume && resumeLifecycle(resume) === 'ARCHIVED' && resume.lifecycleVersion === expectedLifecycleVersion &&
      await availableResumeFile(resume)) verifiedPath = resume.path;
  }

  return withResumeOwner(candidateId, async tx => {
    const row = await tx.candidateResume.findFirst({ where, select });
    if (!row) throw notFound();
    if (dispositionTargets(id) && (restoring || !await currentLineage(tx, policy, { ...row, candidateId }))) {
      throw unavailableConflict();
    }
    const atTarget = resumeLifecycle(row) === target;
    const activeCount = await activeResumeCount(tx, candidateId);
    if (atTarget) {
      if (row.lifecycleVersion !== expectedLifecycleVersion && row.lifecycleVersion !== expectedLifecycleVersion + 1) throw stale();
      const currentDefault = await tx.candidateResume.findFirst({
        where: { ...reusableResumes(candidateId), isDefault: true }, select: { id: true }, orderBy: newestResume
      });
      return { id, lifecycle: target, lifecycleVersion: row.lifecycleVersion, isDefault: row.isDefault,
        defaultResumeId: currentDefault?.id ?? null, quota: quota(activeCount) };
    }
    if (row.lifecycleVersion !== expectedLifecycleVersion || row.lifecycleVersion >= 2_147_483_647) throw stale();
    if (restoring) {
      if (activeCount >= ACTIVE_RESUME_LIMIT) {
        throw cvConflict('CV_ACTIVE_QUOTA_EXCEEDED', 'Bạn đã có đủ 10 CV đang dùng.', quota(activeCount));
      }
      if (verifiedPath !== row.path) {
        throw cvConflict('CV_FILE_UNAVAILABLE', 'File CV không khả dụng để khôi phục.');
      }
    } else if (!await resumeApplicationReferenced(tx, row)) {
      throw cvConflict('CV_ARCHIVE_NOT_APPLICABLE', 'Chỉ có thể lưu trữ CV đã dùng để ứng tuyển.');
    }

    const changed = await tx.candidateResume.updateMany({
      where: { ...where, archivedAt: row.archivedAt, lifecycleVersion: expectedLifecycleVersion },
      data: { archivedAt: restoring ? null : new Date(), lifecycleVersion: { increment: 1 }, isDefault: false }
    });
    if (changed.count !== 1) throw stale();
    const defaultResumeId = await ensureActiveResumeDefault(tx, candidateId);
    return { id, lifecycle: target, lifecycleVersion: expectedLifecycleVersion + 1, isDefault: defaultResumeId === id,
      defaultResumeId, quota: quota(activeCount + (restoring ? 1 : -1)) };
  });
}

module.exports = {
  withResumeOwner, resumePathReferenced, resumeApplicationReferenced, assertActiveResume,
  activeResumes, activeResumeCount, ACTIVE_RESUME_LIMIT, clearActiveResumeDefault, ensureActiveResumeDefault,
  resumeLifecycle, resumeFileSelect, resumeLineageSelect, matchingResumeLineage, sendResumeAttachment,
  resumeLibrary, changeResumeLifecycle, reusableResumes, assertReusableResume, dispositionTargets, availableResumeFile
};
