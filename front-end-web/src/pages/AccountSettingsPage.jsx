import { useEffect, useRef, useState } from 'react'
import AppShell from '../components/AppShell'
import { useAuth } from '../context/auth'
import { aiConsentApi, authApi } from '../services/api'
import { formatAccountDate } from '../utils/formatAccountDate'
import { Badge, Button, EmptyState, ErrorState, Input } from '../components/ui'
import googleMark from '../assets/google-auth/google-g.png'
import './account-settings.css'

const consentLabels = {
  RESUME_IMPORT: ['Nhập hồ sơ từ CV', 'Nội dung CV đã loại thông tin liên hệ'],
  RESUME_JOB_ANALYSIS: ['Phân tích CV với việc làm', 'Kỹ năng và nội dung nghề nghiệp trong CV'],
  MATCHING_EXPLANATION: ['Giải thích độ phù hợp', 'Điểm và tên kỹ năng khớp hoặc còn thiếu'],
  SEMANTIC_MATCHING: ['So khớp ngữ nghĩa', 'Chức danh, kỹ năng, chuyên ngành và công nghệ'],
  AI_CHAT: ['Trợ lý AI', 'Câu hỏi tư vấn được lọc theo mẫu trước khi gửi Google Gemini. Tìm việc xử lý trong Job Connect.'],
  JOB_DESCRIPTION: ['Gợi ý mô tả công việc', 'Thông tin công việc, không gồm câu trả lời sàng lọc'],
  RECRUITER_AI_DISCOVERY: ['Nhà tuyển dụng tìm hồ sơ bằng AI', 'Dữ liệu nghề nghiệp tối thiểu, không có thông tin liên hệ']
}

const roleLabels = { CANDIDATE: 'Người tìm việc', RECRUITER: 'Nhà tuyển dụng', ADMIN: 'Quản trị viên' }
const statusLabels = { ACTIVE: 'Đang hoạt động', INACTIVE: 'Chưa kích hoạt', BANNED: 'Đã khóa' }
const minimumPasswordLength = 8
const maximumPasswordLength = 128
const emptyPassword = { currentPassword: '', newPassword: '', confirmation: '' }
const passwordFields = [
  { name: 'currentPassword', label: 'Mật khẩu hiện tại', autoComplete: 'current-password', minLength: 1 },
  { name: 'newPassword', label: 'Mật khẩu mới', autoComplete: 'new-password', minLength: minimumPasswordLength,
    hint: 'Từ 8 đến 128 ký tự, khác mật khẩu hiện tại.' },
  { name: 'confirmation', label: 'Xác nhận mật khẩu mới', autoComplete: 'new-password', minLength: minimumPasswordLength }
]

const withdrawalLabels = {
  PENDING: { tone: 'warning', text: 'Đang chờ rút đồng ý' },
  COMPLETED: { tone: 'default', text: 'Đã rút đồng ý' }
}
const pendingWithdrawalHint = 'Đang chờ xác nhận các lượt AI đã bắt đầu. Không có lượt gửi mới nào được phép.'

