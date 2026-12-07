import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button, Input } from '../components/ui'
import { useAuth } from '../context/auth'
import { requestGoogle, withDeadline } from '../hooks/useGoogleEntry'
import { getPostAuthDestination } from '../routes/authRedirect'
import {
  clearGoogleReturn, googleEnabled, onboardingError, onboardingPayload
} from '../routes/googleAuth'
import googleMark from '../assets/google-auth/google-g.png'

const roleOptions = [
  ['CANDIDATE', 'Người tìm việc', 'Khám phá việc làm và quản lý hồ sơ ứng tuyển.', 'M3 19v-2a4 4 0 014-4h5a4 4 0 014 4v2M13 7a3.5 3.5 0 11-7 0 3.5 3.5 0 017 0zm4 4h5m-2.5-2.5v5'],
  ['RECRUITER', 'Nhà tuyển dụng', 'Đăng tin và quản lý hồ sơ ứng tuyển cho doanh nghiệp.', 'M9 7V5h6v2M4 7h16a1 1 0 011 1v11H3V8a1 1 0 011-1zm-1 5h18m-11 0v2h4v-2']
]

const messages = {
  cancelled: ['Bạn đã hủy đăng nhập bằng Google', 'Bạn có thể thử lại hoặc dùng phương thức Email.', 'Thử lại với Google'],
  expired: ['Yêu cầu xác thực đã hết hạn', 'Hãy bắt đầu lại từ trang đăng nhập để tiếp tục bằng Google.', 'Bắt đầu lại'],
  sign_in_required: ['Chọn lại phương thức đăng nhập', 'Không thể tiếp tục bằng Google. Vui lòng đăng nhập bằng phương thức bạn đã sử dụng trước đây.'],
  unavailable: ['Google chưa phản hồi', 'Không thể hoàn tất xác thực lúc này. Bạn có thể thử lại hoặc đăng nhập bằng Email.', 'Thử lại với Google'],
  onboarding_expired: ['Phiên thiết lập đã hết hạn', 'Hãy xác thực lại bằng Google để tiếp tục tạo tài khoản.', 'Xác thực lại bằng Google'],
  completion_unknown: ['Chưa xác nhận được kết quả đăng ký', 'Vui lòng quay về trang đăng nhập và xác thực lại bằng Google để tiếp tục.'],
  restore_failed: ['Không thể xác nhận phiên đăng nhập', 'Quay lại trang đăng nhập và bắt đầu lại nếu bạn vẫn muốn dùng Google.'],
  start_rejected: ['Không thể bắt đầu đăng nhập bằng Google', 'Vui lòng quay về trang đăng nhập và thử lại.'],
  rate_limited: ['Bạn đã gửi quá nhiều yêu cầu', 'Vui lòng chờ rồi thử lại hoặc dùng phương thức Email.']
}

const validationLabels = {
  fullName: { id: 'google-full-name', name: 'fullName', label: <>Họ và tên <span className="required-mark" aria-hidden="true">*</span></>, autoComplete: 'name', placeholder: 'Họ và tên của bạn', maxLength: 150 },
  companyName: { id: 'google-company-name', name: 'companyName', label: <>Tên công ty <span className="required-mark" aria-hidden="true">*</span></>, autoComplete: 'organization', placeholder: 'Tên công ty của bạn', maxLength: 180 }
}

function GoogleMark() {
  return <img className="google-auth-mark" src={googleMark} alt="" width="18" height="18" />
}

function useHeadingFocus(key) {
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus() }, [key])
  return heading
}

export function GoogleLoading({ onBack }) {
  const title = 'Đang xác thực tài khoản'
  const heading = useHeadingFocus(title)
  return <div className="google-status">
    <div role="status" aria-live="polite">
      <div className="google-state-icon"><span className="google-spinner" aria-hidden="true" /></div>
      <div className="auth-heading"><h1 ref={heading} tabIndex={-1}>{title}</h1>
        <p>Vui lòng đợi trong khi Job Connect kiểm tra thông tin đăng nhập.</p>
      </div>
    </div>
    {onBack && <Button variant="ghost" onClick={onBack}>Quay lại đăng nhập</Button>}
  </div>
}

function WarningIcon() {
  return <div className="google-state-icon google-state-warning" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10.3 4.2a2 2 0 0 1 3.4 0l8 13.5A2 2 0 0 1 20 21H4a2 2 0 0 1-1.7-3.3zM12 9v4m0 4h.01" />
    </svg>
  </div>
}

