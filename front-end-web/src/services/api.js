import { clearChatMarker } from '../utils/chatRecovery'
import { applicationStatuses } from '../utils/applicationStatus'

const API_URL = (import.meta.env.VITE_API_URL?.trim() || '/api').replace(/\/+$/, '')

let unauthorizedHandler = null
let accessToken = null

const safeErrorDetailKeys = new Set(['code', 'downloadAvailable', 'maxBytes', 'retryAfter', 'verificationStatus', 'version'])
const talentErrorFields = new Set(['filters', 'q', 'skillIds', 'location', 'desiredPosition', 'employmentType',
  'minExperience', 'maxExperience', 'minSalary', 'maxSalary', 'jobId'])

function safeErrorDetails(details, includeTalentFields) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined
  const safe = {}
  for (const [key, value] of Object.entries(details)) {
    if (safeErrorDetailKeys.has(key) && ['string', 'number', 'boolean'].includes(typeof value)) safe[key] = value
  }
  if (details.code === 'INTERVIEW_CREATE_REPLAY_CONFLICT' && Number.isSafeInteger(details.interviewId) && details.interviewId > 0) {
    safe.interviewId = details.interviewId
  }
  if (details.code === 'CV_ACTIVE_QUOTA_EXCEEDED' && Number.isSafeInteger(details.activeCount) && details.activeCount >= 0 &&
    Number.isSafeInteger(details.activeLimit) && details.activeLimit > 0) {
    safe.activeCount = details.activeCount
    safe.activeLimit = details.activeLimit
  }
  if (includeTalentFields && details.fields && typeof details.fields === 'object') {
    safe.fields = Object.freeze(Object.fromEntries(Object.entries(details.fields).filter(([key, value]) =>
      talentErrorFields.has(key) && typeof value === 'string' && value.length <= 200)))
  }
  return Object.keys(safe).length ? Object.freeze(safe) : undefined
}

export class ApiError extends Error {
  constructor(message, { status = 0, isNetworkError = false, details, includeTalentFields = false, jobCategoryField } = {}) {
    super(details?.code === 'AI_FEATURE_DISABLED' ? 'Tính năng này hiện chưa khả dụng.' : message)
    this.name = 'ApiError'
    this.status = status
    this.isNetworkError = isNetworkError
    this.details = safeErrorDetails(details, includeTalentFields)
    this.code = this.details?.code
    if (status === 400 && jobCategoryField && Array.isArray(details?.issues) && details.issues.some(issue =>
      Array.isArray(issue?.path) && issue.path.length === 2 && issue.path.every((part, index) => part === jobCategoryField[index]))) {
      this.jobCategoryField = jobCategoryField[1]
    }
  }
}

const anonymous = Object.freeze({ userId: null, sid: null, generation: 0 })
let session = anonymous
const sameIdentity = (left, right) => left?.userId === right?.userId && left?.sid === right?.sid

export function captureSessionContext() {
  return session
}

export function isCurrentSession(context) {
  return context === session
}

function staleSession() {
  return new ApiError('Phiên đăng nhập đã thay đổi.', { details: { code: 'STALE_SESSION' } })
}

export function assertSessionContext(context, signal) {
  if (context && !isCurrentSession(context)) throw staleSession()
  signal?.throwIfAborted()
}

export function setAccessToken(token, { replace = false } = {}) {
  const identity = token === null ? anonymous : tokenSession(token)
  if (!identity) throw new ApiError('Không thể xác nhận phiên đăng nhập.')
  const prior = session
  accessToken = token
  if (replace || !sameIdentity(identity, prior)) {
    session = Object.freeze({ userId: identity.userId, sid: identity.sid, generation: prior.generation + 1 })
    if (prior.sid && !sameIdentity(prior, session)) {
      void sessionDigest(prior, 'chat').then(scope => {
        if (scope && !sameIdentity(prior, session)) clearChatMarker(scope)
      }).catch(() => {})
    }
  }
  return session
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler
}

function tokenSession(token) {
  try {
    const encoded = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')
    const { sid, userId, role } = JSON.parse(atob(encoded))
    if (typeof sid === 'string' && sid && Number.isSafeInteger(userId) && userId > 0) return { sid, userId, role }
  } catch { /* A bearer without a usable identity cannot authorize a client intent. */ }
  return null
}

