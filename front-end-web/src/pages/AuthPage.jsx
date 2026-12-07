import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/auth'
import { getPostAuthDestination } from '../routes/authRedirect'
import { Button, Input } from '../components/ui'
import { validateForm } from '../utils/formValidity'
import { googleCallbackError, hasGoogleReturn } from '../routes/googleAuth'
import { GoogleEntry, GoogleEntryStatus, GoogleLoading, GoogleOnboarding } from './GoogleAuth'
import { useGoogleEntry } from '../hooks/useGoogleEntry'

const initialForm = { fullName: '', email: '', password: '', phone: '', companyName: '' }
const requiredMessages = {
  fullName: 'Vui lòng nhập họ và tên.',
  email: 'Vui lòng nhập địa chỉ email.',
  password: 'Vui lòng nhập mật khẩu.',
  companyName: 'Vui lòng nhập tên công ty.'
}

function publicRegistrationRole(value) {
  return value === 'RECRUITER' ? 'RECRUITER' : 'CANDIDATE'
}

export default function AuthPage({ authenticating = false }) {
  const location = useLocation()
  if (authenticating) {
    return <AuthShell><GoogleLoading /></AuthShell>
  }
  if (location.pathname === '/login/google/onboarding') return <OnboardingPage />
  return <AuthForm key={location.pathname} location={location} />
}

function OnboardingPage() {
  return <AuthShell><GoogleOnboarding /></AuthShell>
}

function AuthShell({ credentials = false, isRegister = false, children }) {
  const frameClass = ['auth-page-frame', credentials && 'auth-page-frame--credentials', isRegister && 'auth-page-frame--register']
    .filter(Boolean).join(' ')
  return (
    <div className={frameClass}>
      <Link className="auth-back-home" to="/">← Quay về trang chủ</Link>
      <main className="auth-shell">
        <section className="auth-visual">
          <div className="visual-wash"></div><Link className="brand-lockup" to="/"><span className="brand-mark">JC</span><span>Job Connect</span></Link>
          <div className="visual-copy"><p className="eyebrow">NỀN TẢNG KẾT NỐI VIỆC LÀM</p><p className="visual-title">Kết nối việc làm<br />và nhân tài.</p><p className="visual-description">Người tìm việc khám phá cơ hội nghề nghiệp. Doanh nghiệp tìm hồ sơ phù hợp trên Job Connect.</p><div className="trust-row"><span className="trust-dot"></span><span>Tìm việc · Tìm hồ sơ · Kết nối</span></div></div>
          <p className="visual-footer">Job Connect — Nền tảng kết nối việc làm</p>
        </section>
        <section className="auth-panel">
          <Link className="mobile-brand" to="/"><span className="brand-mark">JC</span><span>Job Connect</span></Link>
          <div className="auth-content">{children}</div>
        </section>
      </main>
    </div>
  )
}