function GoogleRecovery({ state, onRetry, onEmail, loginTo = '/login' }) {
  const [title, description, action] = messages[state]
  const heading = useHeadingFocus(state)
  const retry = googleEnabled && action
  const backToLogin = state === 'sign_in_required' || state === 'completion_unknown'
  return <div className="google-status">
    <WarningIcon />
    <div className="auth-heading">
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <p>{description}</p>
    </div>
    {retry && (onRetry
      ? <Button className="auth-submit" onClick={onRetry}>{action}</Button>
      : <Link className="ui-button ui-button-primary auth-submit" to={loginTo} state={{ googleFocus: 'google' }} replace>{action}</Link>)}
    {onEmail
      ? <Button variant={retry ? 'ghost' : 'primary'} className={retry ? 'google-email-link' : 'auth-submit'} onClick={onEmail}>Đăng nhập bằng Email</Button>
      : <Link className={retry ? 'auth-secondary-link google-email-link' : 'ui-button ui-button-primary auth-submit'}
        to={loginTo} state={{ googleFocus: state === 'completion_unknown' ? 'google' : 'email' }} replace>
        {backToLogin ? 'Về trang đăng nhập' : 'Đăng nhập bằng Email'}
      </Link>}
  </div>
}

export function GoogleEntry({ starting, onStart }) {
  return <div className="google-entry">
    <button id="google-entry-button" className="auth-method-button google-auth-button" type="button" disabled={!googleEnabled || starting}
      aria-busy={starting} aria-describedby={!googleEnabled ? 'google-availability' : undefined} onClick={onStart}>
      <GoogleMark /><span>Đăng nhập bằng Google</span>
      {starting && <span className="google-spinner" aria-hidden="true" />}
    </button>
    {!googleEnabled && <p className="google-availability" id="google-availability">Đăng nhập bằng Google hiện chưa khả dụng. Bạn có thể tiếp tục bằng Email.</p>}
    {starting && <p className="google-availability" role="status">Đang chuyển đến Google…</p>}
  </div>
}

export function GoogleEntryStatus({ state, start, goEmail }) {
  return <GoogleRecovery state={state} onRetry={start} onEmail={goEmail} />
}

function RoleCard({ id, title, description, icon, selected, onChange }) {
  return <label className={selected ? 'google-role-card google-role-card-selected' : 'google-role-card'}>
    <span className="google-role-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
    </span>
    <span><strong id={id + '-title'}>{title}</strong><small id={id + '-description'}>{description}</small></span>
    <input type="radio" name="role" value={id} checked={selected} onChange={onChange}
      aria-labelledby={id + '-title'} aria-describedby={id + '-description'} />
  </label>
}

