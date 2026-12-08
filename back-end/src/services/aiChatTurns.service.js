const { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const config = require('../config/env');
const prisma = require('../config/prisma');
const {
  AI_PROVIDER, AI_POLICY_VERSION, AI_CHAT_OPERATION, UNSAFE_STATUSES, AiSemaphore, AiCapacityError,
  activeConsents, outboundSemaphore, cancelPendingPermits, settlePermit, withAiRequestController,
  orphanExpiredChatPermits, isAiRequestActive
} = require('./aiConsent.service');
const {
  CHAT_SCOPE, WHOLE_TURN_MS, CLAIM_MS, BLOCKING, UNKNOWN, AiChatError,
  actorScope, claimUntil, chatEnabledFor, ageReason, providerConfigured, consentStatus, primaryReason, blocker, pendingBlocker, evaluateAiChatCapability
} = require('./aiChatRuntime.service');
const { inputSchema, advicePayload, readAdvice, searchJobs, topicCtas } = require('./aiChatPayload.service');
const { FENCE_OPERATION, FENCE_CODE, FENCE_DIGEST, DAY_MS, OPERATION_ID, requestIdFor, inOperationWindow } =
  require('./aiChatOperation');

const { audience } = require('./aiDevAudience.service');
const localQuestion = require('./aiLocalQuestion.service');

const chatKey = config.aiChatKeyConfigured ? process.env.AI_CHAT_GEMINI_API_KEY : null;
const configured = runtime => Boolean(chatKey) && providerConfigured(runtime);
const startupRuntime = Object.freeze({
  aiChatEnabled: config.aiChatEnabled && (!process.env.AI_CHAT_DEV_AUDIENCE || Boolean(audience)) &&
    config.nodeEnv === 'development' &&
    config.bindHost === '127.0.0.1' && config.aiOutboundProcessCount === 1,
  aiChatDevUserIds: config.aiChatDevUserIds,
  localAudience: audience,
  aiChatRuntimeMode: config.aiChatRuntimeMode,
  aiChatKeyConfigured: Boolean(chatKey),
  geminiModel: config.geminiModel, llmTimeoutMs: config.llmTimeoutMs, jwtSecret: config.jwtSecret
});

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = DAY_MS;
const QUEUE_MS = 750;
const SEARCH_MS = 2000;
const PROVIDER_MS = 8000;
const UNKNOWN_COOLDOWN_MS = 60000;
const UNKNOWN_CAP = 'AI_CHAT_UNKNOWN_CAP';
const leaseOwner = 'chat:' + process.pid + ':' + randomUUID();
const settings = { maxWait: 500, timeout: 1200, isolationLevel: 'ReadCommitted' };
const mvp = { scope: CHAT_SCOPE, operation: AI_CHAT_OPERATION };
const unknown = () => new AiChatError(UNKNOWN);
const noDispatch = () => new AiChatError('AI_CHAT_NO_DISPATCH');
const stopRuleSql = readFileSync(resolve(__dirname, '../../../pilot-stop-rule.sql'), 'utf8').trimEnd().replace(/;$/u, '');

async function stopRuleAllows(client) {
  try {
    const [row] = await client.$queryRawUnsafe(stopRuleSql);
    return row?.operator_signal === 'MONITOR' || row?.operator_signal === 'ALERT_REVIEW';
  } catch {
    return false;
  }
}

async function requireStopRule(client) {
  if (!await stopRuleAllows(client)) throw new AiChatError('AI_CHAT_PROVIDER_UNAVAILABLE');
}

function within(deadline, now, work, onExpiry) {
  const time = deadline - now();
  if (time <= 0) return Promise.reject(onExpiry());
  let timer;
  const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(onExpiry()), time); });
  return Promise.race([Promise.resolve().then(work), expired]).finally(() => clearTimeout(timer));
}

async function verifyActor(tx, actor, now) {
  const [user] = await tx.$queryRaw`SELECT status, role, token_version AS tokenVersion
    FROM users WHERE id = ${actor.id} FOR UPDATE`;
  if (!user || user.status !== 'ACTIVE' || Number(user.tokenVersion) !== actor.tokenVersion) {
    throw new AiChatError('AI_CHAT_AUTH_REQUIRED');
  }
  if (user.role !== 'CANDIDATE') throw new AiChatError('AI_CHAT_ROLE_FORBIDDEN');
  const [session] = await tx.$queryRaw`SELECT user_id AS userId, revoked_at AS revokedAt, expires_at AS expiresAt
    FROM auth_sessions WHERE id = ${actor.sessionId} FOR UPDATE`;
  if (!session || Number(session.userId) !== actor.id || session.revokedAt || +session.expiresAt <= now()) {
    throw new AiChatError('AI_CHAT_AUTH_REQUIRED');
  }
}

