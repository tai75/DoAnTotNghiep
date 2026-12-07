const cluster = require('cluster');
const config = require('../config/env');
const prisma = require('../config/prisma');
const { FENCE_OPERATION } = require('./aiChatOperation');
const { aiFeatureDisabled, rejectLegacyAi } = require('./aiScopePolicy');

const AI_POLICY_VERSION = '2026-11-10';
const AI_PROVIDER = 'google-gemini-developer-api';
const AI_CHAT_OPERATION = 'ai-chat-mvp-v1';
const AI_SCOPES = Object.freeze([
  'RESUME_IMPORT', 'RESUME_JOB_ANALYSIS', 'MATCHING_EXPLANATION', 'SEMANTIC_MATCHING',
  'AI_CHAT', 'JOB_DESCRIPTION', 'RECRUITER_AI_DISCOVERY'
]);
const SAFE_TERMINAL_STATUSES = Object.freeze(['COMPLETED', 'CANCELLED', 'FAILED']);
const UNSAFE_STATUSES = Object.freeze(['ACTIVE', 'TIMED_OUT_UNCONFIRMED', 'ORPHANED_UNCONFIRMED']);
const activeRequests = new Map();

class AiConsentError extends Error {
  constructor(message = 'Bạn cần đồng ý chính sách AI cho chức năng này trước khi tiếp tục', code = 'ai_consent_required', statusCode = 403) {
    super(message);
    this.name = 'AiConsentError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

class AiCapacityError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AiCapacityError';
    this.code = code;
    this.statusCode = 503;
    this.retryable = true;
  }
}

class AiSemaphore {
  constructor({ maxConcurrent, maxQueue, queueTimeoutMs, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) throw new Error('AI_MAX_CONCURRENT phải là số nguyên dương');
    if (!Number.isInteger(maxQueue) || maxQueue < 0) throw new Error('AI_MAX_QUEUE phải là số nguyên không âm');
    if (!Number.isFinite(queueTimeoutMs) || queueTimeoutMs <= 0) throw new Error('AI_QUEUE_TIMEOUT_MS phải lớn hơn 0');
    this.maxConcurrent = maxConcurrent;
    this.maxQueue = maxQueue;
    this.queueTimeoutMs = queueTimeoutMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.active = 0;
    this.queue = [];
  }

  acquire(timeoutMs = this.queueTimeoutMs) {
    const boundedTimeoutMs = Math.min(this.queueTimeoutMs, timeoutMs);
    if (!Number.isFinite(boundedTimeoutMs) || boundedTimeoutMs <= 0) {
      return Promise.reject(new AiCapacityError('Hết thời gian chờ dịch vụ AI', 'ai_queue_timeout'));
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(this.releaseHandle());
    }
    if (this.queue.length >= this.maxQueue) return Promise.reject(new AiCapacityError('Dịch vụ AI đang quá tải', 'ai_queue_overflow'));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      entry.timer = this.setTimer(() => {
        const index = this.queue.indexOf(entry);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new AiCapacityError('Hết thời gian chờ dịch vụ AI', 'ai_queue_timeout'));
      }, boundedTimeoutMs);
      this.queue.push(entry);
    });
  }

  releaseHandle() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        this.clearTimer(next.timer);
        next.resolve(this.releaseHandle());
      } else this.active = Math.max(0, this.active - 1);
    };
  }

  snapshot() {
    return { active: this.active, queued: this.queue.length, maxConcurrent: this.maxConcurrent, maxQueue: this.maxQueue };
  }
}

const outboundSemaphore = new AiSemaphore({
  maxConcurrent: config.aiMaxConcurrent,
  maxQueue: config.aiMaxQueue,
  queueTimeoutMs: config.aiQueueTimeoutMs
});

function assertScope(scope) {
  if (!AI_SCOPES.includes(scope)) throw new AiConsentError('Phạm vi đồng ý AI không hợp lệ', 'invalid_ai_consent_scope');
}

function assertSupportedAiTopology(environment = process.env) {
  const {
    AI_OUTBOUND_PROCESS_COUNT: configuredCount = String(config.aiOutboundProcessCount),
    WEB_CONCURRENCY: webConcurrency = '1',
    NODE_APP_INSTANCE: pm2Instance = '0',
    NODE_UNIQUE_ID: workerId
  } = environment;
  if (configuredCount !== '1' || webConcurrency !== '1' || pm2Instance !== '0' || cluster.isWorker || workerId !== undefined) {
    throw new AiCapacityError('AI outbound yêu cầu đúng một backend Node process', 'ai_multi_process_unsupported');
  }
}

