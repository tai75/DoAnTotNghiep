const ApiError = require('../utils/apiError');

const APPLICATION_STATUSES = Object.freeze([
  'APPLIED',
  'REVIEWING',
  'SHORTLISTED',
  'INTERVIEWING',
  'OFFERED',
  'ACCEPTED',
  'REJECTED',
  'WITHDRAWN'
]);

const TERMINAL_STATUSES = new Set(['ACCEPTED', 'REJECTED', 'WITHDRAWN']);
const RECRUITER_TARGET_STATUSES = new Set([
  'REVIEWING',
  'SHORTLISTED',
  'INTERVIEWING',
  'OFFERED',
  'ACCEPTED',
  'REJECTED'
]);

const APPLICATION_TRANSITION_OPERATIONS = Object.freeze({
  STATUS_UPDATE: 'STATUS_UPDATE',
  INTERVIEW_CREATE: 'INTERVIEW_CREATE',
  REAPPLY: 'REAPPLY'
});

const APPLICATION_ERROR_CODES = Object.freeze({
  TRANSITION_NOT_ALLOWED: 'APPLICATION_TRANSITION_NOT_ALLOWED',
  TERMINAL: 'APPLICATION_TERMINAL',
  STATUS_STALE: 'APPLICATION_STATUS_STALE',
  INTERVIEW_CONFLICT: 'APPLICATION_INTERVIEW_CONFLICT',
  NOTE_REQUIRED: 'APPLICATION_TRANSITION_NOTE_REQUIRED'
});

const RECRUITER_STATUS_TRANSITIONS = Object.freeze({
  APPLIED: new Set(['REVIEWING', 'SHORTLISTED', 'OFFERED', 'REJECTED']),
  REVIEWING: new Set(['SHORTLISTED', 'OFFERED', 'REJECTED']),
  SHORTLISTED: new Set(['REVIEWING', 'OFFERED', 'REJECTED']),
  INTERVIEWING: new Set(['REVIEWING', 'SHORTLISTED', 'OFFERED', 'REJECTED']),
  OFFERED: new Set(['REVIEWING', 'SHORTLISTED', 'ACCEPTED', 'REJECTED']),
  ACCEPTED: new Set(),
  REJECTED: new Set(),
  WITHDRAWN: new Set()
});

const CORRECTION_TRANSITIONS = new Set([
  'SHORTLISTED:REVIEWING',
  'INTERVIEWING:REVIEWING',
  'INTERVIEWING:SHORTLISTED',
  'OFFERED:REVIEWING',
  'OFFERED:SHORTLISTED'
]);

function normalizedTransitionReason(reason) {
  return typeof reason === 'string' ? reason.trim() : '';
}

function isCorrectionTransition(currentStatus, targetStatus) {
  return CORRECTION_TRANSITIONS.has(`${currentStatus}:${targetStatus}`);
}

function transitionFailure(reason) {
  if (reason === 'TERMINAL_STATUS') {
    return new ApiError(409, 'Hồ sơ ứng tuyển đã kết thúc và không thể mở lại.', { code: APPLICATION_ERROR_CODES.TERMINAL });
  }
  if (reason === 'NOTE_REQUIRED') {
    return new ApiError(400, 'Vui lòng nhập lý do điều chỉnh trạng thái.', { code: APPLICATION_ERROR_CODES.NOTE_REQUIRED });
  }
  return new ApiError(409, 'Không thể chuyển đơn ứng tuyển từ trạng thái hiện tại.', {
    code: APPLICATION_ERROR_CODES.TRANSITION_NOT_ALLOWED
  });
}