function requireAudience(actor, runtime, time) {
  const reason = !chatEnabledFor(runtime, actor.id, time) ? 'AI_CHAT_DISABLED' : ageReason(runtime, actor.ageUntil, time);
  if (reason) throw new AiChatError(reason);
}

async function requireReady(tx, actor, runtime, time) {
  requireAudience(actor, runtime, time);
  const reason = primaryReason({ enabled: true,
    isProviderConfigured: configured(runtime), consentStatus: await consentStatus(actor.id, tx) });
  if (reason) throw new AiChatError(reason);
}

async function lockConsent(tx, actor) {
  try {
    return (await activeConsents([{ userId: actor.id, scope: CHAT_SCOPE }], tx, { lock: true }))[0];
  } catch (error) {
    if (error?.code === 'ai_withdrawal_pending') throw new AiChatError('AI_CHAT_WITHDRAWAL_PENDING');
    if (error?.code === 'ai_consent_required') throw new AiChatError('AI_CHAT_CONSENT_REQUIRED');
    throw error;
  }
}

async function primaryTime(tx) {
  const [row] = await tx.$queryRaw`SELECT UTC_TIMESTAMP(3) AS now`;
  if (!(row?.now instanceof Date) || !Number.isFinite(+row.now)) throw unknown();
  return +row.now;
}

function intentDigest(runtime, requestId, actor, consent, input) {
  const key = Buffer.from(hkdfSync('sha256', runtime.jwtSecret, 'job-connect/key-derivation/v1', 'ai-chat/intent/v2', 32));
  try {
    return createHmac('sha256', key).update(JSON.stringify([
      input.operationId, requestId, actor.id, actor.sessionId, AI_POLICY_VERSION, Number(consent.id),
      consent.version, runtime.geminiModel, input.topic, input.message,
      ...(runtime.localAudience ? [runtime.localAudience.generation, localQuestion.QUESTION_POLICY, input.projectedPrompt] : [])
    ])).digest('hex');
  } finally { key.fill(0); }
}

function matchesBinding(row, consent) {
  return row.bindings.some(binding => binding.consentId === Number(consent.id) &&
    binding.dataSubjectUserId === Number(consent.userId) && binding.scope === CHAT_SCOPE &&
    binding.policyVersion === AI_POLICY_VERSION && binding.consentVersion === consent.version);
}

function matchesIntent(stored, expected) {
  return /^[a-f0-9]{64}$/.test(stored) && timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(expected, 'hex'));
}

async function quota(client, actorId, now) {
  const midnight = Math.floor(now / DAY) * DAY;
  const recent = { ...mvp, actorUserId: actorId, activatedAt: { gt: new Date(now - HOUR) } };
  const today = { ...mvp, activatedAt: { gte: new Date(midnight) } };
  const systemMinute = { ...mvp, activatedAt: { gt: new Date(now - MINUTE) } };
  if (await client.aiTransmissionPermit.count({ where: today }) >= 30 ||
    await client.aiTransmissionPermit.count({ where: { ...today, actorUserId: actorId } }) >= 5) {
    return new Date(midnight + DAY);
  }
  if (await client.aiTransmissionPermit.count({ where: recent }) >= 8) {
    const oldest = await client.aiTransmissionPermit.findFirst({ where: recent, orderBy: { activatedAt: 'asc' } });
    return new Date(+oldest.activatedAt + HOUR);
  }
  if (await client.aiTransmissionPermit.count({ where: systemMinute }) < 5) return null;
  const oldest = await client.aiTransmissionPermit.findFirst({ where: systemMinute, orderBy: { activatedAt: 'asc' } });
  return new Date(+oldest.activatedAt + MINUTE);
}

async function enforceQuota(tx, actorId, now) {
  const retryAt = await quota(tx, actorId, now);
  if (retryAt) throw new AiChatError('AI_CHAT_RATE_LIMITED', { retryAt });
}

