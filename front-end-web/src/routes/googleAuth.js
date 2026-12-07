import { getPostAuthDestination } from './authRedirect.js'

export const googleEnabled = import.meta.env?.VITE_GOOGLE_LOGIN_ENABLED === 'true'
const returnMarker = 'job-connect-google-return'
const callbackErrors = new Set(['cancelled', 'expired', 'sign_in_required', 'unavailable'])
const googleRoles = new Set(['CANDIDATE', 'RECRUITER'])

export function googleCallbackError(search) {
  const values = new URLSearchParams(search).getAll('googleError')
  return values.length === 1 && callbackErrors.has(values[0]) ? values[0] : null
}

export function googleReturnTo(search) {
  const values = new URLSearchParams(search).getAll('returnTo')
  if (values.length !== 1 || values[0].length > 2048) return undefined
  const value = values[0]
  return ['CANDIDATE', 'RECRUITER'].some(role => getPostAuthDestination(role, value) === value)
    ? value : undefined
}

export function googleAuthorizationUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth' &&
      !url.username && !url.password && !url.hash ? url.href : null
  } catch {
    return null
  }
}

export function markGoogleReturn() {
  try { window.sessionStorage.setItem(returnMarker, String(Date.now() + 10 * 60 * 1000)) } catch { /* storage is optional */ }
}

export function hasGoogleReturn() {
  try { return Number(window.sessionStorage.getItem(returnMarker)) > Date.now() } catch { return false }
}

export function clearGoogleReturn() {
  try { window.sessionStorage.removeItem(returnMarker) } catch { /* storage is optional */ }
}

export function onboardingPayload(role, { fullName = '', companyName = '', phone = '' }) {
  const errors = {}
  const name = fullName.trim()
  const company = companyName.trim()
  const tel = phone.trim()
  if (!googleRoles.has(role)) errors.role = 'Vui lòng chọn vai trò.'
  if (name.length < 2 || name.length > 150) errors.fullName = 'Vui lòng nhập họ và tên từ 2 đến 150 ký tự.'
  if (tel.length > 30) errors.phone = 'Vui lòng nhập số điện thoại tối đa 30 ký tự.'
  if (role === 'RECRUITER' && (company.length < 2 || company.length > 180)) {
    errors.companyName = 'Vui lòng nhập tên công ty từ 2 đến 180 ký tự.'
  }
  const data = { role, fullName: name }
  if (tel) data.phone = tel
  if (role === 'RECRUITER') data.companyName = company
  return { errors, data }
}

export function completedGoogleSession(result, role) {
  return googleRoles.has(role) && result?.user?.role === role && Number.isSafeInteger(result.user.id) &&
    result.user.status === 'ACTIVE' && typeof result.token === 'string' && Boolean(result.token)
}

export function onboardingError(error, operation) {
  switch (error?.status) {
    case 400: return { inline: 'Thông tin đăng ký chưa hợp lệ. Vui lòng kiểm tra và thử lại.' }
    case 409: return { state: 'sign_in_required' }
    case 410: return { state: 'onboarding_expired' }
    case 429: return { inline: 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.' }
    case 403:
    case 415: return { inline: 'Không thể gửi yêu cầu. Vui lòng quay về trang đăng nhập và thử lại.' }
    default:
      if (operation === 'cancel') return { inline: 'Chưa thể xác nhận đã hủy. Bạn có thể thử lại hoặc quay về trang đăng nhập.' }
      return { state: operation === 'complete' ? 'completion_unknown' : 'unavailable' }
  }
}