function normalizeRequirements(requirements) {
  const unique = new Map();
  for (const requirement of requirements || []) {
    if (!Number.isInteger(requirement?.userId)) throw new AiConsentError();
    assertScope(requirement.scope);
    unique.set(`${requirement.userId}:${requirement.scope}`, { userId: requirement.userId, scope: requirement.scope });
  }
  return [...unique.values()].sort((left, right) => left.userId - right.userId || left.scope.localeCompare(right.scope));
}

async function activeConsents(requirements, client = prisma, { lock = false } = {}) {
  const normalized = normalizeRequirements(requirements);
  if (!normalized.length) throw new AiConsentError();
  if (!lock) {
    const records = await client.aiConsent.findMany({ where: {
      policyVersion: AI_POLICY_VERSION, withdrawnAt: null, withdrawalRequestedAt: null,
      OR: normalized.map(({ userId, scope }) => ({ userId, scope }))
    } });
    if (records.length !== normalized.length) throw new AiConsentError();
    return records;
  }
  const conditions = normalized.map(() => '(user_id = ? AND scope = ?)').join(' OR ');
  const parameters = normalized.flatMap(({ userId, scope }) => [userId, scope]);
  const rows = await client.$queryRawUnsafe(
    `SELECT id, user_id userId, scope, version FROM ai_consents WHERE policy_version = ? AND withdrawn_at IS NULL AND withdrawal_requested_at IS NULL AND (${conditions}) FOR UPDATE`,
    AI_POLICY_VERSION, ...parameters
  );
  if (rows.length !== normalized.length) throw new AiConsentError();
  return rows;
}

function consentView(record, expired = false) {
  const withdrawalStatus = record?.withdrawalCompletedAt || record?.withdrawnAt
    ? 'COMPLETED'
    : record?.withdrawalRequestedAt ? 'PENDING' : 'NONE';
  return {
    scope: record?.scope,
    policyVersion: record?.policyVersion || AI_POLICY_VERSION,
    grantedAt: record && !record.withdrawnAt ? record.grantedAt : null,
    withdrawnAt: record?.withdrawnAt || null,
    withdrawalRequestedAt: record?.withdrawalRequestedAt || null,
    withdrawalCompletedAt: record?.withdrawalCompletedAt || null,
    withdrawalStatus,
    active: Boolean(record && !record.withdrawnAt && !record.withdrawalRequestedAt),
    version: record?.version || 0,
    expired
  };
}

async function listConsents(userId, client = prisma) {
  const records = await client.aiConsent.findMany({ where: { userId }, orderBy: { scope: 'asc' } });
  const currentByScope = new Map(records.filter((record) => record.policyVersion === AI_POLICY_VERSION).map((record) => [record.scope, record]));
  return AI_SCOPES.map((scope) => {
    const current = currentByScope.get(scope);
    if (current) return consentView(current);
    const old = records.find((record) => record.scope === scope);
    return { ...consentView(old, Boolean(old)), scope, policyVersion: old?.policyVersion || AI_POLICY_VERSION, active: false };
  });
}

