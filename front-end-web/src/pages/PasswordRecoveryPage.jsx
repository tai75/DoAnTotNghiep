import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button, ErrorState, Input } from '../components/ui'
import { authApi } from '../services/api'
import { captureResetTokenFromLocation, clearResetToken, getResetToken } from '../security/resetTokenMemory.js'
import { validateForm } from '../utils/formValidity'

const requiredMessages = {
  email: 'Vui lòng nhập địa chỉ email.',
  password: 'Vui lòng nhập mật khẩu mới.',
  confirmation: 'Vui lòng xác nhận mật khẩu mới.'
}

export default function PasswordRecoveryPage() {
  const { pathname } = useLocation()
  return <PasswordRecoveryForm key={pathname} isReset={pathname === '/reset-password'} />
}

function PasswordRecoveryForm({ isReset }) {
  const navigate = useNavigate()
  const { search } = useLocation()
  const returnTo = new URLSearchParams(search).get('returnTo')
  const loginReturn = returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''
  const token = isReset ? (getResetToken() || captureResetTokenFromLocation()) : null
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState(null)
  const [fieldErrors, setFieldErrors] = useState({})
  const [completed, setCompleted] = useState(false)
  const [linkRejected, setLinkRejected] = useState(false)
  const blocked = isReset && !completed && (!token || linkRejected)

  useEffect(() => {
    if (!completed) return undefined
    const timer = window.setTimeout(() => navigate('/login?reset=success' + loginReturn, { replace: true }), 1500)
    return () => window.clearTimeout(timer)
  }, [completed, loginReturn, navigate])

  async function submit(event) {
    event.preventDefault()
    if (blocked || loading || completed) return
    setMessage(null)
    const errors = validateForm(event.currentTarget, requiredMessages)
    if (isReset && password !== confirmation && !errors.confirmation) {
      if (!Object.keys(errors).length) event.currentTarget.elements.confirmation.focus()
      errors.confirmation = 'Mật khẩu xác nhận không khớp.'
    }
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      return
    }
    setLoading(true)
    try {
      if (isReset) {
        await authApi.confirmPasswordReset(token, password)
        clearResetToken()
        setCompleted(true)
        setMessage({ type: 'success', text: 'Đặt lại mật khẩu thành công. Bạn sẽ được chuyển về trang đăng nhập.' })
      } else {
        await authApi.requestPasswordReset(email)
        setCompleted(true)
        setMessage({ type: 'success', text: 'Nếu địa chỉ này có thể dùng để đặt lại mật khẩu, bạn sẽ nhận được email hướng dẫn. Nếu bạn thường đăng nhập bằng Google, hãy dùng phương thức đó trên trang đăng nhập.' })
      }
    } catch (error) {
      if (isReset && error.status === 400 && error.message === 'Token đặt lại mật khẩu không hợp lệ hoặc đã hết hạn') {
        setLinkRejected(true)
      } else {
        setMessage({
          type: 'error',
          text: error.status === 429
            ? 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.'
            : isReset ? 'Chưa thể đặt lại mật khẩu. Vui lòng thử lại.' : 'Chưa thể gửi yêu cầu. Vui lòng thử lại.'
        })
      }
    } finally {
      setLoading(false)
    }
  }

  function updateField(setValue) {
    return (event) => {
      const { name, value } = event.target
      setFieldErrors((current) => ({ ...current, [name]: '' }))
      setValue(value)
      setMessage(null)
    }
  }

  return <main className="auth-shell recovery-shell">
    <section className="auth-panel recovery-panel">
      <div className="auth-content">
        <div className="mobile-brand recovery-brand"><span className="brand-mark">JC</span><span>Job Connect</span></div>
        <div className="auth-heading">
          <p className="eyebrow">BẢO MẬT TÀI KHOẢN</p>
          <h1>{isReset ? 'Đặt lại mật khẩu' : 'Quên mật khẩu?'}</h1>
          {!blocked && <p>{isReset ? 'Tạo mật khẩu mới cho tài khoản của bạn. Nếu tải lại trang, hãy mở lại liên kết trong email.' : 'Nhập email để nhận hướng dẫn khôi phục tài khoản.'}</p>}
        </div>
        {blocked ? <div className="recovery-error">
          <ErrorState
            title={linkRejected ? 'Liên kết không còn sử dụng được' : 'Thiếu liên kết đặt lại mật khẩu'}
            description={linkRejected
              ? 'Liên kết có thể không hợp lệ, đã được sử dụng hoặc đã hết hạn. Hãy yêu cầu một liên kết mới.'
              : 'Hãy mở liên kết trong email bạn đã nhận hoặc yêu cầu một liên kết mới.'}
          />
        </div> : <form className="auth-form" onSubmit={submit} aria-busy={loading} noValidate>
          {!isReset && <Input label="Email" type="email" name="email" value={email} onChange={updateField(setEmail)} error={fieldErrors.email} autoComplete="email" placeholder="ban@example.com" required />}
          {isReset && <>
            <Input label="Mật khẩu mới" type="password" name="password" value={password} onChange={updateField(setPassword)}
              hint={fieldErrors.password ? undefined : 'Dùng từ 8 đến 128 ký tự.'} error={fieldErrors.password}
              minLength={8} maxLength={128} autoComplete="new-password" required disabled={completed} />
            <Input label="Xác nhận mật khẩu" type="password" name="confirmation" value={confirmation} onChange={updateField(setConfirmation)}
              error={fieldErrors.confirmation} minLength={8} maxLength={128} autoComplete="new-password" required disabled={completed} />
          </>}
          {message && <div className={`form-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
          <Button className="auth-submit" type="submit" disabled={loading || completed}>{loading ? 'Đang xử lý...' : isReset ? 'Đặt lại mật khẩu' : 'Gửi hướng dẫn'}</Button>
        </form>}
        <div className="recovery-actions">
          {blocked && <Link className="auth-secondary-link" to="/forgot-password">Yêu cầu liên kết mới</Link>}
          <Link className="auth-secondary-link" to={'/login?method=email' + loginReturn}>Quay lại đăng nhập bằng Email</Link>
        </div>
      </div>
    </section>
  </main>
}