function PasswordControl({ id, visible, onToggle, visibilityLabel, ...props }) {
  return <div className="account-password-control">
    <input {...props} id={id} type={visible ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" />
    <Button variant="ghost" type="button" className="account-password-toggle" aria-controls={id}
      aria-label={`${visible ? 'Ẩn' : 'Hiện'} ${visibilityLabel}`} onClick={onToggle}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        {visible ?
          <path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M6.2 6.2C3.4 8.1 2 12 2 12s3.6 7 10 7c1.7 0 3.2-.5 4.5-1.2M10 5.2c.6-.1 1.3-.2 2-.2 6.4 0 10 7 10 7s-.8 1.6-2.3 3.3" /> : <>
          <path d="M2 12C4.5 7.5 8 5 12 5s7.5 2.5 10 7c-2.5 4.5-6 7-10 7s-7.5-2.5-10-7Z" />
          <circle cx="12" cy="12" r="3" />
        </>}
      </svg>
    </Button>
  </div>
}

function AdultConfirmation({ consent, onRefresh }) {
  const [state, setState] = useState('idle')
  const busy = useRef(false)
  if (!consent?.ageNoticeVersion) return null

  async function confirm() {
    if (busy.current) return
    busy.current = true
    setState('pending')
    try {
      const reply = await aiConsentApi.confirmAdult(consent.ageNoticeVersion)
      if (!reply?.confirmed) throw new Error('Xác nhận chưa hoàn tất')
      await onRefresh()
      setState('idle')
    } catch {
      setState('error')
    } finally {
      busy.current = false
    }
  }

  return <div className="consent-choice">
    <p>Trợ lý AI Local dành cho người đủ 18 tuổi trong buổi trình diễn có giám sát.</p>
    <p>Gemini Free Tier có thể dùng nội dung gửi đến để cải thiện dịch vụ. Hãy hỏi theo tình huống chung và tránh thông tin cá nhân.</p>
    {consent.adultConfirmed ? <p role="status">Đã xác nhận đủ 18 tuổi cho phiên này.</p> :
      <Button type="button" variant="outline" onClick={confirm} disabled={state === 'pending'}>
        {state === 'pending' ? 'Đang xác nhận…' : 'Tôi đủ 18 tuổi và đã đọc lưu ý'}
      </Button>}
    {state === 'error' && <p role="alert">Chưa xác nhận được. Bạn có thể thử lại.</p>}
  </div>
}

function ConsentList({ consents, isAdmin, disabled, onUpdate, onRefresh }) {
  const items = isAdmin
    ? consents.items.filter(item => item.active || item.expired || withdrawalLabels[item.withdrawalStatus])
    : consents.items
  if (!items.length) return <EmptyState title="Chưa có quyền sử dụng dữ liệu cho AI được cấp." />

  return <>
    <ul className="consent-list consent-management-list">
      {items.map(item => {
        const [label, description] = consentLabels[item.scope] || ['Quyền sử dụng dữ liệu']
        const isChat = item.scope === 'AI_CHAT'
        const expired = item.expired || item.policyVersion !== consents.policyVersion
        const withdrawal = withdrawalLabels[item.withdrawalStatus]

        if (isChat && !isAdmin) return <li className="consent-choice" key={item.scope}>
          <label className="consent-item">
            <input type="checkbox" checked={item.active} disabled={disabled || item.withdrawalStatus === 'PENDING'}
              onChange={event => onUpdate(item.scope, event.target.checked)} />
            <span>
              <strong>{label}</strong>
              <small>{description}</small>
              {item.withdrawalStatus === 'PENDING' && <em role="status">{pendingWithdrawalHint}</em>}
              {item.withdrawalStatus === 'COMPLETED' && <em>Đã rút đồng ý.</em>}
              {expired && <em>Đồng ý đã hết hiệu lực; vui lòng xem lại chính sách.</em>}
            </span>
          </label>
        </li>

        const status = withdrawal || (expired ? { tone: 'default', text: 'Đã hết hiệu lực' }
          : item.active ? { tone: 'success', text: 'Đã cấp quyền' } : null)
        return <li className="consent-item" key={item.scope}>
          <strong>{label}</strong>
          {description && <small>{description}</small>}
          {!isChat && <Badge>Chưa khả dụng</Badge>}
          {status && <Badge tone={status.tone}>{status.text}</Badge>}
          {item.withdrawalStatus === 'PENDING' && <small>{pendingWithdrawalHint}</small>}
          {expired && withdrawal && <small>Đồng ý đã hết hiệu lực.</small>}
          {item.active && !expired && item.withdrawalStatus === 'NONE' &&
            <Button type="button" variant="outline" disabled={disabled} aria-label={`Rút đồng ý: ${label}`}
              onClick={() => onUpdate(item.scope, false)}>Rút đồng ý</Button>}
        </li>
      })}
    </ul>
    {onRefresh && items.some(item => item.withdrawalStatus === 'PENDING') &&
      <Button variant="outline" disabled={disabled} onClick={onRefresh}>Tải lại trạng thái quyền</Button>}
  </>
}

function passwordValidation({ currentPassword, newPassword, confirmation }) {
  const errors = {}
  if (!currentPassword) errors.currentPassword = 'Vui lòng nhập mật khẩu hiện tại.'
  else if (currentPassword.length > maximumPasswordLength) errors.currentPassword = 'Mật khẩu hiện tại vượt quá 128 ký tự.'

  if (!newPassword) errors.newPassword = 'Vui lòng nhập mật khẩu mới.'
  else if (newPassword.length < minimumPasswordLength || newPassword.length > maximumPasswordLength) {
    errors.newPassword = 'Mật khẩu mới phải có từ 8 đến 128 ký tự.'
  } else if (newPassword === currentPassword) errors.newPassword = 'Mật khẩu mới phải khác mật khẩu hiện tại.'

  if (!confirmation) errors.confirmation = 'Vui lòng nhập lại mật khẩu mới.'
  else if (confirmation !== newPassword) errors.confirmation = 'Xác nhận mật khẩu mới không khớp.'
  else if (confirmation.length < minimumPasswordLength || confirmation.length > maximumPasswordLength) {
    errors.confirmation = 'Nhập lại sau khi sửa mật khẩu mới.'
  }
  return errors
}

function consentResult(item, enabled) {
  if (!item || item.active !== enabled) return ''
  if (enabled && item.withdrawalStatus === 'NONE') return 'Đã lưu lựa chọn sử dụng AI.'
  if (!enabled && item.withdrawalStatus === 'PENDING') return 'Yêu cầu rút đồng ý đã được ghi nhận. Hệ thống đã chặn lượt gửi mới và đang chờ các lượt AI chưa xác nhận kết thúc.'
  if (!enabled && item.withdrawalStatus === 'COMPLETED') return 'Đã rút lại đồng ý. Các lần gửi dữ liệu mới đã bị chặn.'
  return ''
}

export default function AccountSettingsPage() {
  const { session, logout, clearSession, updateSessionUser } = useAuth()
  const [account, setAccount] = useState(null)
  const [accountLoad, setAccountLoad] = useState({ attempt: 0, error: '' })
  const [profile, setProfile] = useState({ fullName: '', phone: '' })
  const [phoneError, setPhoneError] = useState('')
  const [password, setPassword] = useState(emptyPassword)
  const [passwordVisibility, setPasswordVisibility] = useState({})
  const [passwordErrors, setPasswordErrors] = useState({})
  const [passwordRequestError, setPasswordRequestError] = useState('')
  const [passwordPending, setPasswordPending] = useState(false)
  const passwordBusy = useRef(false)
  const [consents, setConsents] = useState(null)
  const [consentLoad, setConsentLoad] = useState({ attempt: 0, error: '' })
  const [consentFeedback, setConsentFeedback] = useState(null)
  const [consentPending, setConsentPending] = useState(false)
  const consentBusy = useRef(false)
  const [state, setState] = useState({ saving: '', message: null })
  const isAdmin = (account?.role ?? session.user.role) === 'ADMIN'
  const consentActionsDisabled = consentPending || Boolean(consentFeedback?.retry && !consentFeedback.retry.confirmed)

  useEffect(() => {
    let active = true
    authApi.me().then((result) => {
      if (!active) return
      setAccount(result)
      setProfile({ fullName: result.fullName || '', phone: result.phone || '' })
    }).catch((error) => active && setAccountLoad((current) => ({ ...current, error: error.message })))
    return () => { active = false }
  }, [accountLoad.attempt])

  useEffect(() => {
    let active = true
    aiConsentApi.list().then((result) => active && setConsents(result)).catch((error) => active && setConsentLoad((current) => ({ ...current, error: error.message })))
    return () => { active = false }
  }, [consentLoad.attempt])

  function loadConsents() {
    if (consentBusy.current) return
    setConsents(null)
    setConsentFeedback(null)
    setConsentLoad(({ attempt }) => ({ attempt: attempt + 1, error: '' }))
  }

  async function readConsentAfterWrite(scope, enabled, confirmed) {
    try {
      const refreshed = await aiConsentApi.list()
      setConsents(refreshed)
      const text = consentResult(refreshed.items.find(item => item.scope === scope), enabled)
      setConsentFeedback(text ? { type: 'success', text }
        : { type: 'error', text: 'Trạng thái quyền mới nhất khác với lựa chọn vừa gửi. Vui lòng kiểm tra lại.' })
    } catch {
      setConsentFeedback({
        type: confirmed ? 'warning' : 'error',
        text: confirmed ? `${confirmed} Chưa tải lại được danh sách quyền.` : 'Chưa xác nhận được trạng thái quyền. Vui lòng tải lại danh sách.',
        retry: { scope, enabled, confirmed }
      })
    }
  }

  async function updateConsent(scope, enabled) {
    if (consentBusy.current || (enabled && (isAdmin || scope !== 'AI_CHAT'))) return
    consentBusy.current = true
    setConsentPending(true)
    setConsentFeedback(null)
    try {
      const updated = enabled ? await aiConsentApi.grant(scope) : await aiConsentApi.withdraw(scope)
      const confirmed = updated?.scope === scope ? consentResult(updated, enabled) : ''
      if (confirmed) setConsents(current => ({
        ...current, items: current.items.map(item => item.scope === scope ? { ...item, ...updated } : item)
      }))
      await readConsentAfterWrite(scope, enabled, confirmed)
    } catch (error) {
      setConsentFeedback(error.code === 'AI_FEATURE_DISABLED'
        ? { type: 'warning', text: error.message }
        : { type: 'error', text: `Không thể xác nhận cập nhật quyền. ${error.message}` })
    } finally {
      consentBusy.current = false
      setConsentPending(false)
    }
  }

  async function retryConsent() {
    if (consentBusy.current || !consentFeedback?.retry) return
    const { scope, enabled, confirmed } = consentFeedback.retry
    consentBusy.current = true
    setConsentPending(true)
    setConsentFeedback(null)
    try {
      await readConsentAfterWrite(scope, enabled, confirmed)
    } finally {
      consentBusy.current = false
      setConsentPending(false)
    }
  }

  async function saveProfile(event) {
    event.preventDefault()
    const fullName = profile.fullName.trim()
    const phone = profile.phone.trim()
    if (fullName.length < 2) return setState((current) => ({ ...current, message: { type: 'error', text: 'Họ và tên phải có ít nhất 2 ký tự.' } }))
    if (fullName.length > 150 || phone.length > 30) return setState((current) => ({ ...current, message: { type: 'error', text: 'Thông tin nhập vượt quá độ dài cho phép.' } }))
    if (phone && phone !== (account.phone || '').trim()) {
      const groupedNumber = phone.replace(/[ .-]/g, '')
      const digitCount = groupedNumber.replace(/\D/g, '').length
      if (!/^\+?(?:\d|\(\d+\))+$/.test(groupedNumber) || digitCount < 7 || digitCount > 15) {
        setPhoneError('Nhập từ 7 đến 15 chữ số. Có thể thêm dấu + ở đầu, khoảng trắng, dấu chấm, gạch nối hoặc ngoặc đơn bao quanh một nhóm số.')
        setState((current) => ({ ...current, message: null }))
        event.currentTarget.elements.namedItem('phone').focus()
        return
      }
    }
    setState((current) => ({ ...current, saving: 'profile', message: null }))
    try {
      const updated = await authApi.updateMe({ fullName, phone: phone || null })
      setAccount((current) => ({ ...current, ...updated }))
      updateSessionUser(updated)
      setState({ saving: '', message: { type: 'success', text: 'Thông tin tài khoản đã được cập nhật.' } })
    } catch (error) { setState({ saving: '', message: { type: 'error', text: error.message } }) }
  }

  function updatePassword(event) {
    const { name, value } = event.target
    setPassword(current => ({ ...current, [name]: value }))
    setPasswordErrors(current => {
      const next = { ...current, [name]: undefined }
      if (name === 'newPassword') next.confirmation = undefined
      if (name === 'currentPassword' && password.currentPassword === password.newPassword &&
        password.newPassword.length >= minimumPasswordLength && value !== password.newPassword) next.newPassword = undefined
      return next
    })
    setPasswordRequestError('')
  }

  function resetPassword(event) {
    event.preventDefault()
    if (passwordBusy.current) return
    setPassword(emptyPassword)
    setPasswordVisibility({})
    setPasswordErrors({})
    setPasswordRequestError('')
  }

  async function changePassword(event) {
    event.preventDefault()
    if (passwordBusy.current) return

    const fields = event.currentTarget.elements
    const errors = passwordValidation(password)
    const firstError = Object.keys(errors)[0]
    setPasswordErrors(errors)
    setPasswordRequestError('')
    if (firstError) {
      fields.namedItem(firstError).focus()
      return
    }

    passwordBusy.current = true
    setPasswordPending(true)
    try {
      await authApi.changePassword(password.currentPassword, password.newPassword)
      window.sessionStorage.setItem('job-connect-password-changed', '1')
      clearSession()
      window.location.replace('/login?passwordChanged=1')
    } catch (error) {
      if (error.status === 400 && error.message === 'Mật khẩu hiện tại không đúng') {
        setPasswordErrors({ currentPassword: error.message })
        fields.namedItem('currentPassword').focus()
      } else {
        setPasswordRequestError(error.message)
      }
    } finally {
      passwordBusy.current = false
      setPasswordPending(false)
    }
  }

  return <AppShell user={session.user} logout={logout}>
    <main className="account-settings-page">
      <div className="account-settings-content">
        <header className="account-settings-heading">
          <p className="eyebrow">TÀI KHOẢN CỦA TÔI</p>
          <h1>Cài đặt tài khoản</h1>
          <p>Cập nhật thông tin cá nhân và bảo vệ phiên đăng nhập của bạn.</p>
        </header>
        {state.message && <div className={`account-message ${state.message.type}`} role={state.message.type === 'error' ? 'alert' : 'status'}>
          {state.message.text}
        </div>}
        {!account && (accountLoad.error
          ? <ErrorState title="Không tải được thông tin tài khoản" description={accountLoad.error}
              onRetry={() => setAccountLoad(({ attempt }) => ({ attempt: attempt + 1, error: '' }))} />
          : <p className="account-loading" role="status">Đang tải thông tin tài khoản...</p>)}
        {account && <div className="account-settings-grid">
          <section className="account-card" aria-labelledby="account-summary-heading">
            <h2 id="account-summary-heading">Tổng quan tài khoản</h2>
            <dl>
              <div><dt>Vai trò</dt><dd>{roleLabels[account.role]}</dd></div>
              <div><dt>Trạng thái</dt><dd>{statusLabels[account.status] || 'Không xác định'}</dd></div>
              <div><dt>Ngày tạo</dt><dd>{formatAccountDate(account.createdAt)}</dd></div>
            </dl>
            <p className="account-hint">Vai trò và trạng thái chỉ có thể được thay đổi theo quy trình quản trị.</p>
          </section>
          <section className="account-card" aria-labelledby="account-info-heading">
            <h2 id="account-info-heading">Thông tin tài khoản</h2>
            <form aria-labelledby="account-info-heading" onSubmit={saveProfile}>
              <Input label="Họ và tên" name="fullName" required minLength={2} maxLength={150} autoComplete="name"
                value={profile.fullName} onChange={(event) => setProfile({ ...profile, fullName: event.target.value })} />
              <Input label="Email" type="email" name="email" autoComplete="email" value={account.email} readOnly
                hint="Email chỉ có thể được thay đổi theo quy trình quản trị." />
              <Input label="Số điện thoại" type="tel" name="phone" autoComplete="tel" maxLength={30}
                hint="Không bắt buộc." error={phoneError} placeholder="Ví dụ: 0901 234 567" value={profile.phone}
                onChange={(event) => {
                  setProfile({ ...profile, phone: event.target.value })
                  setPhoneError('')
                }} />
              <Button type="submit" disabled={state.saving === 'profile'}>
                {state.saving === 'profile' ? 'Đang lưu...' : 'Lưu thông tin'}
              </Button>
            </form>
          </section>
          {account.hasPassword === false ? <section className="account-card account-security" aria-labelledby="account-sign-in-heading">
            <h2 id="account-sign-in-heading">Phương thức đăng nhập</h2>
            {account.hasGoogleIdentity === true ? <>
              <p className="google-provider-label"><img src={googleMark} alt="" width="18" height="18" /> Google</p>
              <p>Bạn đăng nhập Job Connect bằng tài khoản Google. Mật khẩu của bạn được quản lý trong tài khoản Google.</p>
            </> : <p>Tài khoản hiện chưa thể đổi mật khẩu tại Job Connect.</p>}
          </section> : <section className="account-card account-security" aria-labelledby="account-password-heading">
            <h2 id="account-password-heading">Đổi mật khẩu</h2>
            <p>Sau khi đổi mật khẩu, tất cả phiên đăng nhập sẽ bị thu hồi và bạn cần đăng nhập lại.</p>
            <form aria-labelledby="account-password-heading" noValidate onSubmit={changePassword} onReset={resetPassword}>
              {passwordFields.map(({ name, label, hint, ...attributes }) => <Input key={name} as={PasswordControl}
                {...attributes} id={`account-password-${name}`} name={name} label={label} required maxLength={maximumPasswordLength}
                hint={passwordErrors[name] ? undefined : hint} error={passwordErrors[name]}
                readOnly={passwordPending} value={password[name]} onChange={updatePassword}
                visible={Boolean(passwordVisibility[name])} visibilityLabel={label.toLowerCase()}
                onToggle={() => setPasswordVisibility(previous => ({ ...previous, [name]: !previous[name] }))} />)}
              {passwordRequestError && <p className="ui-field-error" role="alert">{passwordRequestError}</p>}
              <Button type="submit" variant="outline" disabled={passwordPending}>
                {passwordPending ? 'Đang đổi mật khẩu...' : 'Đổi mật khẩu'}
              </Button>
            </form>
          </section>}
          <section className="account-card account-ai-consent" aria-labelledby="ai-consent-heading">
            <h2 id="ai-consent-heading">Quyền sử dụng dữ liệu cho AI</h2>
            {isAdmin ? <p>Xem và rút quyền sử dụng dữ liệu đã cấp cho tài khoản quản trị của bạn.</p> : <>
              <p>Bạn có thể từ chối hoặc rút lại đồng ý bất kỳ lúc nào và tiếp tục dùng các chức năng thông thường.</p>
              <p className="account-hint">Đồng ý sử dụng dữ liệu cho Trợ lý AI không đồng nghĩa Trợ lý AI đã được kích hoạt. Khi tư vấn khả dụng, Job Connect lọc thông tin liên hệ và định danh theo mẫu trước khi gửi câu hỏi. Tên, địa chỉ và cách viết khác vẫn có thể sót.</p>
              {consents && <p className="account-hint">Lựa chọn cho Trợ lý AI được cập nhật khi bạn chọn hoặc bỏ chọn. Quyền đã cấp cho các mục đang hoãn vẫn có thể được rút.</p>}
            </>}
            {consentPending && <div className="account-message pending" role="status">Đang cập nhật lựa chọn AI…</div>}
            {consentFeedback && <div className={`account-message ${consentFeedback.type}`}>
              <span role={consentFeedback.type === 'error' ? 'alert' : 'status'}>{consentFeedback.text}</span>
              {consentFeedback.retry && <Button variant="outline" onClick={retryConsent}>Tải lại lựa chọn AI</Button>}
            </div>}
            {consents?.eligibility && <AdultConfirmation consent={consents.eligibility} onRefresh={loadConsents} />}
            {consents && <ConsentList consents={consents} isAdmin={isAdmin} disabled={consentActionsDisabled}
              onUpdate={updateConsent} onRefresh={consentFeedback?.retry ? undefined : loadConsents} />}
            {!consents && (consentLoad.error
              ? <ErrorState title="Không tải được lựa chọn AI" description={consentLoad.error}
                  onRetry={loadConsents} />
              : <p role="status">Đang tải lựa chọn AI...</p>)}
          </section>
        </div>}
      </div>
    </main>
  </AppShell>
}