async function grantConsent(userId, scope, client = prisma) {
  assertScope(scope);
  if (scope !== 'AI_CHAT') throw aiFeatureDisabled();
  return client.$transaction(async (tx) => {
    const existing = await tx.aiConsent.findUnique({ where: { userId_scope_policyVersion: { userId, scope, policyVersion: AI_POLICY_VERSION } } });
    if (!existing) return tx.aiConsent.create({ data: { userId, scope, policyVersion: AI_POLICY_VERSION } });
    if (existing.withdrawalRequestedAt && !existing.withdrawalCompletedAt) {
      throw new AiConsentError('Yêu cầu rút đồng ý đang được xử lý, không thể tự động khôi phục', 'ai_withdrawal_pending', 409);
    }
    if (!existing.withdrawnAt) return existing;
    const updated = await tx.aiConsent.updateMany({
      where: { id: existing.id, version: existing.version, withdrawnAt: { not: null }, withdrawalCompletedAt: { not: null } },
      data: { grantedAt: new Date(), withdrawnAt: null, withdrawalRequestedAt: null, withdrawalCompletedAt: null, version: { increment: 1 } }
    });
    if (updated.count !== 1) throw new AiConsentError('Trạng thái đồng ý vừa thay đổi, vui lòng thử lại', 'ai_consent_conflict', 409);
    return tx.aiConsent.findUnique({ where: { id: existing.id } });
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function usageState(status, errorCode, now) {
  const terminal = SAFE_TERMINAL_STATUSES.includes(status);
  return {
    outcome: terminal ? status === 'COMPLETED' ? 'SUCCEEDED' : 'FAILED' : 'STARTED',
    errorCode: errorCode || null,
    completedAt: terminal ? now : null
  };
}

async function updatePermitUsage(tx, permit, status, errorCode, now) {
  const updated = await tx.aiUsageEvent.updateMany({
    where: { permitId: permit.id }, data: usageState(status, errorCode, now)
  });
  if (permit.operation === AI_CHAT_OPERATION && updated.count !== 1) {
    throw new Error('Chat permit is missing its usage event');
  }
}

async function cancelPendingPermits(tx, where, reason, now) {
  const permits = await tx.aiTransmissionPermit.findMany({
    where: { ...where, AND: [...[where.AND ?? []].flat(), { operation: { not: FENCE_OPERATION } }], status: 'PENDING' },
    select: { id: true, version: true, operation: true }
  });
  let cancelled = 0;
  for (const permit of permits) {
    const result = await tx.aiTransmissionPermit.updateMany({
      where: { id: permit.id, version: permit.version, operation: { not: FENCE_OPERATION }, status: 'PENDING' },
      data: { status: 'CANCELLED', cancelRequestedAt: now, completedAt: now, errorCode: reason, version: { increment: 1 } }
    });
    if (result.count === 1) {
      await updatePermitUsage(tx, permit, 'CANCELLED', reason, now);
      cancelled++;
    }
  }
  return cancelled;
}

async function finalizeWithdrawal(consentId, client, now) {
  return client.$transaction(async (tx) => {
    const blockers = await tx.aiTransmissionPermit.count({ where: {
      bindings: { some: { consentId } }, operation: { not: FENCE_OPERATION }, status: { in: UNSAFE_STATUSES }
    } });
    if (blockers) return null;
    await cancelPendingPermits(tx, { bindings: { some: { consentId } } }, 'consent_withdrawal_requested', now);
    const updated = await tx.aiConsent.updateMany({
      where: { id: consentId, withdrawalRequestedAt: { not: null }, withdrawalCompletedAt: null },
      data: { withdrawnAt: now, withdrawalCompletedAt: now, version: { increment: 1 } }
    });
    return updated.count === 1 ? tx.aiConsent.findUnique({ where: { id: consentId } }) : tx.aiConsent.findUnique({ where: { id: consentId } });
  }, { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });
}

async function withdrawConsent(userId, scope, client = prisma, dependencies = {}) {
  assertScope(scope);
  const nowImpl = dependencies.nowImpl || Date.now;
  const waitImpl = dependencies.waitImpl || wait;
  const waitTimeoutMs = dependencies.waitTimeoutMs ?? config.aiWithdrawalWaitMs;
  const pollMs = dependencies.pollMs ?? config.aiWithdrawalPollMs;
  await recoverAiPermits(client, { nowImpl });
  const requestedAt = new Date(nowImpl());
  const requested = await client.$transaction(async (tx) => {
    const rows = await tx.$queryRawUnsafe(
      'SELECT id, withdrawal_requested_at withdrawalRequestedAt, withdrawal_completed_at withdrawalCompletedAt, withdrawn_at withdrawnAt FROM ai_consents WHERE user_id = ? AND scope = ? AND policy_version = ? FOR UPDATE',
      userId, scope, AI_POLICY_VERSION
    );
    const existing = rows[0];
    if (!existing) return { missing: true };
    if (existing.withdrawalCompletedAt || existing.withdrawnAt) return { completed: true, consentId: Number(existing.id) };
    if (!existing.withdrawalRequestedAt) {
      await tx.aiConsent.update({ where: { id: Number(existing.id) }, data: { withdrawalRequestedAt: requestedAt, version: { increment: 1 } } });
    }
    await cancelPendingPermits(tx, { bindings: { some: { consentId: Number(existing.id) } } }, 'consent_withdrawal_requested', requestedAt);
    const running = await tx.aiTransmissionPermit.findMany({
      where: { bindings: { some: { consentId: Number(existing.id) } }, operation: { not: FENCE_OPERATION }, status: { in: UNSAFE_STATUSES } },
      select: { requestId: true }
    });
    return { completed: false, consentId: Number(existing.id), running };
  }, { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });

  if (requested.missing || requested.completed) return { status: 'COMPLETED', consent: null, blockers: [] };
  for (const permit of requested.running) activeRequests.get(permit.requestId)?.controller.abort(new Error('consent_withdrawal_requested'));

  const deadline = nowImpl() + waitTimeoutMs;
  const immediate = await finalizeWithdrawal(requested.consentId, client, new Date(nowImpl()));
  if (immediate) return { status: 'COMPLETED', consent: immediate, blockers: [] };
  while (nowImpl() < deadline) {
    const completed = await finalizeWithdrawal(requested.consentId, client, new Date(nowImpl()));
    if (completed) return { status: 'COMPLETED', consent: completed, blockers: [] };
    await waitImpl(Math.min(pollMs, Math.max(0, deadline - nowImpl())));
  }
  const blockers = await client.aiTransmissionPermit.findMany({
    where: { bindings: { some: { consentId: requested.consentId } }, operation: { not: FENCE_OPERATION }, status: { in: UNSAFE_STATUSES } },
    select: { requestId: true, status: true, deadlineAt: true }
  });
  return { status: 'PENDING', consentId: requested.consentId, blockers };
}

async function settlePermit(client, permit, status, errorCode, nowImpl) {
  const now = new Date(nowImpl());
  return client.$transaction(async (tx) => {
    const updated = await tx.aiTransmissionPermit.updateMany({
      where: { id: permit.id, status: 'ACTIVE', leaseToken: permit.leaseToken, version: permit.version },
      data: { status, ...usageCompletion(status, errorCode, now), leaseExpiresAt: now, version: { increment: 1 } }
    });
    if (updated.count !== 1) throw new AiConsentError('Permit AI đã mất quyền sở hữu; kết quả không được tái sử dụng', 'ai_permit_lease_lost', 409);
    await tx.aiUsageEvent.update({
      where: { id: permit.eventId },
      data: usageState(status, errorCode, now)
    });
    if (status === 'TIMED_OUT_UNCONFIRMED' || status === 'ORPHANED_UNCONFIRMED') {
      await tx.auditLog.create({ data: {
        action: `AI_PERMIT_${status}`, entity: 'AiTransmissionPermit', entityId: permit.id,
        metadata: { requestId: permit.requestId, errorCode: errorCode || null, safeForWithdrawal: false }
      } });
    }
  }, { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });
}

function usageCompletion(status, errorCode, now) {
  return { completedAt: SAFE_TERMINAL_STATUSES.includes(status) ? now : null, errorCode: errorCode || null };
}

async function withAiRequestController(permit, controller, work) {
  activeRequests.set(permit.requestId, { controller, permitId: permit.id });
  try { return await work(); }
  finally { activeRequests.delete(permit.requestId); }
}

const isAiRequestActive = requestId => activeRequests.has(requestId);

async function orphanExpiredAiPermit(tx, permit, now) {
  if (isAiRequestActive(permit.requestId)) return 0;
  const updated = await tx.aiTransmissionPermit.updateMany({
    where: { id: permit.id, operation: { not: FENCE_OPERATION }, status: 'ACTIVE', leaseExpiresAt: { lte: now } },
    data: { status: 'ORPHANED_UNCONFIRMED', errorCode: 'lease_expired_without_confirmation', version: { increment: 1 } }
  });
  if (updated.count) {
    await updatePermitUsage(tx, permit, 'ORPHANED_UNCONFIRMED', 'lease_expired_without_confirmation', now);
    await tx.auditLog.create({ data: { action: 'AI_PERMIT_ORPHANED', entity: 'AiTransmissionPermit', entityId: permit.id,
      metadata: { reason: 'active_lease_expired', safeForWithdrawal: false } } });
  }
  return updated.count;
}

async function orphanExpiredChatPermits(tx, actorUserId, now) {
  const permits = await tx.aiTransmissionPermit.findMany({
    where: { actorUserId, scope: 'AI_CHAT', operation: AI_CHAT_OPERATION, status: 'ACTIVE', leaseExpiresAt: { lte: now } },
    select: { id: true, requestId: true, operation: true }
  });
  for (const permit of permits) await orphanExpiredAiPermit(tx, permit, now);
}

async function recoverAiPermits(client = prisma, dependencies = {}) {
  const now = new Date((dependencies.nowImpl || Date.now)());
  const transmission = { operation: { not: FENCE_OPERATION } };
  const pending = await client.aiTransmissionPermit.findMany({ where: { ...transmission, status: 'PENDING', deadlineAt: { lte: now } }, select: { id: true } });
  const active = await client.aiTransmissionPermit.findMany({ where: { ...transmission, status: 'ACTIVE', leaseExpiresAt: { lte: now } }, select: { id: true, requestId: true, operation: true } });
  let cancelled = 0;
  let orphaned = 0;
  for (const permit of pending) {
    cancelled += await client.$transaction(async (tx) => {
      const count = await cancelPendingPermits(tx, { id: permit.id, deadlineAt: { lte: now } }, 'permit_expired_before_claim', now);
      if (count) await tx.auditLog.create({ data: { action: 'AI_PERMIT_RECOVERED_CANCELLED', entity: 'AiTransmissionPermit', entityId: permit.id, metadata: { reason: 'pending_deadline_expired' } } });
      return count;
    }, { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });
  }
  for (const permit of active) {
    if (isAiRequestActive(permit.requestId)) continue;
    orphaned += await client.$transaction(tx => orphanExpiredAiPermit(tx, permit, now),
      { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });
  }
  return { cancelled, orphaned };
}

async function reconcileAmbiguousPermit(permitId, options, client = prisma) {
  if (!Number.isInteger(options?.reviewedByUserId) || options.providerConfirmedTerminated !== true || !['COMPLETED', 'FAILED'].includes(options.resolution)) {
    throw new AiConsentError('Reconciliation cần xác nhận kết thúc từ provider và người duyệt hợp lệ', 'ai_reconciliation_evidence_required', 400);
  }
  return client.$transaction(async (tx) => {
    const permit = await tx.aiTransmissionPermit.findUnique({ where: { id: permitId } });
    if (!permit || permit.operation === FENCE_OPERATION || !['TIMED_OUT_UNCONFIRMED', 'ORPHANED_UNCONFIRMED'].includes(permit.status)) {
      throw new AiConsentError('Permit không ở trạng thái ambiguous', 'ai_reconciliation_invalid_state', 409);
    }
    const now = new Date();
    const errorCode = options.errorCode || permit.errorCode;
    const updated = await tx.aiTransmissionPermit.updateMany({
      where: { id: permit.id, status: permit.status, version: permit.version },
      data: { status: options.resolution, completedAt: now, errorCode, version: { increment: 1 } }
    });
    if (updated.count !== 1) throw new AiConsentError('Permit vừa thay đổi trong lúc reconciliation', 'ai_reconciliation_conflict', 409);
    await updatePermitUsage(tx, permit, options.resolution, errorCode, now);
    await tx.auditLog.create({ data: {
      userId: options.reviewedByUserId, action: 'AI_PERMIT_MANUAL_RECONCILIATION', entity: 'AiTransmissionPermit', entityId: permit.id,
      metadata: { fromStatus: permit.status, toStatus: options.resolution, providerConfirmedTerminated: true, evidenceReference: String(options.evidenceReference || '').slice(0, 200) }
    } });
    return { permitId: permit.id, status: options.resolution };
  }, { maxWait: config.aiDbMaxWaitMs, timeout: config.aiDispatchTransactionTimeoutMs });
}

async function shutdownAiPermits(dependencies = {}) {
  for (const request of activeRequests.values()) request.controller.abort(new Error('process_shutdown'));
  if (dependencies.waitMs > 0) await (dependencies.waitImpl || wait)(dependencies.waitMs);
  return activeRequests.size;
}

module.exports = {
  AI_POLICY_VERSION, AI_PROVIDER, AI_SCOPES, SAFE_TERMINAL_STATUSES, UNSAFE_STATUSES, AI_CHAT_OPERATION,
  AiCapacityError, AiConsentError, AiSemaphore, activeConsents, assertSupportedAiTopology,
  executeWithConsent: rejectLegacyAi, grantConsent, listConsents, outboundAiRequest: rejectLegacyAi, outboundSemaphore,
  reconcileAmbiguousPermit, recoverAiPermits, orphanExpiredChatPermits, isAiRequestActive, shutdownAiPermits, withdrawConsent,
  cancelPendingPermits, settlePermit, withAiRequestController
};
