const config = require('../config/env');
const { listConsents, UNSAFE_STATUSES, AI_CHAT_OPERATION } = require('./aiConsent.service');
const { FENCE_OPERATION, LEGACY_ID } = require('./aiChatOperation');

const CHAT_SCOPE = 'AI_CHAT';
const WHOLE_TURN_MS = 12000;
const CLAIM_MS = 5000;
const BLOCKING = 'AI_CHAT_TURN_IN_PROGRESS';
const UNKNOWN = 'AI_CHAT_OUTCOME_UNKNOWN';

const problems = {
  AI_CHAT_AGE_REQUIRED: [403, 'Xác nhận đủ 18 tuổi để dùng trợ lý AI trên Local.'],
  AI_CHAT_REPHRASE: [422, 'Hãy diễn đạt lại câu hỏi về việc làm, doanh nghiệp, CV hoặc phỏng vấn và bỏ các chi tiết cá nhân.'],
  AI_CHAT_DISABLED: [503, 'Trợ lý AI hiện chưa được bật'],
  AI_CHAT_PROVIDER_UNAVAILABLE: [503, 'Dịch vụ AI hiện chưa sẵn sàng'],
  AI_CHAT_CONSENT_REQUIRED: [403, 'Bạn cần đồng ý chính sách AI trước khi sử dụng trợ lý AI'],
  AI_CHAT_CONSENT_EXPIRED: [403, 'Đồng ý chính sách AI đã hết hiệu lực và cần được cấp lại'],
  AI_CHAT_WITHDRAWAL_PENDING: [403, 'Yêu cầu rút đồng ý AI đang được xử lý'],
  AI_CHAT_RATE_LIMITED: [429, 'Bạn đã đạt giới hạn sử dụng trợ lý AI'],
  AI_CHAT_UNKNOWN_CAP: [429, 'Trợ lý tạm ngừng nhận câu hỏi mới vì còn lượt gửi chưa xác nhận'],
  AI_CHAT_QUEUE_BUSY: [503, 'Trợ lý AI đang bận. Vui lòng kiểm tra lại sau'],
  AI_CHAT_INVALID_REQUEST: [400, 'Dữ liệu đầu vào không hợp lệ'],
  AI_CHAT_NO_DISPATCH: [409, 'Lượt gửi này không chuyển câu hỏi đến nhà cung cấp'],
  AI_CHAT_OPERATION_USED: [409, 'Mã lượt gửi đã được sử dụng'],
  AI_CHAT_OPERATION_FENCED: [409, 'Lượt gửi đã được kết thúc trước khi gửi'],
  AI_CHAT_OPERATION_EXPIRED: [409, 'Mã lượt gửi đã hết thời hạn tiếp nhận'],
  AI_CHAT_CONFIRMED_REJECTED: [503, 'Nhà cung cấp đã từ chối xử lý câu hỏi'],
  AI_CHAT_RESPONSE_INVALID: [502, 'Lượt gửi đã kết thúc nhưng bản phản hồi không khả dụng'],
  AI_CHAT_NOT_FOUND: [404, 'Không tìm thấy lượt gửi'],
  AI_CHAT_AUTH_REQUIRED: [401, 'Phiên đăng nhập không còn hiệu lực'],
  AI_CHAT_ROLE_FORBIDDEN: [403, 'Bạn không có quyền sử dụng trợ lý AI'],
  AI_CHAT_TURN_IN_PROGRESS: [409, 'Đang có lượt gửi cần đối soát'],
  AI_CHAT_OUTCOME_UNKNOWN: [503, 'Chưa xác định được kết quả lượt gửi']
};

class AiChatError extends Error {
  constructor(code, { status, retryAt } = {}) {
    super(problems[code][1]);
    this.code = code;
    this.statusCode = status || problems[code][0];
    this.retryAt = retryAt;
  }
}

const actorScope = actorUserId => ({ actorUserId, scope: CHAT_SCOPE });
const claimUntil = row => Math.min(+row.deadlineAt, +row.createdAt + CLAIM_MS);

function chatEnabledFor(runtime, userId, now = Date.now()) {
  return runtime.aiChatEnabled === true && runtime.aiChatRuntimeMode === 'DEV_STANDARD' &&
    (runtime.localAudience ? runtime.localAudience.expiresAt > now : runtime.aiChatDevUserIds?.includes(userId) === true);
}

function ageReason(runtime, ageUntil, now) {
  if (runtime.localAudience && !(Number.isSafeInteger(ageUntil) && ageUntil > now &&
      ageUntil <= runtime.localAudience.expiresAt)) return 'AI_CHAT_AGE_REQUIRED';
  return null;
}

function providerConfigured(runtime) {
  return runtime.aiChatKeyConfigured === true &&
    runtime.geminiModel === 'gemini-3.5-flash-lite' && runtime.llmTimeoutMs === 8000 &&
    typeof runtime.jwtSecret === 'string' && Boolean(runtime.jwtSecret);
}