function checkedRequestId(actor, operationId) {
  if (!OPERATION_ID.test(operationId ?? '')) throw new AiChatError('AI_CHAT_INVALID_REQUEST');
  return requestIdFor(actor.id, operationId);
}

function isUnclaimed(row) {
  return row.activatedAt == null && row.leaseOwner == null && row.leaseToken == null && row.leaseExpiresAt == null;
}

async function operationRow(tx, actor, requestId) {
  const row = await tx.aiTransmissionPermit.findUnique({
    where: { requestId }, include: { bindings: true, usageEvent: true }
  });
  if (!row) return null;
  if (row.requestId !== requestId || row.actorUserId !== actor.id || row.scope !== CHAT_SCOPE) throw unknown();
  if (row.operation === FENCE_OPERATION) {
    if (row.status !== 'CANCELLED' || row.errorCode !== FENCE_CODE || row.inputDigest !== FENCE_DIGEST ||
      row.provider !== 'none' || row.model !== 'none' || row.cancelRequestedAt != null || !isUnclaimed(row) ||
      !(row.completedAt instanceof Date) || !Number.isFinite(+row.completedAt) || +row.deadlineAt !== +row.completedAt ||
      row.usageEvent || row.bindings.length) throw unknown();
    return row;
  }
  const usage = row.usageEvent;
  const [binding] = row.bindings;
  const outcomes = { PENDING: 'STARTED', ACTIVE: 'STARTED', TIMED_OUT_UNCONFIRMED: 'STARTED',
    ORPHANED_UNCONFIRMED: 'STARTED', CANCELLED: 'FAILED', FAILED: 'FAILED', COMPLETED: 'SUCCEEDED' };
  const outcome = outcomes[row.status];
  if (row.operation !== AI_CHAT_OPERATION || row.provider !== AI_PROVIDER || !/^[a-f0-9]{64}$/.test(row.inputDigest) ||
    !Number.isFinite(+row.createdAt) || !Number.isFinite(+row.deadlineAt) || row.bindings.length !== 1 ||
    binding.dataSubjectUserId !== actor.id || binding.scope !== CHAT_SCOPE ||
    (row.errorCode === FENCE_CODE && row.status !== 'CANCELLED') ||
    (['PENDING', 'CANCELLED'].includes(row.status) && !isUnclaimed(row)) ||
    (UNSAFE_STATUSES.includes(row.status) && !(row.activatedAt instanceof Date)) ||
    !outcome || !usage || usage.permitId !== row.id || usage.actorUserId !== actor.id || usage.scope !== CHAT_SCOPE ||
    usage.operation !== AI_CHAT_OPERATION || usage.outcome !== outcome || usage.inputDigest !== row.inputDigest ||
    (outcome === 'STARTED' ? row.completedAt != null || usage.completedAt != null :
      !(row.completedAt instanceof Date) || +row.completedAt !== +usage.completedAt)) throw unknown();
  return row;
}

function recoveryReceipt(operationId, row, time) {
  const state = (() => {
    if (!row) return 'UNOBSERVED';
    if (row.operation === FENCE_OPERATION || row.status === 'CANCELLED' && row.errorCode === FENCE_CODE) return 'FENCED';
    if (row.status === 'PENDING') return time < claimUntil(row) ? 'RESERVED' : 'EXPIRED_UNCLAIMED';
    if (row.status === 'ACTIVE' && +row.leaseExpiresAt > time) return 'IN_FLIGHT';
    if (UNSAFE_STATUSES.includes(row.status)) return 'UNKNOWN';
    if (row.status === 'COMPLETED' && row.errorCode !== 'AI_CHAT_RESPONSE_INVALID') return 'COMPLETED_NO_REPLY';
    return 'FAILED_CONFIRMED';
  })();
  return { operationId, state, canFence: row ? row.status === 'PENDING' : inOperationWindow(operationId, time, DAY),
    ...(state === 'RESERVED' && { expiresAt: new Date(claimUntil(row)) }) };
}

function unknownReadyAt(row) {
  // The original deadline and lease use the app clock. Other writes must not extend cooldown.
  return Math.max(+row.deadlineAt, +row.leaseExpiresAt) + UNKNOWN_COOLDOWN_MS;
}