async function sessionDigest(context, purpose = 'cv-publish') {
  if (!context?.sid || !globalThis.crypto?.subtle) return null
  const input = new TextEncoder().encode(`job-connect/${purpose}/v1/${context.userId}/${context.sid}`)
  const digest = await crypto.subtle.digest('SHA-256', input)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function ownerDigest(userId, purpose) {
  const context = session
  if (context.userId !== userId) return null
  const scope = await sessionDigest(context, purpose)
  return isCurrentSession(context) ? scope : null
}

export const cvPublishSessionScope = userId => ownerDigest(userId)
export const chatSessionScope = userId => ownerDigest(userId, 'chat')

async function fetchFromApi(path, options, token) {
  options.signal?.throwIfAborted()
  const headers = new Headers(options.headers)
  if (!(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  else headers.delete('Authorization')

  try {
    return await fetch(`${API_URL}${path}`, { ...options, headers, credentials: 'include' })
  } catch (error) {
    options.signal?.throwIfAborted()
    if (['AbortError', 'TimeoutError'].includes(error?.name)) throw error
    throw new ApiError('Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối và thử lại.', { isNetworkError: true })
  }
}

async function readJson(response) {
  if (response.status === 204) return {}
  return response.json().catch(() => ({}))
}

function sessionIdentity(result, expectedRole) {
  const { token, user } = result ?? {}
  const identity = tokenSession(token)
  if (!identity || identity.userId !== user?.id || user.status !== 'ACTIVE' ||
    !['CANDIDATE', 'RECRUITER', 'ADMIN'].includes(user.role) || identity.role !== user.role ||
    (expectedRole && user.role !== expectedRole)) {
    throw new ApiError('Không thể xác nhận phiên đăng nhập.')
  }
  return identity
}

let refreshFlight = null
let authTransition = null

function refreshAccessToken(context) {
  if (context === refreshFlight?.context) return refreshFlight.promise
  const flight = { context }
  refreshFlight = flight
  flight.promise = (async () => {
    try {
      const response = await fetchFromApi('/auth/refresh', {
        method: 'POST', signal: AbortSignal.timeout?.(15_000)
      }, null)
      const result = await readJson(response)
      assertSessionContext(context)
      if (!response.ok) {
        if (response.status === 401 && !authTransition) {
          setAccessToken(null)
          unauthorizedHandler?.()
          throw staleSession()
        }
        throw new ApiError(result?.message || 'Không thể làm mới phiên đăng nhập.', { status: response.status, details: result?.details })
      }
      if (response.status !== 200 || result?.success !== true) throw new ApiError('Không thể xác nhận phiên đăng nhập.')
      if (!sameIdentity(sessionIdentity(result.data), context)) throw staleSession()
      setAccessToken(result.data.token)
    } catch (error) {
      assertSessionContext(context)
      throw error
    }
  })().finally(() => {
    if (refreshFlight === flight) refreshFlight = null
  })
  return flight.promise
}

function waitForRefresh(promise, signal) {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

async function authExchange(path, options, expectedStatus, { issuance = false, expectedRole, adopt, bearer = false } = {}) {
  const context = session
  assertSessionContext(context, options.signal)
  if (authTransition) throw new ApiError('Một thao tác xác thực đang được xử lý.', { details: { code: 'AUTH_TRANSITION_PENDING' } })
  if (bearer && !context.sid) throw staleSession()
  const transition = {}
  authTransition = transition
  try {
    // A cookie-changing request already in flight must finish before this starts.
    if (refreshFlight?.context === context) await waitForRefresh(refreshFlight.promise, options.signal).catch(() => {})
    assertSessionContext(context, options.signal)
    const response = await fetchFromApi(path, options, bearer ? accessToken : null)
    assertSessionContext(context, options.signal)
    const result = await readJson(response)
    assertSessionContext(context, options.signal)
    if (!response.ok) throw new ApiError(result?.message || 'Không thể thực hiện yêu cầu.', {
      status: response.status, details: result?.details
    })
    if (response.status !== expectedStatus || result?.success !== true) throw new ApiError('Không thể xác nhận kết quả xác thực.')
    if (issuance) {
      const identity = sessionIdentity(result.data, expectedRole)
      if (path === '/auth/refresh' && context.sid && !sameIdentity(context, identity)) throw staleSession()
    }
    return adopt ? adopt(result.data) : result.data
  } catch (error) {
    assertSessionContext(context, options.signal)
    throw error
  } finally {
    if (authTransition === transition) authTransition = null
  }
}

const pathname = path => path.split('?')[0]
const publicRead = /^\/(?:job-categories|jobs(?:\/\d+(?:\/screening-questions)?)?|companies(?:\/\d+)?|candidates\/skills)$/
const guestAuth = new Set(['/auth/google/onboarding', '/auth/password-reset/request', '/auth/password-reset/confirm'])
const cookieAuthRoutes = new Map([
  ['/auth/login', { status: 200, issuance: true }],
  ['/auth/register', { status: 201, issuance: true }],
  ['/auth/refresh', { status: 200, issuance: true }],
  ['/auth/logout', { status: 200 }],
  ['/auth/google/start', { status: 200 }],
  ['/auth/google/onboarding/cancel', { status: 200 }],
  ['/auth/google/onboarding/complete', { status: 201, issuance: true }]
])
const privateReads = [
  /^\/(?:companies\/me|admin)\/verification-requests\/\d+\/license$/,
  /^\/(?:notifications|conversations(?:\/unread-count|\/\d+\/messages)?|applications\/(?:me|managed|\d+(?:\/resume\/download)?)|jobs\/me|auth\/me)$/,
  /^\/(?:interviews\/(?:candidate|recruiter)(?:\/\d+)?|companies\/(?:me(?:\/verification-requests)?|\d+\/(?:following|reviews\/me)))$/,
  /^\/(?:candidates\/me(?:\/(?:completeness|educations|experiences|projects|resumes(?:\/library)?|saved-jobs|alerts|invitations(?:\/\d+)?))?|candidates\/resumes\/\d+\/download)$/,
  /^\/(?:recruiters\/(?:stats|funnel\/\d+|talent(?:\/\d+|\/searches)?)|admin\/(?:stats|jobs|users(?:\/\d+)?|audit-logs|companies(?:\/\d+)?|verification-requests|reports(?:\/\d+)?|reviews)|ai\/consents)$/,
  /^\/jobs\/\d+\/screening-questions$/,
  /^\/candidates\/me\/cv-builder\/(?:catalog|drafts(?:\/[a-f0-9-]{36}(?:\/publish-recovery)?)?|exports\/[a-f0-9-]{36}(?:\/pdf)?)$/
]
const cvIdempotentWrite = /^\/candidates\/me\/cv-builder\/(?:drafts(?:\/[a-f0-9-]{36}(?:\/exports|\/publish-recovery\/fence)?)?|exports\/[a-f0-9-]{36}\/publish)$/

function canRetry401(path, options) {
  const method = options.method || 'GET'
  if (method === 'GET') return privateReads.some(pattern => pattern.test(path))
  if (method === 'POST' && ['/candidates/me/resumes', '/companies/me/logo', '/companies/me/verification-requests'].includes(path)) return true
  return ['POST', 'PATCH', 'DELETE'].includes(method) && cvIdempotentWrite.test(path) &&
    Boolean(new Headers(options.headers).get('Idempotency-Key'))
}

async function requestWithRefresh(path, { sessionScope, requireSession = false, ...options } = {}) {
  const route = pathname(path)
  const publicRequest = !requireSession && (options.method || 'GET') === 'GET' && publicRead.test(route)
  const authRequest = guestAuth.has(route)
  const context = publicRequest ? null : session
  const check = () => assertSessionContext(context, options.signal)
  const dispatch = async token => {
    check()
    if (!publicRequest && !authRequest && (!context.sid || authTransition)) throw staleSession()
    try {
      return await fetchFromApi(path, options, token)
    } finally {
      check()
    }
  }
  check()
  if (sessionScope) {
    let digest
    try { digest = await sessionDigest(context) } finally { check() }
    if (digest !== sessionScope) throw staleSession()
  }
  const initialBearer = publicRequest || authRequest ? null : accessToken
  let response = await dispatch(initialBearer)
  if (response.status === 401 && initialBearer && canRetry401(route, options)) {
    check()
    if (authTransition) throw staleSession()
    if (initialBearer === accessToken) await waitForRefresh(refreshAccessToken(context), options.signal)
    response = await dispatch(accessToken)
  }
  return { response, check }
}

export async function apiRequest(path, options = {}, expectedStatus, withResponse = false) {
  const cookieAuth = cookieAuthRoutes.get(path)
  if (cookieAuth) return authExchange(path, options, cookieAuth.status, { issuance: cookieAuth.issuance })
  const { response, check } = await requestWithRefresh(path, options)
  const result = await readJson(response)
  check()
  if (!response.ok) throw new ApiError(result.message || 'Không thể thực hiện yêu cầu.', {
    status: response.status, details: result.details, includeTalentFields: /^\/recruiters\/talent(?:[/?]|$)/.test(path),
    jobCategoryField: path.startsWith('/jobs?') ? ['query', 'category']
      : /^\/jobs(?:\/\d+(?:\/submit)?)?$/.test(path) && ['POST', 'PATCH'].includes(options.method) ? ['body', 'jobCategoryId'] : undefined
  })
  if (expectedStatus && (![expectedStatus].flat().includes(response.status) || result.success !== true)) {
    throw new ApiError('Không thể xác nhận kết quả yêu cầu.')
  }
  return withResponse ? { data: result.data, status: response.status, retryAfter: response.headers.get('Retry-After') } : result.data
}

async function chatRequest(path, identity, signal, body) {
  const context = session
  const check = () => assertSessionContext(context, signal)
  check()
  if (context.userId !== identity.userId || !identity.scope) throw staleSession()
  let digest
  try { digest = await sessionDigest(context, 'chat') } finally { check() }
  if (identity.scope !== digest || authTransition) throw staleSession()
  let response, result
  try {
    response = await fetchFromApi(path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal, cache: 'no-store', redirect: 'error'
    }, accessToken)
    check()
    result = await readJson(response)
  } finally {
    check()
  }
  if (!response.ok) {
    const error = new ApiError('Không thể hoàn tất yêu cầu trợ lý.', { status: response.status, details: result.details })
    const retryAt = result.details?.retryAt
    if (typeof retryAt === 'string' && Number.isFinite(Date.parse(retryAt))) error.retryAt = retryAt
    throw error
  }
  if (result.success !== true || response.status !== (body?.action === 'reserve' ? 201 : 200)) {
    throw new ApiError('Không thể xác nhận kết quả yêu cầu.')
  }
  return result.data
}

export const aiChatApi = {
  capability: (identity, signal, turnId) => chatRequest('/ai/chat/capability' +
    (turnId ? '?' + new URLSearchParams({ turnId }) : ''), identity, signal),
  recovery: (identity, signal, operationId) => chatRequest('/ai/chat/recovery?' + new URLSearchParams({ operationId }), identity, signal),
  submit: (identity, signal, body) => chatRequest('/ai/chat', identity, signal, body)
}

async function readBlob(response, check) {
  try {
    return await response.blob()
  } finally {
    check()
  }
}

export async function apiBlob(path, options = {}) {
  const { response, check } = await requestWithRefresh(path, options)
  if (!response.ok) {
    const result = await readJson(response)
    check()
    throw new ApiError(result.message || 'Không thể mở PDF.', { status: response.status, details: result.details })
  }
  check()
  if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/pdf' ||
    Number(response.headers.get('Content-Length')) > 5 * 1024 * 1024) throw new ApiError('Tệp PDF không hợp lệ.')
  const blob = await readBlob(response, check)
  check()
  if (!blob.size || blob.size > 5 * 1024 * 1024) throw new ApiError('Tệp PDF không hợp lệ.')
  return blob
}

function downloadFileName(response, fallback) {
  const disposition = response.headers.get('Content-Disposition') || ''
  const encodedName = /;\s*filename\*=UTF-8''([^;"\s]+)\s*$/i.exec(disposition)?.[1]
  if (!encodedName) return fallback
  try {
    return decodeURIComponent(encodedName) || fallback
  } catch {
    return fallback
  }
}

async function downloadFile(path, fileName, errorMessage = 'Không thể tải CV.') {
  const { response, check } = await requestWithRefresh(path)
  if (!response.ok) {
    const result = await readJson(response)
    check()
    throw new ApiError(result.message || errorMessage, { status: response.status, details: result.details })
  }
  const blob = await readBlob(response, check)
  check()
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = downloadFileName(response, fileName)
    check()
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

const postAuth = (body, signal) => ({ method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), signal })

export const authApi = {
  login: (payload, adopt) => authExchange('/auth/login', postAuth(payload), 200, { issuance: true, adopt }),
  register: (payload, adopt) => authExchange('/auth/register', postAuth(payload), 201, {
    issuance: true, expectedRole: payload.role ?? 'CANDIDATE', adopt
  }),
  completeGoogle: (payload, signal, adopt) => authExchange('/auth/google/onboarding/complete', postAuth(payload, signal), 201, {
    issuance: true, expectedRole: payload.role, adopt
  }),
  me: () => apiRequest('/auth/me'),
  refresh: (signal, adopt) => authExchange('/auth/refresh', postAuth(undefined, signal), 200, { issuance: true, adopt }),
  logout: (adopt) => authExchange('/auth/logout', postAuth(), 200, { adopt }),
  updateMe: (payload) => apiRequest('/auth/me', { method: 'PATCH', body: JSON.stringify(payload) }),
  changePassword: (currentPassword, newPassword) => authExchange('/auth/me/password', {
    method: 'PATCH', body: JSON.stringify({ currentPassword, newPassword })
  }, 200, { bearer: true }),
  requestPasswordReset: (email) => apiRequest('/auth/password-reset/request', postAuth({ email })),
  confirmPasswordReset: (token, password) => apiRequest('/auth/password-reset/confirm', postAuth({ token, password }))
}

function unconfirmedApplication() {
  return new ApiError('Chưa xác nhận được kết quả gửi hồ sơ. Hãy kiểm tra đơn của bạn trước khi gửi lại.', {
    details: { code: 'APPLICATION_OUTCOME_UNCONFIRMED' }
  })
}

async function submitJobApplication(jobId, coverLetter, resumeId, answers) {
  const context = captureSessionContext()
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30_000) : undefined
  let response, result
  try {
    const request = await requestWithRefresh(`/applications/jobs/${jobId}`, {
      method: 'POST', redirect: 'error', signal,
      body: JSON.stringify({ coverLetter: coverLetter || undefined, resumeId, answers })
    })
    response = request.response
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw unconfirmedApplication()
    result = await response.json()
    request.check()
  } catch {
    assertSessionContext(context)
    throw unconfirmedApplication()
  }

  if (response.status >= 400 && response.status < 500 && response.status !== 408 && result?.success === false) {
    throw new ApiError(result.message || 'Không thể gửi hồ sơ ứng tuyển.', { status: response.status, details: result.details })
  }
  const receipt = result?.data
  if (response.status !== 201 || result?.success !== true || !receipt ||
    Object.keys(receipt).length !== 5 || !Number.isSafeInteger(receipt.id) || receipt.id <= 0 ||
    receipt.jobId !== Number(jobId) || receipt.status !== 'APPLIED' ||
    typeof receipt.appliedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(receipt.appliedAt) ||
    !Number.isFinite(Date.parse(receipt.appliedAt)) || receipt.resumeId !== (resumeId ?? null)) {
    throw unconfirmedApplication()
  }
  return receipt
}

export const jobsApi = {
  categories: () => apiRequest('/job-categories', { headers: {} }),
  list: (filters) => {
    const query = new URLSearchParams({
      limit: '12',
      ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
    })
    return apiRequest(`/jobs?${query.toString()}`, { headers: {} })
  },
  get: (id) => apiRequest(`/jobs/${id}`),
  matchV2: () => Promise.reject(new ApiError('Tính năng này hiện chưa khả dụng.', {
    status: 410, details: { code: 'matching_version_disabled', version: 'v2' }
  })),
  apply: (jobId, coverLetter, resumeId, answers = []) => submitJobApplication(jobId, coverLetter, resumeId, answers),
  screeningQuestions: (id, requireSession = false) => apiRequest(`/jobs/${id}/screening-questions`,
    requireSession ? { requireSession, cache: 'no-store' } : undefined)
}

export const companiesApi = {
  list: (filters = {}) => apiRequest(`/companies?${new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => value)))}`, { headers: {} }),
  get: (id) => apiRequest(`/companies/${id}`),
  following: (id, signal) => apiRequest(`/companies/${id}/following`, { signal }, 200),
  follow: (id) => apiRequest(`/companies/${id}/follow`, { method: 'POST' }, 200),
  unfollow: (id) => apiRequest(`/companies/${id}/follow`, { method: 'DELETE' }, 200),
  ownReview: (id, signal) => apiRequest(`/companies/${id}/reviews/me`, { signal, cache: 'no-store' }),
  review: (id, payload, signal) => apiRequest(`/companies/${id}/reviews`, { method: 'POST', body: JSON.stringify(payload), signal }, 201),
  resubmitReview: (id, payload, signal) => apiRequest(`/companies/${id}/reviews/me`, { method: 'PATCH', body: JSON.stringify(payload), signal }, 200)
}

const reapplyUnconfirmed = () => new ApiError('Chưa xác nhận được lần ứng tuyển lại.', {
  details: { code: 'APPLICATION_REAPPLY_UNCONFIRMED' }
})

export const applicationsApi = {
  list: (signal) => apiRequest('/applications/me', { signal, cache: 'no-store' }),
  withdraw: (id, expectedStatus, expectedStatusVersion) => apiRequest(`/applications/${id}/withdraw`, {
    method: 'PATCH',
    body: JSON.stringify({ expectedStatus, expectedStatusVersion })
  }),
  async reapply({ applicationId, jobId, withdrawalEventId }, context, signal) {
    assertSessionContext(context, signal)
    let response, result
    try {
      const request = await requestWithRefresh(`/applications/${applicationId}/reapply`, {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify({ withdrawalEventId })
      })
      response = request.response
      if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw reapplyUnconfirmed()
      result = await response.json()
      request.check()
    } catch {
      assertSessionContext(context)
      throw reapplyUnconfirmed()
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && result?.success === false) {
      throw new ApiError(result.message, { status: response.status, details: result.details })
    }
    const data = result?.data
    const replayed = result?.meta?.replayed
    if (response.status !== 200 || result?.success !== true || !data || Object.keys(data).length !== 8 ||
        data.id !== applicationId || data.jobId !== jobId || data.withdrawalEventId !== withdrawalEventId ||
        !applicationStatuses.includes(data.status) || data.status === 'WITHDRAWN' ||
        !Number.isSafeInteger(data.reapplyEventId) || data.reapplyEventId <= withdrawalEventId ||
        !Number.isSafeInteger(data.statusVersion) || data.statusVersion < data.reapplyEventId ||
        typeof data.appliedAt !== 'string' || !Number.isFinite(Date.parse(data.appliedAt)) ||
        typeof data.reappliedAt !== 'string' || !Number.isFinite(Date.parse(data.reappliedAt)) ||
        typeof replayed !== 'boolean' || (!replayed && (data.status !== 'APPLIED' || data.statusVersion !== data.reapplyEventId))) {
      throw reapplyUnconfirmed()
    }
    return data
  }
}

const interviewQuery = (params = {}) => new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))

export const candidateInterviewsApi = {
  list: (params = {}, signal) => apiRequest(`/interviews/candidate?${interviewQuery(params)}`, { signal }),
  get: (id, signal) => apiRequest(`/interviews/candidate/${id}`, { signal }),
  confirm: (id, expectedVersion, note) => apiRequest(`/interviews/candidate/${id}/confirm`, { method: 'POST', body: JSON.stringify({ expectedVersion, note: note || undefined }) }),
  decline: (id, expectedVersion, note) => apiRequest(`/interviews/candidate/${id}/decline`, { method: 'POST', body: JSON.stringify({ expectedVersion, note: note || undefined }) }),
  requestReschedule: (id, payload) => apiRequest(`/interviews/candidate/${id}/reschedule`, { method: 'POST', body: JSON.stringify(payload) })
}

const interviewPositiveId = value => Number.isSafeInteger(value) && value > 0
const validRecruiterInterview = (data, applicationId) => interviewPositiveId(data?.id) &&
  data.applicationId === applicationId && data.application?.id === applicationId &&
  interviewPositiveId(data.round) && interviewPositiveId(data.version) &&
  ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED', 'DECLINED', 'CANCELLED', 'COMPLETED'].includes(data.status) &&
  ['ONLINE', 'ONSITE'].includes(data.mode) &&
  typeof data.timezone === 'string' && typeof data.scheduledStart === 'string' && Number.isFinite(Date.parse(data.scheduledStart)) &&
  typeof data.scheduledEnd === 'string' && Number.isFinite(Date.parse(data.scheduledEnd)) &&
  typeof data.application.job?.title === 'string' && typeof data.application.candidate?.user?.fullName === 'string'

function unconfirmedInterview() {
  return new ApiError('Chưa xác nhận được lần đặt lịch. Bạn có thể thử lại lần gửi này.', {
    details: { code: 'INTERVIEW_CREATE_UNCONFIRMED' }
  })
}

async function createRecruiterInterview(payload, context) {
  if (!context?.sid) throw staleSession()
  assertSessionContext(context)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  let response, result
  try {
    const request = await requestWithRefresh('/interviews/recruiter', {
      method: 'POST', body: JSON.stringify(payload), signal: controller.signal, redirect: 'error'
    })
    response = request.response
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw unconfirmedInterview()
    result = await response.json()
    request.check()
  } catch {
    assertSessionContext(context)
    throw unconfirmedInterview()
  } finally {
    clearTimeout(timer)
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 408 &&
    result?.success === false && typeof result.message === 'string') {
    throw new ApiError(result.message, { status: response.status, details: result.details })
  }
  if (response.status !== 201 || result?.success !== true || !validRecruiterInterview(result.data, payload.applicationId) ||
    result.data.requestKey !== payload.requestKey || result.data.recruiterUserId !== context.userId) {
    throw unconfirmedInterview()
  }
  return result.data
}

export const recruiterInterviewsApi = {
  list: (params = {}) => apiRequest(`/interviews/recruiter?${interviewQuery(params)}`),
  get: (id) => apiRequest(`/interviews/recruiter/${id}`),
  create: createRecruiterInterview,
  reconcile: async (id, applicationId, context) => {
    if (!context?.sid) throw staleSession()
    assertSessionContext(context)
    const data = await apiRequest(`/interviews/recruiter/${id}`, { cache: 'no-store', redirect: 'error' }, 200)
    assertSessionContext(context)
    if (!validRecruiterInterview(data, applicationId) || data.id !== id || data.recruiterUserId !== context.userId) {
      throw new ApiError('Không xác nhận được lịch phỏng vấn hiện tại.')
    }
    return data
  },
  update: (id, payload) => apiRequest(`/interviews/recruiter/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  cancel: (id, expectedVersion, note) => apiRequest(`/interviews/recruiter/${id}/cancel`, { method: 'POST', body: JSON.stringify({ expectedVersion, note: note || undefined }) }),
  complete: (id, expectedVersion, note) => apiRequest(`/interviews/recruiter/${id}/complete`, { method: 'POST', body: JSON.stringify({ expectedVersion, note: note || undefined }) })
}

export const notificationsApi = {
  list: (params = {}) => {
    const query = new URLSearchParams(Object.fromEntries(Object.entries({ limit: 20, ...params }).filter(([, value]) => value !== undefined)))
    return apiRequest(`/notifications?${query}`)
  },
  markRead: (id) => apiRequest(`/notifications/${id}/read`, { method: 'PATCH' }),
  markAllRead: () => apiRequest('/notifications/read-all', { method: 'PATCH' }, 200)
}

function unconfirmedMessage() {
  return new ApiError('Chưa xác nhận được tin nhắn. Bạn có thể thử gửi lại.', {
    details: { code: 'MESSAGE_SEND_UNCONFIRMED' }
  })
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function validMessageReceipt(data, conversationId, context, role) {
  const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
  return exactKeys(data, ['id', 'conversationId', 'senderUserId', 'content', 'readAt', 'createdAt', 'sender']) &&
    Number.isSafeInteger(data.id) && data.id > 0 && data.conversationId === Number(conversationId) &&
    data.senderUserId === context.userId && typeof data.content === 'string' && data.content.trim() && data.content.length <= 2000 &&
    isDate(data.createdAt) && (data.readAt === null || isDate(data.readAt)) &&
    exactKeys(data.sender, ['id', 'fullName', 'role']) && data.sender.id === context.userId &&
    typeof data.sender.fullName === 'string' && data.sender.role === role
}

async function sendMessage({ conversationId, content, clientMessageId, context, role }) {
  assertSessionContext(context)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  let response, result
  try {
    const request = await requestWithRefresh(`/conversations/${conversationId}/messages`, {
      method: 'POST', redirect: 'error', signal: controller.signal, body: JSON.stringify({ content, clientMessageId })
    })
    response = request.response
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw unconfirmedMessage()
    result = await response.json()
    request.check()
  } catch {
    assertSessionContext(context)
    throw unconfirmedMessage()
  } finally {
    clearTimeout(timer)
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 408 &&
    result?.success === false && typeof result.message === 'string') {
    throw new ApiError(result.message, { status: response.status, details: result.details })
  }
  const validEnvelope = response.status === 201 ? exactKeys(result, ['success', 'data'])
    : response.status === 200 && exactKeys(result, ['success', 'data', 'meta']) &&
      exactKeys(result.meta, ['idempotent']) && result.meta.idempotent === true
  if (!validEnvelope || result.success !== true || !validMessageReceipt(result.data, conversationId, context, role)) {
    throw unconfirmedMessage()
  }
  return result.data
}

export const messagesApi = {
  unreadCount: () => apiRequest('/conversations/unread-count'),
  list: () => apiRequest('/conversations'),
  createForApplication: (applicationId) => apiRequest(`/conversations/applications/${applicationId}`, { method: 'POST' }),
  messages: (conversationId) => apiRequest(`/conversations/${conversationId}/messages`),
  send: sendMessage,
  markRead: (conversationId) => apiRequest(`/conversations/${conversationId}/read`, { method: 'PATCH' })
}

const alertFrequencies = new Set(['INSTANT', 'DAILY', 'WEEKLY'])
const alertEmploymentTypes = new Set(['FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'CONTRACT', 'REMOTE', 'HYBRID'])
const isPositiveId = value => Number.isSafeInteger(value) && value > 0
const isAlertDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))

function validAlertReceipt(row, ownerId) {
  return row && Object.keys(row).length === 13 && isPositiveId(row.id) && isPositiveId(row.candidateId) &&
    (ownerId === undefined || row.candidateId === ownerId) &&
    typeof row.name === 'string' && row.name.length > 0 && row.name.length <= 150 &&
    (row.keyword === null || typeof row.keyword === 'string') &&
    (row.location === null || typeof row.location === 'string') &&
    (row.employmentType === null || alertEmploymentTypes.has(row.employmentType)) &&
    (row.minSalary === null || (typeof row.minSalary === 'string' && /^\d+(?:\.\d+)?$/.test(row.minSalary))) &&
    Array.isArray(row.skillIds) && row.skillIds.every(isPositiveId) &&
    alertFrequencies.has(row.frequency) && typeof row.isActive === 'boolean' &&
    (row.lastSentAt === null || isAlertDate(row.lastSentAt)) && isAlertDate(row.createdAt) && isAlertDate(row.updatedAt)
}

function unconfirmedAlert() {
  return new ApiError('Chưa xác nhận được kết quả tạo thông báo. Hãy kiểm tra danh sách trước khi tạo lại.', {
    details: { code: 'ALERT_CREATE_UNCONFIRMED' }
  })
}

async function submitAlert(payload, ownerId) {
  const context = captureSessionContext()
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30_000) : undefined
  let result, response
  try {
    const request = await requestWithRefresh('/candidates/me/alerts', {
      method: 'POST', redirect: 'error', signal, body: JSON.stringify(payload)
    })
    response = request.response
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw unconfirmedAlert()
    result = await response.json()
    request.check()
  } catch (error) {
    assertSessionContext(context)
    if (error.code === 'STALE_SESSION') throw error
    throw unconfirmedAlert()
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 408 &&
    result?.success === false && typeof result.message === 'string') {
    throw new ApiError(result.message, { status: response.status, details: result.details })
  }
  if (response.status !== 201 || result?.success !== true || Object.keys(result).length !== 2 ||
    !validAlertReceipt(result.data, ownerId)) {
    throw unconfirmedAlert()
  }
  return result.data
}

export const candidateApi = {
  profile: () => apiRequest('/candidates/me'),
  completeness: () => apiRequest('/candidates/me/completeness'),
  analyzeResumeForJob: (jobId) => apiRequest(`/candidates/me/job-analysis/${jobId}`, { method: 'POST' }),
  updateProfile: (payload) => apiRequest('/candidates/me', { method: 'PATCH', body: JSON.stringify(payload) }),
  skills: () => apiRequest('/candidates/skills'),
  updateSkills: (skillIds, skillNames) => apiRequest('/candidates/me/skills', { method: 'PUT', body: JSON.stringify({ skillIds, skillNames }) }),
  list: (resource) => apiRequest(`/candidates/me/${resource}`),
  activeResumes: (signal) => apiRequest('/candidates/me/resumes', { signal, cache: 'no-store' }, 200),
  resumeLibrary: ({ state, cursor, limit }, signal) => apiRequest(`/candidates/me/resumes/library?${interviewQuery({ state, cursor, limit })}`,
    { signal, cache: 'no-store' }, 200),
  archiveResume: (id, expectedLifecycleVersion) => apiRequest(`/candidates/me/resumes/${id}/archive`, {
    method: 'PATCH', body: JSON.stringify({ expectedLifecycleVersion })
  }, 200),
  restoreResume: (id, expectedLifecycleVersion) => apiRequest(`/candidates/me/resumes/${id}/restore`, {
    method: 'PATCH', body: JSON.stringify({ expectedLifecycleVersion })
  }, 200),
  create: (resource, payload) => apiRequest(`/candidates/me/${resource}`, { method: 'POST', body: JSON.stringify(payload) }),
  update: (resource, id, payload) => apiRequest(`/candidates/me/${resource}/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  remove: (resource, id) => apiRequest(`/candidates/me/${resource}/${id}`, { method: 'DELETE' }),
  uploadResume: (file, isDefault) => {
    const body = new FormData()
    body.append('file', file)
    body.append('isDefault', String(isDefault))
    return apiRequest('/candidates/me/resumes', { method: 'POST', body })
  },
  renameResume: (id, fileName) => apiRequest(`/candidates/me/resumes/${id}`, { method: 'PATCH', body: JSON.stringify({ fileName }) }),
  setDefaultResume: (id) => apiRequest(`/candidates/me/resumes/${id}/default`, { method: 'PATCH' }),
  importResume: (id) => apiRequest(`/candidates/me/resumes/${id}/import`, { method: 'POST' }),
  confirmResumeImport: (id, payload) => apiRequest(`/candidates/me/resumes/${id}/import/confirm`, { method: 'POST', body: JSON.stringify(payload) }),
  savedJobs: () => apiRequest('/candidates/me/saved-jobs'),
  saveJob: (id) => apiRequest(`/candidates/me/saved-jobs/${id}`, { method: 'POST' }),
  unsaveJob: (id) => apiRequest(`/candidates/me/saved-jobs/${id}`, { method: 'DELETE' }),
  alerts: () => apiRequest('/candidates/me/alerts', { cache: 'no-store' }, 200),
  invitations: (params = {}, { signal } = {}) => apiRequest(`/candidates/me/invitations?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`, { signal }),
  invitation: (id, { signal } = {}) => apiRequest(`/candidates/me/invitations/${id}`, { signal }),
  respondToInvitation: (id, status) => apiRequest(`/candidates/me/invitations/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }, 200),
  createAlert: (payload, ownerId) => submitAlert(payload, ownerId),
  updateAlert: (id, payload) => apiRequest(`/candidates/me/alerts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteAlert: (id) => apiRequest(`/candidates/me/alerts/${id}`, { method: 'DELETE' }),
  downloadResume: (id, fileName) => downloadFile(`/candidates/resumes/${id}/download`, fileName)
}

export const adminApi = {
  dashboard: async (params = {}) => {
    const query = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value)))
    const [stats, jobs, users] = await Promise.all([
      apiRequest(`/admin/stats?${query}`),
      apiRequest('/admin/jobs?status=PENDING&limit=8'),
      apiRequest('/admin/users?limit=8')
    ])
    return { stats, jobs, users }
  },
  user: (id) => apiRequest(`/admin/users/${id}`),
  users: (params = {}) => apiRequest(`/admin/users?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  auditLogs: (params = {}) => apiRequest(`/admin/audit-logs?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value)))}`),
  jobs: (params = {}) => apiRequest(`/admin/jobs?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  moderateJob: (id, status, note, expectedUpdatedAt) => apiRequest(`/admin/jobs/${id}/moderation`, { method: 'PATCH', body: JSON.stringify({ status, note: note || undefined, expectedUpdatedAt }) }),
  companies: (params = {}) => apiRequest(`/admin/companies?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  company: (id) => apiRequest(`/admin/companies/${id}`),
  updateCompanyStatus: (id, status, reason, expectedUpdatedAt) => apiRequest(`/admin/companies/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, reason: reason || undefined, expectedUpdatedAt }) }),
  verificationRequests: (params = {}) => apiRequest(`/admin/verification-requests?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  downloadVerificationLicense: (id, fileName) =>
    downloadFile(`/admin/verification-requests/${id}/license`, fileName, 'Không thể tải giấy phép kinh doanh.'),
  decideVerification: (id, decision, reason, note) => apiRequest(`/admin/verification-requests/${id}`, { method: 'PATCH', body: JSON.stringify({ decision, reason: reason || undefined, note: note || undefined }) }),
  reports: (params = {}) => apiRequest(`/admin/reports?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  report: (id) => apiRequest(`/admin/reports/${id}`),
  updateReportStatus: (id, status, note, expectedUpdatedAt) => apiRequest(`/admin/reports/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, note: note || undefined, expectedUpdatedAt }) }),
  reviews: (status = 'PENDING') => apiRequest(`/admin/reviews?status=${status}`, { cache: 'no-store' }),
  moderateReview: (id, status, note, expectedVersion) => apiRequest(`/admin/reviews/${id}/moderation`, {
    method: 'PATCH', body: JSON.stringify({ status, note, expectedVersion })
  }, 200),
  updateUserStatus: (id, status) => apiRequest(`/admin/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) })
}