function transitionDecision(currentStatus, targetStatus, actor, options = {}) {
  const operation = options.operation || APPLICATION_TRANSITION_OPERATIONS.STATUS_UPDATE;
  const reason = normalizedTransitionReason(options.reason);
  if (!APPLICATION_STATUSES.includes(currentStatus) || !APPLICATION_STATUSES.includes(targetStatus)) {
    return { allowed: false, reason: 'UNKNOWN_STATUS' };
  }
  if (!['CANDIDATE', 'RECRUITER'].includes(actor)) return { allowed: false, reason: 'UNKNOWN_ACTOR' };
  if (operation === APPLICATION_TRANSITION_OPERATIONS.REAPPLY) {
    return actor === 'CANDIDATE' && currentStatus === 'WITHDRAWN' && targetStatus === 'APPLIED'
      ? { allowed: true, noOp: false, requiresNoActiveInterviews: true }
      : { allowed: false, reason: 'REAPPLY_WORKFLOW' };
  }
  if (actor === 'CANDIDATE') {
    if (currentStatus === targetStatus && targetStatus === 'WITHDRAWN') return { allowed: true, noOp: true };
    if (TERMINAL_STATUSES.has(currentStatus)) return { allowed: false, reason: 'TERMINAL_STATUS' };
    return targetStatus === 'WITHDRAWN'
      ? { allowed: true, noOp: false }
      : { allowed: false, reason: 'CANDIDATE_TARGET' };
  }
  if (actor === 'RECRUITER') {
    if (currentStatus === targetStatus) {
      return RECRUITER_TARGET_STATUSES.has(targetStatus)
        ? { allowed: true, noOp: true }
        : { allowed: false, reason: 'RECRUITER_TARGET' };
    }
    if (TERMINAL_STATUSES.has(currentStatus)) return { allowed: false, reason: 'TERMINAL_STATUS' };
    if (operation === APPLICATION_TRANSITION_OPERATIONS.INTERVIEW_CREATE) {
      if (targetStatus !== 'INTERVIEWING' || !['APPLIED', 'REVIEWING', 'SHORTLISTED', 'OFFERED'].includes(currentStatus)) {
        return { allowed: false, reason: 'INTERVIEW_WORKFLOW' };
      }
      if (currentStatus === 'OFFERED' && !reason) return { allowed: false, reason: 'NOTE_REQUIRED' };
      return {
        allowed: true,
        noOp: false,
        correction: currentStatus === 'OFFERED',
        interviewWorkflow: true,
        requiresNoActiveInterviews: true
      };
    }
    if (targetStatus === 'INTERVIEWING') return { allowed: false, reason: 'INTERVIEW_WORKFLOW' };
    if (!RECRUITER_STATUS_TRANSITIONS[currentStatus]?.has(targetStatus)) {
      return { allowed: false, reason: 'RECRUITER_TARGET' };
    }
    const correction = isCorrectionTransition(currentStatus, targetStatus);
    if (correction && !reason) return { allowed: false, reason: 'NOTE_REQUIRED' };
    return {
      allowed: true,
      noOp: false,
      correction,
      requiresNoActiveInterviews: !TERMINAL_STATUSES.has(targetStatus)
    };
  }
  return { allowed: false, reason: 'UNKNOWN_ACTOR' };
}

function assertExpectedStatus(application, expectedStatus) {
  if (expectedStatus && application.status !== expectedStatus) {
    throw new ApiError(409, 'Trạng thái đơn ứng tuyển đã thay đổi. Vui lòng tải lại dữ liệu.', {
      code: APPLICATION_ERROR_CODES.STATUS_STALE
    });
  }
}

const applicationHistorySelect = { id: true, fromStatus: true, toStatus: true, createdAt: true };
const applicationHistoryInclude = { select: applicationHistorySelect, orderBy: { id: 'asc' } };
const isReapplyEvent = (event) => event?.fromStatus === 'WITHDRAWN' && event.toStatus === 'APPLIED';

function applicationHistoryState(application) {
  const events = [...(application.history || [])].sort((left, right) => left.id - right.id);
  const latest = events.at(-1);
  const valid = latest && Number.isInteger(latest.id) && latest.id > 0 && latest.toStatus === application.status &&
    (latest.toStatus !== 'WITHDRAWN' || validWithdrawal(latest));
  const statusVersion = valid ? latest.id : !latest && application.status !== 'WITHDRAWN' ? 0 : null;
  return { events, latest, statusVersion, hasReapplied: events.some(isReapplyEvent) };
}

function applicationHistoryUnavailable() {
  return new ApiError(409, 'Hồ sơ này hiện chưa thể ứng tuyển lại.', { code: 'APPLICATION_HISTORY_UNAVAILABLE' });
}

function applicationStatusStale() {
  return new ApiError(409, 'Trạng thái đơn ứng tuyển đã thay đổi. Vui lòng tải lại dữ liệu.', {
    code: APPLICATION_ERROR_CODES.STATUS_STALE
  });
}

function assertApplicationStatusVersion(application, expectedVersion, withdrawalExpectedStatus) {
  const state = applicationHistoryState(application);
  if (expectedVersion === undefined && state.hasReapplied) {
    throw new ApiError(409, 'Vui lòng tải lại hồ sơ trước khi tiếp tục.', { code: 'APPLICATION_STATUS_VERSION_REQUIRED' });
  }
  if (expectedVersion === undefined) {
    if (state.statusVersion === null && application.status !== 'WITHDRAWN') throw applicationHistoryUnavailable();
    return;
  }
  if (state.statusVersion === null) throw applicationHistoryUnavailable();
  if (withdrawalExpectedStatus !== undefined && application.status === 'WITHDRAWN') {
    if ((expectedVersion === state.statusVersion && withdrawalExpectedStatus === 'WITHDRAWN') ||
        (expectedVersion === (state.events.at(-2)?.id ?? 0) && withdrawalExpectedStatus === state.latest.fromStatus)) return;
    throw applicationStatusStale();
  }
  if (expectedVersion !== state.statusVersion) throw applicationStatusStale();
}

