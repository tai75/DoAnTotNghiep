import { apiRequest, apiBlob } from '../../services/api'
const BASE = '/candidates/me/cv-builder'
const send = (suffix, method, payload, key, signal, withResponse = false, sessionScope) => apiRequest(BASE + suffix, {
  method, ...(payload !== undefined && { body: JSON.stringify(payload) }),
  ...(key && { headers: { 'Idempotency-Key': key } }), signal, sessionScope
}, undefined, withResponse)
export const cvApi = {
  catalog: signal => apiRequest(BASE + '/catalog', { method: 'GET', cache: 'no-store', signal }, 200),
  preview: (selection, signal) => send('/profile-preview', 'POST', { selection }, undefined, signal),
  list: signal => send('/drafts', 'GET', undefined, undefined, signal),
  read: (id, signal) => send('/drafts/' + id, 'GET', undefined, undefined, signal),
  create: (payload, key, signal) => send('/drafts', 'POST', payload, key, signal),
  patch: (id, payload, key, signal) => send('/drafts/' + id, 'PATCH', payload, key, signal),
  remove: (id, revision, key) => apiRequest(BASE + '/drafts/' + id, {
    method: 'DELETE', headers: { 'Idempotency-Key': key, 'If-Match': '"rev-' + revision + '"' }
  }),
  export: (draft, revision, key, signal) => send('/drafts/' + draft + '/exports', 'POST', { expectedRevision: revision }, key, signal, true),
  exportStatus: (id, signal) => send('/exports/' + id, 'GET', undefined, undefined, signal, true),
  cancel: (id, signal) => send('/exports/' + id, 'DELETE', undefined, undefined, signal),
  pdf: (id, mode, signal) => apiBlob(BASE + '/exports/' + id + '/pdf?mode=' + mode, { signal }),
  publish: (id, payload, key, scope, signal) => send('/exports/' + id + '/publish', 'POST', payload, key, signal, true, scope),
  publishRecovery: (draftId, { key, artifactId }, scope, signal) => apiRequest(BASE + '/drafts/' + draftId + '/publish-recovery?' +
    new URLSearchParams({ operationId: key, artifactId }), { cache: 'no-store', signal, sessionScope: scope }, 200),
  fencePublish: (draftId, artifactId, key, scope, signal) => send('/drafts/' + draftId + '/publish-recovery/fence',
    'POST', { artifactId }, key, signal, false, scope)
}
