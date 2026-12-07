let nextSessionId = 0
let activeSessionId = null
const drafts = new Map()

function clone(value) {
  return value == null ? value : structuredClone(value)
}

function draftKey({ sessionId, userId, companyId, jobId }) {
  return `${sessionId}:${userId}:${companyId}:${jobId}`
}

function belongsToActiveSession(scope) {
  return Boolean(scope?.sessionId && scope.sessionId === activeSessionId && scope.userId && scope.companyId && scope.jobId)
}

export function beginJobEditDraftSession(userId) {
  drafts.clear()
  activeSessionId = `${userId}:${++nextSessionId}`
  return activeSessionId
}

export function clearJobEditDraftSession() {
  drafts.clear()
  activeSessionId = null
}

export function saveJobEditDraft(scope, draft) {
  if (!belongsToActiveSession(scope)) return
  drafts.set(draftKey(scope), clone(draft))
}

export function readJobEditDraft(scope) {
  if (!belongsToActiveSession(scope)) return null
  return clone(drafts.get(draftKey(scope)) || null)
}

export function deleteJobEditDraft(scope) {
  if (!belongsToActiveSession(scope)) return
  drafts.delete(draftKey(scope))
}