function validWithdrawal(event) {
  return event?.toStatus === 'WITHDRAWN' && APPLICATION_STATUSES.includes(event.fromStatus) &&
    !TERMINAL_STATUSES.has(event.fromStatus);
}

function decideApplicationReapply(application, expectedWithdrawalId) {
  const { events, statusVersion } = applicationHistoryState(application);
  if (statusVersion === null) throw applicationHistoryUnavailable();
  const withdrawalIndex = events.findLastIndex(event => event.toStatus === 'WITHDRAWN');
  if (withdrawalIndex < 0) {
    if (TERMINAL_STATUSES.has(application.status)) throw transitionFailure('TERMINAL_STATUS');
    throw new ApiError(409, 'Hồ sơ chưa ở trạng thái đã rút.', { code: 'APPLICATION_REAPPLY_NOT_WITHDRAWN' });
  }
  const withdrawal = events[withdrawalIndex];
  if (!validWithdrawal(withdrawal)) throw applicationHistoryUnavailable();
  if (withdrawal.id !== expectedWithdrawalId) throw applicationStatusStale();
  const successor = events[withdrawalIndex + 1];
  if (isReapplyEvent(successor) && application.status !== 'WITHDRAWN') return { statusVersion, event: successor };
  if (successor || application.status !== 'WITHDRAWN' || statusVersion !== withdrawal.id) throw applicationHistoryUnavailable();
  return { statusVersion, event: null };
}

function currentWithdrawalEventId(application) {
  const { latest, statusVersion } = applicationHistoryState(application);
  return application.status === 'WITHDRAWN' && validWithdrawal(latest) ? statusVersion : null;
}

async function applyApplicationTransition(transaction, {
  application,
  targetStatus,
  actor,
  operation,
  reason,
  activeInterviewCount
}) {
  const decision = transitionDecision(application.status, targetStatus, actor, { operation, reason });
  if (!decision.allowed) throw transitionFailure(decision.reason);
  if (decision.noOp) return { changed: false, application, decision };
  if (decision.requiresNoActiveInterviews && activeInterviewCount !== 0) {
    throw new ApiError(409, 'Hồ sơ còn lịch phỏng vấn đang hoạt động. Vui lòng xử lý lịch trước.', {
      code: APPLICATION_ERROR_CODES.INTERVIEW_CONFLICT
    });
  }

  const claimed = await transaction.application.updateMany({
    where: {
      id: application.id, status: application.status,
      ...(operation === APPLICATION_TRANSITION_OPERATIONS.REAPPLY && { candidateId: application.candidateId })
    },
    data: { status: targetStatus }
  });
  if (claimed.count !== 1) {
    throw new ApiError(409, 'Trạng thái đơn ứng tuyển đã thay đổi. Vui lòng tải lại dữ liệu.', {
      code: APPLICATION_ERROR_CODES.STATUS_STALE
    });
  }
  return { changed: true, application: { ...application, status: targetStatus }, decision };
}

async function recordApplicationStatusAudit(transaction, {
  actorUserId,
  actorRole,
  applicationId,
  fromStatus,
  toStatus,
  source,
  reason,
  withdrawalEventId,
  reapplyEventId
}) {
  const metadata = { fromStatus, toStatus, actorRole, source };
  if (withdrawalEventId !== undefined) metadata.withdrawalEventId = withdrawalEventId;
  if (reapplyEventId !== undefined) metadata.reapplyEventId = reapplyEventId;
  const normalizedReason = normalizedTransitionReason(reason);
  if (normalizedReason) metadata.reason = normalizedReason.slice(0, 2000);
  return transaction.auditLog.create({
    data: {
      userId: actorUserId,
      action: 'APPLICATION_STATUS_UPDATED',
      entity: 'Application',
      entityId: applicationId,
      metadata
    }
  });
}

module.exports = {
  APPLICATION_STATUSES,
  TERMINAL_STATUSES,
  RECRUITER_TARGET_STATUSES,
  RECRUITER_STATUS_TRANSITIONS,
  APPLICATION_TRANSITION_OPERATIONS,
  APPLICATION_ERROR_CODES,
  normalizedTransitionReason,
  isCorrectionTransition,
  transitionDecision,
  assertExpectedStatus,
  applicationHistoryInclude,
  applicationHistoryState,
  assertApplicationStatusVersion,
  currentWithdrawalEventId,
  decideApplicationReapply,
  applyApplicationTransition,
  recordApplicationStatusAudit
};