export const reportsApi = {
  create: (payload) => apiRequest('/reports', { method: 'POST', body: JSON.stringify(payload) })
}

export const recruiterApi = {
  stats: () => apiRequest('/recruiters/stats'),
  company: () => apiRequest('/companies/me'),
  verificationRequests: () => apiRequest('/companies/me/verification-requests'),
  requestVerification: (file, requestKey, expectedVerificationVersion, proposal) => {
    const body = new FormData()
    body.append('requestKey', requestKey)
    body.append('expectedVerificationVersion', String(expectedVerificationVersion))
    for (const field of ['kind', 'name', 'address', 'taxCode']) {
      if (proposal?.[field] !== undefined) body.append(field, proposal[field])
    }
    if (file) body.append('license', file)
    return apiRequest('/companies/me/verification-requests', { method: 'POST', body })
  },
  downloadVerificationLicense: (id, fileName) =>
    downloadFile(`/companies/me/verification-requests/${id}/license`, fileName, 'Không thể tải giấy phép kinh doanh.'),
  updateCompany: (payload) => apiRequest('/companies/me', { method: 'PATCH', body: JSON.stringify(payload) }),
  uploadLogo: (file) => {
    const body = new FormData()
    body.append('file', file)
    return apiRequest('/companies/me/logo', { method: 'POST', body })
  },
  jobs: () => apiRequest('/jobs/me'),
  createJob: (payload) => apiRequest('/jobs', { method: 'POST', body: JSON.stringify(payload) }),
  updateJob: (id, payload) => apiRequest(`/jobs/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  submitJob: (id, expectedUpdatedAt) => apiRequest(`/jobs/${id}/submit`, { method: 'POST', body: JSON.stringify({ expectedUpdatedAt }) }),
  suggestDescription: (payload) => apiRequest('/jobs/ai-description', { method: 'POST', body: JSON.stringify(payload) }),
  closeJob: (id, expectedUpdatedAt) => apiRequest(`/jobs/${id}`, { method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt }) }),
  recommendations: (jobId, params = {}) => apiRequest(`/recommendations/jobs/${jobId}/candidates?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`),
  skills: () => apiRequest('/candidates/skills'),
  applications: (params = {}) => {
    const query = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value)))
    return apiRequest(`/applications/managed?${query}`)
  },
  addApplicationNote: (id, content) => apiRequest(`/applications/${id}/notes`, { method: 'POST', body: JSON.stringify({ content }) }),
  deleteApplicationNote: (id, noteId) => apiRequest(`/applications/${id}/notes/${noteId}`, { method: 'DELETE' }),
  bulkRejectApplications: (applications, message) => apiRequest('/applications/managed/bulk-reject', {
    method: 'POST',
    body: JSON.stringify({
      applicationIds: applications.map((application) => application.id),
      expectedStatuses: Object.fromEntries(applications.map((application) => [application.id, application.status])),
      expectedStatusVersions: Object.fromEntries(applications.filter(item => Number.isInteger(item.statusVersion))
        .map(item => [item.id, item.statusVersion])),
      message
    })
  }),
  talent: (params = {}, { signal } = {}) => apiRequest(`/recruiters/talent?${new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')))}`, { signal }),
  talentDetail: (id, jobId, { signal } = {}) => apiRequest(`/recruiters/talent/${id}${jobId ? '?' + new URLSearchParams({ jobId }) : ''}`, { signal }),
  savedTalentSearches: ({ signal } = {}) => apiRequest('/recruiters/talent/searches', { signal }),
  saveTalentSearch: (name, filters) => apiRequest('/recruiters/talent/searches', { method: 'POST', body: JSON.stringify({ name, filters }) }, 201),
  deleteTalentSearch: (id) => apiRequest(`/recruiters/talent/searches/${id}`, { method: 'DELETE' }, 200),
  inviteCandidate: (candidateId, jobId, message) => apiRequest('/recruiters/talent/invite', {
    method: 'POST', body: JSON.stringify({ candidateId, jobId, message })
  }, [200, 201]),
  funnel: (jobId, { signal } = {}) => apiRequest(`/recruiters/funnel/${jobId}`, { signal }),
  application: (id, { signal } = {}) => apiRequest(`/applications/${id}`, { signal }),
  createConversation: (applicationId) => apiRequest(`/conversations/applications/${applicationId}`, { method: 'POST' }),
  updateApplicationStatus: (id, status, note, expectedStatus, expectedStatusVersion) => apiRequest(`/applications/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, note: note || undefined, expectedStatus, expectedStatusVersion })
  }),
  downloadApplicationResume: (applicationId, fileName = 'CV-ung-vien') =>
    downloadFile(`/applications/${applicationId}/resume/download`, fileName)
}

export const recommendationApi = {
  jobs: (limit = 20, { includeMatchContext = true, signal } = {}) => apiRequest(
    `/recommendations/jobs?limit=${limit}${includeMatchContext ? '&includeMatchContext=true' : ''}`,
    { signal, ...(includeMatchContext && { cache: 'no-store' }) }
  ),
}

export const aiConsentApi = {
  list: () => apiRequest('/ai/consents'),
  confirmAdult: noticeVersion => apiRequest('/ai/chat/adult-confirmation', {
    method: 'POST', body: JSON.stringify({ adult: true, acknowledgedFreeTier: true, noticeVersion })
  }),
  grant: (scope) => apiRequest(`/ai/consents/${scope}`, { method: 'PUT' }),
  withdraw: (scope) => apiRequest(`/ai/consents/${scope}`, { method: 'DELETE' })
}