async function consentStatus(userId, client) {
  const consent = (await listConsents(userId, client)).find(item => item.scope === CHAT_SCOPE);
  if (consent?.withdrawalStatus === 'PENDING') return 'WITHDRAWAL_PENDING';
  if (consent?.expired) return 'EXPIRED';
  return consent?.active ? 'ACTIVE' : 'REQUIRED';
}

function consentReasonCode(status) {
  if (status === 'WITHDRAWAL_PENDING') return 'AI_CHAT_WITHDRAWAL_PENDING';
  if (status === 'EXPIRED') return 'AI_CHAT_CONSENT_EXPIRED';
  return status === 'REQUIRED' ? 'AI_CHAT_CONSENT_REQUIRED' : null;
}

function primaryReason({ enabled, consentStatus: consent, isProviderConfigured }) {
  if (!enabled) return 'AI_CHAT_DISABLED';
  return consentReasonCode(consent) || (isProviderConfigured ? null : 'AI_CHAT_PROVIDER_UNAVAILABLE');
}

function turnState(row, now) {
  if (!row) return null;
  let state;
  const expiry = row.operation === AI_CHAT_OPERATION ? claimUntil(row) : +row.deadlineAt;
  if (row.status === 'PENDING' && now < expiry) state = 'RESERVED';
  else if (row.status === 'ACTIVE' && row.leaseExpiresAt > new Date(now)) state = 'IN_FLIGHT';
  else if (UNSAFE_STATUSES.includes(row.status)) state = 'UNKNOWN';
  else if (row.status === 'COMPLETED' && row.errorCode !== 'AI_CHAT_RESPONSE_INVALID') state = 'COMPLETED_NO_REPLY';
  else state = 'FAILED_CONFIRMED';
  return { turnId: row.requestId, state, ...(state === 'RESERVED' && { expiresAt: new Date(expiry) }) };
}

async function blocker(client, actorId, now) {
  return await client.aiTransmissionPermit.findFirst({
    where: { ...actorScope(actorId), status: { in: UNSAFE_STATUSES } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  }) || await pendingBlocker(client, actorId, now);
}

function pendingBlocker(client, actorId, now) {
  return client.aiTransmissionPermit.findFirst({
    where: { ...actorScope(actorId), status: 'PENDING', deadlineAt: { gt: new Date(now) }, OR: [
      { operation: { not: AI_CHAT_OPERATION } }, { createdAt: { gt: new Date(now - CLAIM_MS) } }
    ] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  });
}

async function evaluateAiChatCapability({ user, client, runtimeConfig = config, turnId, now = Date.now(), quota, admission, cap }) {
  if (user.role !== 'CANDIDATE') throw new AiChatError('AI_CHAT_ROLE_FORBIDDEN');
  const enabled = chatEnabledFor(runtimeConfig, user.id, now);
  const provider = enabled && providerConfigured(runtimeConfig);
  const consent = await consentStatus(user.id, client);
  const found = turnId ? await client.aiTransmissionPermit.findFirst({
    where: { ...actorScope(user.id), requestId: turnId, operation: { not: FENCE_OPERATION } }
  }) : null;
  if (turnId && (!found || !LEGACY_ID.test(found.requestId))) throw new AiChatError('AI_CHAT_NOT_FOUND');
  let reason = (enabled && ageReason(runtimeConfig, user.ageUntil, now)) ||
    primaryReason({ enabled, consentStatus: consent, isProviderConfigured: provider });
  let owner = {};
  if (!reason) {
    if (admission) {
      owner = await admission(client, user.id, now);
      reason = owner.error?.code ?? null;
    } else {
      const outstanding = turnState(await blocker(client, user.id, now), now);
      if (outstanding) reason = outstanding.state === 'UNKNOWN' ? UNKNOWN : BLOCKING;
    }
  }
  const retryAt = !reason && quota ? await quota(client, user.id, now) : null;
  const capped = !reason && !retryAt && cap ? await cap(client, user.id, now) : false;
  const nextCheck = owner.error?.retryAt ?? retryAt;
  return { capability: {
    enabled, providerConfigured: provider, eligible: true, consentStatus: consent,
    ...(runtimeConfig.localAudience && { localNaturalQuestions: true }),
    canSend: !reason && !retryAt && !capped, canSearchJobs: !reason,
    reasonCode: reason || (retryAt ? 'AI_CHAT_RATE_LIMITED' : capped ? 'AI_CHAT_UNKNOWN_CAP' : null),
    ...(nextCheck && { retryAt: nextCheck }), ...(owner.previousUnknown && { previousUnknown: true }),
    turn: LEGACY_ID.test(found?.requestId ?? '') ? turnState(found, now) : null
  } };
}

module.exports = { CHAT_SCOPE, WHOLE_TURN_MS, CLAIM_MS, BLOCKING, UNKNOWN, AiChatError,
  actorScope, claimUntil, chatEnabledFor, ageReason, providerConfigured, consentStatus, consentReasonCode, primaryReason,
  turnState, blocker, pendingBlocker, evaluateAiChatCapability };