export function GoogleOnboarding() {
  const { completeGoogle } = useAuth()
  const navigate = useNavigate()
  const [pending, setPending] = useState(null)
  const [state, setState] = useState(googleEnabled ? 'loading' : 'unavailable')
  const [role, setRole] = useState('')
  const [draft, setDraft] = useState({ fullName: '', companyName: '' })
  const [busy, setBusy] = useState('')
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState('')
  const mutation = useRef(null)
  const heading = useHeadingFocus(state)
  const noticeRef = useRef(null)

  useEffect(() => {
    clearGoogleReturn()
    if (!googleEnabled) return
    const controller = new AbortController()
    let active = true
    withDeadline(controller, signal => requestGoogle('/onboarding', signal)).then(data => {
      if (!active) return
      const expiresAt = Date.parse(data?.expiresAt)
      if (!Number.isFinite(expiresAt)) throw new Error('Missing onboarding expiry')
      if (expiresAt <= Date.now()) { setState('onboarding_expired'); return }
      const name = typeof data.suggestedFullName === 'string' ? data.suggestedFullName.trim() : ''
      setPending({ expiresAt })
      setDraft({ fullName: name.length >= 2 && name.length <= 150 ? name : '', companyName: '' })
      setState('role')
    }).catch(error => { if (active) setState(onboardingError(error, 'pending').state || 'unavailable') })
    return () => {
      active = false
      controller.abort()
      mutation.current?.abort()
      mutation.current = null
    }
  }, [])

  useEffect(() => {
    if (!pending || busy || !['role', 'form'].includes(state)) return
    const timer = window.setTimeout(() => setState('onboarding_expired'), Math.max(0, pending.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [pending, busy, state])

  function showNotice(text) {
    setNotice(text)
    window.requestAnimationFrame(() => noticeRef.current?.focus())
  }

  async function mutate(operation, data) {
    if (mutation.current) return
    if (operation === 'complete' && pending.expiresAt <= Date.now()) {
      setState('onboarding_expired')
      return
    }
    const controller = new AbortController()
    mutation.current = controller
    setBusy(operation)
    setNotice('')
    try {
      const result = await withDeadline(controller, signal => operation === 'complete'
        ? completeGoogle(data, signal) : requestGoogle('/onboarding/cancel', signal, data))
      if (mutation.current !== controller) return
      if (operation === 'cancel') {
        navigate('/login', { replace: true })
      } else {
        navigate(getPostAuthDestination(result.user.role, result.returnTo), { replace: true })
      }
    } catch (error) {
      if (mutation.current !== controller || error.code === 'STALE_SESSION') return
      const outcome = onboardingError(error, operation)
      if (outcome.state) setState(outcome.state)
      else {
        if (state === 'role' && operation === 'complete' && error.status === 400) setState('form')
        showNotice(outcome.inline)
      }
    } finally {
      if (mutation.current === controller) {
        mutation.current = null
        setBusy('')
      }
    }
  }

  function submit(event) {
    event.preventDefault()
    if (mutation.current || !role) return
    if (state === 'role' && (role === 'RECRUITER' || !draft.fullName)) {
      setNotice('')
      setState('form')
      return
    }
    const { errors: nextErrors, data } = onboardingPayload(role, draft)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) {
      window.requestAnimationFrame(() => document.getElementById(validationLabels[Object.keys(nextErrors)[0]]?.id)?.focus())
      return
    }
    mutate('complete', data)
  }

  function updateDraft(event) {
    const { name, value } = event.target
    setDraft(current => ({ ...current, [name]: value }))
    setErrors(current => ({ ...current, [name]: '' }))
    setNotice('')
  }

  if (state === 'loading') return <GoogleLoading onBack={() => navigate('/login', { replace: true })} />
  if (messages[state]) return <GoogleRecovery state={state} />
  const choosing = state === 'role'
  const recruiter = role === 'RECRUITER'
  const title = choosing ? 'Bạn là ai?' : recruiter ? 'Hoàn thiện thông tin doanh nghiệp' : 'Bổ sung họ và tên'
  const description = choosing ? 'Chọn vai trò phù hợp để thiết lập tài khoản Job Connect.'
    : recruiter ? 'Nhập tên công ty để hoàn tất đăng ký nhà tuyển dụng.' : 'Job Connect cần họ và tên để tạo hồ sơ người tìm việc.'
  return <>
    <div className="auth-heading google-onboarding-heading">
      <p className="eyebrow">{choosing ? 'THIẾT LẬP TÀI KHOẢN' : recruiter ? 'NHÀ TUYỂN DỤNG' : 'NGƯỜI TÌM VIỆC'}</p>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <p>{description}</p>
    </div>
    <form className="auth-form google-onboarding-form" onSubmit={submit} aria-busy={Boolean(busy)} noValidate>
      {choosing
        ? <fieldset className="google-role-list" disabled={Boolean(busy)}>
          <legend className="google-sr-only">Vai trò của bạn</legend>
          {roleOptions.map(([id, label, note, icon]) =>
            <RoleCard key={id} id={id} title={label} description={note} icon={icon} selected={role === id}
              onChange={() => { setRole(id); setErrors({}); setNotice('') }} />)}
        </fieldset>
        : <>
          <Input {...validationLabels.fullName} minLength={2} required error={errors.fullName} readOnly={Boolean(busy)}
            value={draft.fullName} onChange={updateDraft} />
          {recruiter && <Input {...validationLabels.companyName} minLength={2} required error={errors.companyName}
            hint="Bạn có thể bổ sung hồ sơ và gửi xác minh doanh nghiệp sau."
            readOnly={Boolean(busy)} value={draft.companyName} onChange={updateDraft} />}
        </>}
      {notice && <p ref={noticeRef} tabIndex={-1} className="form-message error" role="alert">{notice}</p>}
      {busy && <p role="status" className="google-availability">{busy === 'cancel' ? 'Đang hủy đăng ký…' : 'Đang hoàn tất đăng ký…'}</p>}
      <div className="google-footer-actions">
        <Button variant="outline" disabled={Boolean(busy)} onClick={() => {
          if (choosing) mutate('cancel', {})
          else { setNotice(''); setErrors({}); setState('role') }
        }}>{choosing ? 'Hủy' : 'Quay lại'}</Button>
        <Button type="submit" disabled={Boolean(busy) || !role}>
          {choosing ? 'Tiếp tục' : 'Hoàn tất đăng ký'} <span aria-hidden="true">→</span>
        </Button>
      </div>
      {choosing && notice && <Link className="auth-secondary-link google-email-link" to="/login" replace>Về trang đăng nhập</Link>}
    </form>
  </>
}