function hasUnknownAccounting(row) {
  return row?.operation === AI_CHAT_OPERATION && UNSAFE_STATUSES.includes(row.status) &&
    row.activatedAt instanceof Date && Number.isFinite(+row.activatedAt) &&
    row.deadlineAt instanceof Date && row.deadlineAt > row.activatedAt &&
    row.leaseExpiresAt instanceof Date && row.leaseExpiresAt >= row.activatedAt && Number.isFinite(unknownReadyAt(row));
}

function rejectUnsafeReplay(permit, time) {
  if (UNSAFE_STATUSES.includes(permit.status)) {
    throw permit.status === 'ACTIVE' && +permit.leaseExpiresAt > time ? new AiChatError(BLOCKING) : unknown();
  }
}

async function cappedUnknown(client, actorId, time) {
  // Activated time is immutable through settlement, sweep and acknowledgement loss.
  const risky = { ...mvp, status: { in: UNSAFE_STATUSES } };
  if (await client.aiTransmissionPermit.count({ where: { ...risky, activatedAt: null } })) return true;
  if (await client.aiTransmissionPermit.count({ where: { ...risky, activatedAt: { gt: new Date(time - HOUR) } } }) >= 3) return true;
  return await client.aiTransmissionPermit.count({
    where: { ...risky, actorUserId: actorId, activatedAt: { gt: new Date(time - DAY) } }
  }) >= 2;
}

async function ownerAdmission(tx, actorId, time, consent, ownRequestId) {
  const latest = await blocker(tx, actorId, time);
  if (!latest || latest.status === 'PENDING' && latest.requestId === ownRequestId) return {};
  if (latest.status === 'PENDING') return { error: new AiChatError(BLOCKING) };
  const permits = await tx.aiTransmissionPermit.findMany({
    where: { ...actorScope(actorId), status: { in: UNSAFE_STATUSES } }
  });
  if (!permits.length) return { error: unknown() };
  const currentConsent = consent ?? (await activeConsents([{ userId: actorId, scope: CHAT_SCOPE }], tx))[0];
  let readyAt = 0;
  for (const permit of permits) {
    if (permit.status === 'ACTIVE' && +permit.leaseExpiresAt > time) return { error: new AiChatError(BLOCKING) };
    if (!hasUnknownAccounting(permit) || isAiRequestActive(permit.requestId)) return { error: unknown() };
    const row = await operationRow(tx, { id: actorId }, permit.requestId);
    if (!hasUnknownAccounting(row) || !matchesBinding(row, currentConsent)) return { error: unknown() };
    readyAt = Math.max(readyAt, unknownReadyAt(row));
  }
  const pending = await pendingBlocker(tx, actorId, time);
  if (pending && pending.requestId !== ownRequestId) return { error: new AiChatError(BLOCKING) };
  if (readyAt > time) return { error: new AiChatError(UNKNOWN, { retryAt: new Date(readyAt) }) };
  return { previousUnknown: true, priorPermitId: latest.id };
}

const testing = config.nodeEnv === 'test';

