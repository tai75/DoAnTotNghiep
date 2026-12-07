const { createHash } = require('node:crypto');

const FENCE_OPERATION = 'ai-chat-reserve-fence-v1';
const FENCE_CODE = 'AI_CHAT_OPERATION_FENCED';
const FENCE_DIGEST = '!' + '0'.repeat(63);
const DAY_MS = 86400000;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LEGACY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestIdFor(owner, operationId) {
  const bytes = createHash('sha256').update(['job-connect/ai-chat/operation/v1', owner, operationId].join('\0')).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function inOperationWindow(operationId, now, windowMs) {
  const issuedAt = Number.parseInt(operationId.slice(0, 8) + operationId.slice(9, 13), 16);
  return issuedAt <= now + 5000 && now < issuedAt + windowMs;
}

module.exports = { FENCE_OPERATION, FENCE_CODE, FENCE_DIGEST, DAY_MS, OPERATION_ID, LEGACY_ID, requestIdFor, inOperationWindow };
