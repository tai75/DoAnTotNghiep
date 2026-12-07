export const operationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export const legacyTurnPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function createChatOperationId(now = Date.now()) {
  const stamp = now.toString(16).padStart(12, '0')
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  bytes[0] = (bytes[0] & 0x0f) | 0x70
  bytes[2] = (bytes[2] & 0x3f) | 0x80
  const random = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [stamp.slice(0, 8), stamp.slice(8), random.slice(0, 4), random.slice(4, 8), random.slice(8)].join('-')
}

const markerKey = (scope, version) => 'job-connect/chat-recovery/' + version + '/' + scope

export function readChatMarker(scope) {
  try {
    const raw = sessionStorage.getItem(markerKey(scope, 'v2'))
    if (raw !== null) {
      const { operationId } = JSON.parse(raw) ?? {}
      return typeof operationId === 'string' && operationIdPattern.test(operationId) ? { operationId } : {}
    }
    const legacy = sessionStorage.getItem(markerKey(scope, 'v1'))
    if (legacy === null) return null
    const { turnId } = JSON.parse(legacy) ?? {}
    return typeof turnId === 'string' && legacyTurnPattern.test(turnId) ? { turnId: turnId.toLowerCase() } : {}
  } catch { return {} }
}

export function writeChatMarker(scope, operationId) {
  try {
    sessionStorage.setItem(markerKey(scope, 'v2'), JSON.stringify({ operationId }))
    return true
  } catch { return false }
}

export function clearChatMarker(scope, version) {
  try {
    if (!version || version === 'v2') sessionStorage.removeItem(markerKey(scope, 'v2'))
    if (!version || version === 'v1') sessionStorage.removeItem(markerKey(scope, 'v1'))
    return true
  } catch { return false }
}

export function clearMatchingChatOperation(scope, operationId) {
  return Boolean(operationId && readChatMarker(scope)?.operationId === operationId &&
    clearChatMarker(scope, 'v2') && !readChatMarker(scope))
}