function buildAiChatTurns(testOptions) {
  const { client = prisma, runtime = testing ? config : startupRuntime, fetchImpl = testing ? (...args) => globalThis.fetch(...args) : globalThis.fetch,
    now = Date.now, sharedSemaphore = outboundSemaphore,
    capacity = new AiSemaphore({ maxConcurrent: 2, maxQueue: 4, queueTimeoutMs: QUEUE_MS })
  } = testOptions ?? {};
  const sendOnce = new WeakSet();
  const claimLane = new AiSemaphore({ maxConcurrent: 1, maxQueue: 2, queueTimeoutMs: QUEUE_MS });

  async function read(actor, turnId) {
    return within(now() + SEARCH_MS, now, () => client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      const { capability } = await evaluateAiChatCapability({
        user: { id: actor.id, role: 'CANDIDATE', ageUntil: actor.ageUntil }, client: tx,
        runtimeConfig: { ...runtime, aiChatKeyConfigured: Boolean(chatKey) && runtime.aiChatKeyConfigured },
        turnId, now: now(), quota, cap: cappedUnknown, admission: ownerAdmission
      });
      if ((capability.canSend || runtime.localAudience && capability.canSearchJobs) && !await stopRuleAllows(tx)) {
        return { ...capability, canSend: false, ...(runtime.localAudience && { canSearchJobs: false }),
          reasonCode: 'AI_CHAT_PROVIDER_UNAVAILABLE' };
      }
      return capability;
    }, settings), unknown);
  }

  function validAction(rawInput, action) {
    const parsed = inputSchema.safeParse(rawInput);
    if (!parsed.success || parsed.data.action !== action) throw new AiChatError('AI_CHAT_INVALID_REQUEST');
    return parsed.data;
  }

  function outboundInput(input) {
    if (!runtime.localAudience) return input;
    const planned = localQuestion.groups(input.message, input.topic);
    if (planned.kind !== 'advice' || planned.topic !== input.topic) throw new AiChatError('AI_CHAT_REPHRASE');
    return { ...input, projectedPrompt: planned.prompt };
  }

  async function prepare(actor, rawInput, startedAt) {
    const input = validAction(rawInput, 'prepare');
    if (!runtime.localAudience) throw new AiChatError('AI_CHAT_DISABLED');
    const unavailable = () => new AiChatError('AI_CHAT_PROVIDER_UNAVAILABLE');
    return within(startedAt + SEARCH_MS, now, () => client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      await requireReady(tx, actor, runtime, now());
      const consent = await lockConsent(tx, actor);
      const admission = await ownerAdmission(tx, actor.id, now(), consent);
      if (admission.error) throw admission.error;
      await requireStopRule(tx);
      const planned = localQuestion.groups(input.message, input.topic);
      if (planned.kind === 'search') return localQuestion.localResults(tx, actor.id, input.message, now());
      return { kind: 'ADVICE_READY', topic: planned.topic };
    }, settings), unavailable);
  }

  async function search(owner, rawInput, startedAt) {
    const actor = { ...owner };
    const input = validAction(rawInput, 'search');
    const unavailable = () => new AiChatError('AI_CHAT_PROVIDER_UNAVAILABLE');
    try {
      return await within(startedAt + SEARCH_MS, now, () => client.$transaction(async tx => {
        await verifyActor(tx, actor, now);
        await requireReady(tx, actor, runtime, now());
        const consent = await lockConsent(tx, actor);
        const admission = await ownerAdmission(tx, actor.id, now(), consent);
        if (admission.error) throw admission.error;
        if (runtime.localAudience) {
          await requireStopRule(tx);
          return localQuestion.localResults(tx, actor.id, input.keyword, now());
        }
        return searchJobs(tx, input.keyword, now());
      }, settings), unavailable);
    } catch (error) {
      if (error instanceof AiChatError) throw error;
      throw unavailable();
    }
  }

  async function reserve(owner, rawInput, startedAt) {
    const actor = { ...owner };
    const input = outboundInput(validAction(rawInput, 'reserve'));
    const requestId = checkedRequestId(actor, input.operationId);
    const deadline = startedAt + WHOLE_TURN_MS;
    return within(deadline, now, () => client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      await requireReady(tx, actor, runtime, now());
      const consent = await lockConsent(tx, actor);
      await requireStopRule(tx);
      const prior = await operationRow(tx, actor, requestId);
      if (prior) throw new AiChatError(prior.operation === FENCE_OPERATION || prior.errorCode === FENCE_CODE ?
        FENCE_CODE : 'AI_CHAT_OPERATION_USED');
      const time = await primaryTime(tx);
      if (Math.max(now(), time) >= Math.min(deadline, startedAt + CLAIM_MS)) throw noDispatch();
      const owner = actorScope(actor.id);
      await cancelPendingPermits(tx, { ...owner, ...mvp, OR: [
        { createdAt: { lte: new Date(time - CLAIM_MS) } }, { deadlineAt: { lte: new Date(time) } }
      ] }, 'AI_CHAT_NO_DISPATCH', new Date(time));
      const appTime = now();
      await orphanExpiredChatPermits(tx, actor.id, new Date(appTime));
      const admission = await ownerAdmission(tx, actor.id, appTime, consent);
      if (admission.error) return admission.error;
      const retryAt = await quota(tx, actor.id, time);
      if (retryAt) return new AiChatError('AI_CHAT_RATE_LIMITED', { retryAt });
      if (await cappedUnknown(tx, actor.id, appTime)) return new AiChatError(UNKNOWN_CAP);
      const admissionTime = await primaryTime(tx);
      if (Math.max(now(), admissionTime) >= startedAt + CLAIM_MS) throw noDispatch();
      if (!inOperationWindow(input.operationId, admissionTime, 60000)) throw new AiChatError('AI_CHAT_OPERATION_EXPIRED');
      const inputDigest = intentDigest(runtime, requestId, actor, consent, input);
      const common = { ...mvp, ...owner, provider: AI_PROVIDER, model: runtime.geminiModel, inputDigest };
      const binding = { consentId: Number(consent.id), dataSubjectUserId: actor.id, scope: CHAT_SCOPE,
        consentVersion: consent.version, policyVersion: AI_POLICY_VERSION };
      const permit = await tx.aiTransmissionPermit.create({ data: {
        ...common, requestId, createdAt: new Date(startedAt), deadlineAt: new Date(deadline), bindings: { create: binding }
      } });
      await tx.aiUsageEvent.create({ data: { ...common, permitId: permit.id, consentId: binding.consentId,
        dataSubjectUserId: actor.id, policyVersion: AI_POLICY_VERSION } });
      return { operationId: input.operationId, state: 'RESERVED', expiresAt: new Date(claimUntil(permit)) };
    }, settings), unknown).then(result => {
      if (result instanceof AiChatError) throw result;
      return result;
    });
  }

  async function claim(actor, input, requestId, body) {
    return client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      await requireReady(tx, actor, runtime, now());
      const consent = await lockConsent(tx, actor);
      const permit = await operationRow(tx, actor, requestId);
      if (!permit) throw new AiChatError('AI_CHAT_NOT_FOUND');
      if (permit.operation === FENCE_OPERATION || permit.errorCode === FENCE_CODE) throw new AiChatError(FENCE_CODE);
      rejectUnsafeReplay(permit, now());
      const time = Math.max(now(), await primaryTime(tx));
      if (permit.status !== 'PENDING' || time >= claimUntil(permit) || permit.model !== runtime.geminiModel ||
        !matchesBinding(permit, consent) || !matchesIntent(permit.inputDigest, intentDigest(runtime, requestId, actor, consent, input))) {
        throw noDispatch();
      }
      await requireStopRule(tx);
      await enforceQuota(tx, actor.id, time);
      const appTime = now();
      await orphanExpiredChatPermits(tx, actor.id, new Date(appTime));
      const admission = await ownerAdmission(tx, actor.id, appTime, consent, requestId);
      if (admission.error) throw admission.error;
      // The claim lane holds through commit. This activation would add one slot to each window.
      if (await cappedUnknown(tx, actor.id, appTime)) throw new AiChatError(UNKNOWN_CAP);
      const activationTime = Math.max(now(), await primaryTime(tx));
      if (activationTime >= claimUntil(permit)) throw noDispatch();
      if (Math.floor(activationTime / DAY) !== Math.floor(time / DAY)) await enforceQuota(tx, actor.id, activationTime);
      const inputDigest = createHash('sha256').update(body).digest('hex');
      const leaseToken = randomUUID();
      const leaseExpiresAt = permit.deadlineAt;
      const result = await tx.aiTransmissionPermit.updateMany({
        where: { id: permit.id, status: 'PENDING', version: permit.version, activatedAt: null, leaseToken: null,
          deadlineAt: { gt: new Date(activationTime) }, createdAt: { gt: new Date(activationTime - CLAIM_MS) } },
        data: { status: 'ACTIVE', inputDigest, activatedAt: new Date(activationTime), leaseToken, leaseOwner, leaseExpiresAt,
          version: { increment: 1 } }
      });
      if (result.count !== 1) throw unknown();
      await tx.aiUsageEvent.update({ where: { id: permit.usageEvent.id }, data: { inputDigest } });
      if (admission.previousUnknown) {
        await tx.auditLog.create({ data: { userId: actor.id, action: 'AI_CHAT_ADMITTED_AFTER_UNKNOWN',
          entity: 'AiTransmissionPermit', entityId: permit.id,
          metadata: { priorPermitId: admission.priorPermitId } } });
      }
      return { ...permit, inputDigest, version: permit.version + 1, eventId: permit.usageEvent.id,
        leaseToken, leaseExpiresAt, sessionId: actor.sessionId };
    }, settings);
  }

  async function beforeTransport(actor, permit) {
    await client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      await requireReady(tx, actor, runtime, now());
      const consent = await lockConsent(tx, actor);
      if (!matchesBinding(permit, consent)) throw noDispatch();
      const current = await tx.aiTransmissionPermit.findFirst({
        where: { id: permit.id, requestId: permit.requestId, actorUserId: actor.id, ...mvp,
          model: permit.model, inputDigest: permit.inputDigest, status: 'ACTIVE', version: permit.version,
          leaseToken: permit.leaseToken, leaseExpiresAt: { gt: new Date(now()) } }
      });
      if (!current || current.cancelRequestedAt) throw noDispatch();
      await requireStopRule(tx);
    }, settings);
  }

  async function sendClaimed(actor, input, permit, body) {
    const controller = new AbortController();
    return withAiRequestController(permit, controller, async () => {
      // A pre-transport authorization failure is safe to settle. An unconfirmed DB commit is kept blocked.
      try {
        await beforeTransport(actor, permit);
      } catch (error) {
        if (!(error instanceof AiChatError)) throw unknown();
        await settlePermit(client, permit, 'FAILED', 'AI_CHAT_NO_DISPATCH', now);
        if (['AI_CHAT_DISABLED', 'AI_CHAT_PROVIDER_UNAVAILABLE'].includes(error.code)) throw noDispatch();
        throw error;
      }
      const cutoff = Math.min(+permit.deadlineAt, now() + PROVIDER_MS, now() + runtime.llmTimeoutMs);
      let transportStarted = false;
      let reply;
      try {
        reply = await within(cutoff, now, async () => {
          if (!sendOnce.delete(permit) || input.action !== 'dispatch' || permit.actorUserId !== actor.id ||
            permit.sessionId !== actor.sessionId || permit.requestId !== requestIdFor(actor.id, input.operationId) ||
            permit.operation !== AI_CHAT_OPERATION || permit.scope !== CHAT_SCOPE ||
            permit.model !== runtime.geminiModel || permit.inputDigest !== createHash('sha256').update(body).digest('hex') ||
            !chatEnabledFor(runtime, actor.id, now()) || ageReason(runtime, actor.ageUntil, now()) || !configured(runtime) ||
            controller.signal.aborted || now() >= cutoff) throw noDispatch();

          transportStarted = true;
          const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models/' + permit.model + ':generateContent', {
            method: 'POST', redirect: 'manual', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chatKey }, body
          });
          return readAdvice(response, { generalGuidance: Boolean(runtime.localAudience) });
        }, () => { controller.abort(); return unknown(); });
        if (controller.signal.aborted) throw unknown();
      } catch {
        if (!transportStarted) {
          await settlePermit(client, permit, 'FAILED', 'AI_CHAT_NO_DISPATCH', now);
          throw noDispatch();
        }
        await settlePermit(client, permit, 'TIMED_OUT_UNCONFIRMED', UNKNOWN, now);
        throw unknown();
      }
      if (reply.rejected) {
        await settlePermit(client, permit, 'FAILED', 'AI_CHAT_CONFIRMED_REJECTED', now);
        throw new AiChatError('AI_CHAT_CONFIRMED_REJECTED');
      }
      await settlePermit(client, permit, 'COMPLETED', reply.invalid ? 'AI_CHAT_RESPONSE_INVALID' : null, now);
      if (reply.invalid) throw new AiChatError('AI_CHAT_RESPONSE_INVALID');
      return { operationId: input.operationId, kind: 'GUIDANCE', message: reply.message, ctas: [{ kind: topicCtas[input.topic] }] };
    });
  }

  async function dispatch(owner, rawInput) {
    const actor = { ...owner };
    const input = outboundInput(validAction(rawInput, 'dispatch'));
    requireAudience(actor, runtime, now());
    if (!configured(runtime)) {
      await within(now() + SEARCH_MS, now, () => client.$transaction(async tx => {
        await verifyActor(tx, actor, now);
        await requireReady(tx, actor, runtime, now());
      }, settings), unknown);
    }
    const requestId = checkedRequestId(actor, input.operationId);
    const started = now();
    const body = advicePayload(input.topic, runtime.localAudience ? input.projectedPrompt : input.message,
      { generalGuidance: Boolean(runtime.localAudience) });
    // A primary status lookup sets the outer bound. The claim independently enforces it under lock.
    const permit = await within(started + SEARCH_MS, now, () => operationRow(client, actor, requestId), unknown);
    if (!permit) throw new AiChatError('AI_CHAT_NOT_FOUND');
    if (permit.operation === FENCE_OPERATION || permit.errorCode === FENCE_CODE) throw new AiChatError(FENCE_CODE);
    rejectUnsafeReplay(permit, now());
    if (permit.status !== 'PENDING' || now() >= claimUntil(permit)) throw noDispatch();
    return within(+permit.deadlineAt, now, async () => {
      const releases = [];
      const waitUntil = Math.min(started + QUEUE_MS, claimUntil(permit));
      try {
        releases.push(await capacity.acquire(waitUntil - now()));
        releases.push(await sharedSemaphore.acquire(waitUntil - now()));
        const unlock = await claimLane.acquire(waitUntil - now());
        let claimed;
        try { claimed = await claim(actor, input, requestId, body); }
        finally { unlock(); }
        sendOnce.add(claimed);
        return await sendClaimed(actor, input, claimed, body);
      } catch (error) {
        if (error instanceof AiCapacityError) throw new AiChatError('AI_CHAT_QUEUE_BUSY');
        if (error instanceof AiChatError) throw error;
        throw unknown();
      } finally { releases.reverse().forEach(release => release()); }
    }, unknown);
  }
  async function recover(actor, operationId) {
    const requestId = checkedRequestId(actor, operationId);
    return within(now() + SEARCH_MS, now, () => client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      const row = await operationRow(tx, actor, requestId);
      const receipt = recoveryReceipt(operationId, row, await primaryTime(tx));
      if (!chatEnabledFor(runtime, actor.id, now()) || ageReason(runtime, actor.ageUntil, now()) ||
          !configured(runtime) || receipt.state !== 'UNKNOWN' ||
        !hasUnknownAccounting(row) || isAiRequestActive(requestId) ||
        unknownReadyAt(row) > now() || row.status === 'ACTIVE' && +row.leaseExpiresAt > now()) return receipt;
      const consent = await lockConsent(tx, actor).catch(error => {
        if (error instanceof AiChatError) return null;
        throw error;
      });
      return consent && matchesBinding(row, consent) ? { ...receipt, canStartNew: true } : receipt;
    }, settings), unknown);
  }

  async function fence(actor, { operationId }) {
    const requestId = checkedRequestId(actor, operationId);
    return within(now() + SEARCH_MS, now, () => client.$transaction(async tx => {
      await verifyActor(tx, actor, now);
      const row = await operationRow(tx, actor, requestId);
      const time = await primaryTime(tx);
      if (row) {
        if (row.status !== 'PENDING') return recoveryReceipt(operationId, row, time);
        const changed = await cancelPendingPermits(tx, { id: row.id, ...mvp }, FENCE_CODE, new Date(time));
        if (changed !== 1) throw unknown();
        return recoveryReceipt(operationId, { ...row, status: 'CANCELLED', errorCode: FENCE_CODE }, time);
      }
      if (!inOperationWindow(operationId, time, DAY)) return recoveryReceipt(operationId, null, time);
      const midnight = Math.floor(time / DAY) * DAY;
      const count = await tx.aiTransmissionPermit.count({ where: {
        ...actorScope(actor.id), operation: FENCE_OPERATION, createdAt: { gte: new Date(midnight) }
      } });
      const insertionTime = await primaryTime(tx);
      if (!inOperationWindow(operationId, insertionTime, DAY)) return recoveryReceipt(operationId, null, insertionTime);
      if (Math.floor(insertionTime / DAY) * DAY !== midnight) throw unknown();
      if (count >= 8) throw new AiChatError('AI_CHAT_RATE_LIMITED', { retryAt: new Date(midnight + DAY) });
      const at = new Date(insertionTime);
      const tombstone = await tx.aiTransmissionPermit.create({ data: {
        ...actorScope(actor.id), requestId, operation: FENCE_OPERATION, status: 'CANCELLED', provider: 'none', model: 'none',
        inputDigest: FENCE_DIGEST, errorCode: FENCE_CODE, createdAt: at, deadlineAt: at, completedAt: at
      } });
      return recoveryReceipt(operationId, tombstone, insertionTime);
    }, settings), unknown);
  }

  return { read, search, prepare, reserve, dispatch, recover, fence };
}

const turns = buildAiChatTurns();

function createAiChatTurns(testOptions) {
  if (testOptions === undefined) return turns;
  if (!testing) throw new TypeError('Chat overrides require the fixture environment');
  return buildAiChatTurns(testOptions);
}

module.exports = { createAiChatTurns };