function AuthForm({ location }) {
  const { login } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState(initialForm)
  const [showPassword, setShowPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const messageRef = useRef(null)
  const [passwordChanged, setPasswordChanged] = useState(() => {
    const changed = new URLSearchParams(location.search).get('passwordChanged') === '1' || window.sessionStorage.getItem('job-connect-password-changed') === '1'
    if (changed) window.sessionStorage.removeItem('job-connect-password-changed')
    return changed
  })
  const [message, setMessage] = useState(passwordChanged ? { type: 'success', text: 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại.' } : null)
  const isRegister = location.pathname === '/register'
  const google = useGoogleEntry(location.search, () => !isRegister
    ? googleCallbackError(location.search) || (hasGoogleReturn() ? 'restore_failed' : null)
    : null)
  const modeQuery = new URLSearchParams(location.search)
  const googleFocus = location.state?.googleFocus
  const showEmail = isRegister || passwordChanged || googleFocus === 'email' || modeQuery.get('method') === 'email' || modeQuery.get('reset') === 'success'
  useEffect(() => {
    if (isRegister || google.state) return
    const googleButton = document.getElementById('google-entry-button')
    if (showEmail) document.getElementById('email-auth-field')?.focus()
    else if (googleFocus === 'google' && googleButton && !googleButton.disabled) googleButton.focus()
    else if (googleFocus === 'method' || googleFocus === 'google') document.getElementById('email-entry-button')?.focus()
  }, [googleFocus, google.state, isRegister, location.key, showEmail])
  const requestedRoles = isRegister ? modeQuery.getAll('role') : []
  const roleQueryKey = JSON.stringify(requestedRoles)
  const defaultRole = publicRegistrationRole(requestedRoles.length === 1 ? requestedRoles[0] : null)
  const [roleSelection, setRoleSelection] = useState(() => ({ query: roleQueryKey, value: defaultRole }))
  const role = roleSelection.query === roleQueryKey ? roleSelection.value : defaultRole

  if (roleSelection.query !== roleQueryKey) {
    setRoleSelection({ query: roleQueryKey, value: defaultRole })
  }

  const modeSearch = new URLSearchParams([...modeQuery].filter(([key]) => key === 'role' || key === 'returnTo')).toString()
  const returnTo = modeQuery.get('returnTo')
  const showPasswordHint = isRegister && !fieldErrors.password

  function changeMethod(email) {
    const query = new URLSearchParams(modeSearch)
    if (email) {
      query.set('method', 'email')
      if (google.state) google.goEmail()
    } else {
      setForm(initialForm)
      setShowPassword(false)
      setFieldErrors({})
      setMessage(null)
      setPasswordChanged(false)
    }
    navigate({ pathname: '/login', search: query.toString() }, { replace: true, state: { googleFocus: email ? 'email' : 'method' } })
  }

  function updateField(event) {
    const { name, value } = event.target
    setFieldErrors((current) => ({ ...current, [name]: '' }))
    setForm((current) => ({ ...current, [name]: value }))
    setMessage(null)
  }

  function updateRole(event) {
    setRoleSelection({ query: roleQueryKey, value: publicRegistrationRole(event.target.value) })
    setFieldErrors((current) => ({ ...current, companyName: '' }))
    setMessage(null)
  }

  async function submitForm(event) {
    event.preventDefault()
    const errors = validateForm(event.currentTarget, requiredMessages)
    setFieldErrors(errors)
    if (Object.keys(errors).length) return
    setIsLoading(true)
    setMessage(null)
    const payload = isRegister
      ? { ...form, role, phone: form.phone || undefined, companyName: role === 'RECRUITER' ? form.companyName : undefined }
      : { email: form.email, password: form.password }
    try {
      const user = await login(payload, isRegister)
      navigate(getPostAuthDestination(user.role, returnTo), { replace: true })
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
      window.requestAnimationFrame(() => messageRef.current?.focus())
    } finally {
      setIsLoading(false)
    }
  }

  if (google.state && google.state !== 'starting') {
    return <AuthShell><GoogleEntryStatus {...google} goEmail={() => changeMethod(true)} /></AuthShell>
  }

  return (
      <AuthShell credentials isRegister={isRegister}>
          <div className="auth-heading"><p className="eyebrow">{isRegister ? 'BẮT ĐẦU NGAY' : 'CHÀO MỪNG TRỞ LẠI'}</p><h1>{isRegister ? 'Tạo tài khoản' : 'Đăng nhập tài khoản'}</h1><p>{isRegister ? 'Tạo hồ sơ và khám phá cơ hội phù hợp.' : 'Tiếp tục hành trình tìm kiếm cơ hội mới.'}</p></div>
          <nav className="mode-switch" aria-label="Chọn hình thức xác thực">
            {[['/login', 'Đăng nhập'], ['/register', 'Đăng ký']].map(([pathname, label]) => {
              const current = location.pathname === pathname ? 'page' : undefined
              return isLoading
                ? <span key={pathname} aria-disabled="true" aria-current={current}>{label}</span>
                : <Link key={pathname} className="auth-secondary-link" to={{ pathname, search: modeSearch }} aria-current={current}>{label}</Link>
            })}
          </nav>
          {!showEmail && <div className="auth-methods">
            <GoogleEntry starting={google.state === 'starting'} onStart={google.start} />
            <button id="email-entry-button" className="auth-method-button" type="button" onClick={() => changeMethod(true)}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5" width="18" height="14" rx="3" />
                <path d="m6 9 6 4 6-4" />
              </svg>
              <span>Đăng nhập bằng Email</span>
            </button>
          </div>}
          {showEmail && <form className="auth-form" onSubmit={submitForm} aria-busy={isLoading} noValidate>
            {isRegister && <Input as="select" label="Bạn là" name="role" value={role} onChange={updateRole}><option value="CANDIDATE">Người tìm việc</option><option value="RECRUITER">Nhà tuyển dụng</option></Input>}
            {isRegister && role === 'RECRUITER' && <Input label={<>Tên công ty <span className="required-mark" aria-hidden="true">*</span></>} name="companyName" value={form.companyName} onChange={updateField} error={fieldErrors.companyName} autoComplete="organization" placeholder="Tên công ty của bạn" required />}
            {isRegister && <Input label={<>Họ và tên <span className="required-mark" aria-hidden="true">*</span></>} name="fullName" value={form.fullName} onChange={updateField} error={fieldErrors.fullName} autoComplete="name" placeholder="Họ và tên của bạn" required />}
            <Input id="email-auth-field" label={<>Email <span className="required-mark" aria-hidden="true">*</span></>} type="email" name="email" value={form.email} onChange={updateField} error={fieldErrors.email} autoComplete="email" placeholder="ban@example.com" required />
            {isRegister && <Input label="Số điện thoại (không bắt buộc)" type="tel" name="phone" value={form.phone} onChange={updateField} autoComplete="tel" placeholder="Số điện thoại liên hệ" />}
            <div className="auth-password-group">
              <label htmlFor="auth-password">Mật khẩu <span className="required-mark" aria-hidden="true">*</span></label>
              <div className="password-field">
                <input id="auth-password" type={showPassword ? 'text' : 'password'} name="password" value={form.password} onChange={updateField}
                  autoComplete={isRegister ? 'new-password' : 'current-password'} aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'auth-password-error' : showPasswordHint ? 'auth-password-hint' : undefined}
                  placeholder={isRegister ? undefined : 'Nhập mật khẩu'} minLength={isRegister ? 8 : undefined} required />
                <button type="button" aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>{showPassword ? 'Ẩn' : 'Hiện'}</button>
              </div>
              {showPasswordHint && <span className="auth-field-hint" id="auth-password-hint">Dùng ít nhất 8 ký tự.</span>}
              {fieldErrors.password && <span className="auth-field-error" id="auth-password-error">{fieldErrors.password}</span>}
            </div>
            {message && <div ref={messageRef} tabIndex={-1} className={`form-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
            <Button className="auth-submit" type="submit" disabled={isLoading}>{isLoading ? 'Đang xử lý...' : isRegister ? 'Tạo tài khoản' : 'Đăng nhập'}<span aria-hidden="true">→</span></Button>
          </form>}
          {!isRegister && showEmail && <button type="button" className="auth-secondary-link auth-change-method" disabled={isLoading} onClick={() => changeMethod(false)}>← Đổi phương thức đăng nhập</button>}
          <p className="legal-copy">Thông tin tài khoản được dùng để quản lý hoạt động của bạn trên Job Connect.</p>
      </AuthShell>
  )
}
