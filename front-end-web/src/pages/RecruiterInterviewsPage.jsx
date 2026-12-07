import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { Button, EmptyState, ErrorState, Input, Modal, Skeleton, Toast } from '../components/ui'
import { useAuth } from '../context/auth'
import { useNotifications } from '../context/notifications'
import { assertSessionContext, captureSessionContext, isCurrentSession, recruiterApi, recruiterInterviewsApi } from '../services/api'
import { readApplicationId, useRecruiterApplication } from '../hooks/useRecruiterApplication'
import { InterviewDetail } from './CandidateInterviewsPage'
import { displayInterviewTime as displayTime, displayInterviewTimezone, interviewStatusLabels as labels, isSafeMeetingUrl } from '../utils/interviewUi'
import { interviewInputTime, interviewTimeFormatter, resolveInterviewInput } from '../utils/interviewTime'
import { validateForm } from '../utils/formValidity'
import { isTerminalApplicationStatus } from '../utils/applicationStatus'
import './interviews.css'

const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh'
const isFutureInterviewTime = date => date.getTime() > Date.now()
const interviewTimeErrors = {
  invalid: 'Thời gian phỏng vấn không hợp lệ.',
  gap: 'Giờ này không tồn tại trong múi giờ của lịch. Vui lòng chọn giờ khác.',
  ambiguous: 'Giờ này xuất hiện hai lần trong múi giờ của lịch. Vui lòng chọn giờ khác.'
}
const applicationErrorCodes = Object.freeze({
  STATUS_STALE: 'APPLICATION_STATUS_STALE',
  TERMINAL: 'APPLICATION_TERMINAL',
  TRANSITION_NOT_ALLOWED: 'APPLICATION_TRANSITION_NOT_ALLOWED',
  INTERVIEW_CONFLICT: 'APPLICATION_INTERVIEW_CONFLICT',
  NOTE_REQUIRED: 'APPLICATION_TRANSITION_NOTE_REQUIRED'
})
const replayCode = 'INTERVIEW_CREATE_REPLAY_CONFLICT'
const keyConflictCode = 'INTERVIEW_CREATE_KEY_CONFLICT'
const retryCreateCodes = new Set(['INTERVIEW_CREATE_UNCONFIRMED', 'INTERVIEW_CREATE_BUSY'])

function newRequestKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export default function RecruiterInterviewsPage() {
  const { session, logout } = useAuth()
  const sessionContext = session.context
  const { id } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const { refresh: refreshNotifications } = useNotifications()
  const [items, setItems] = useState([])
  const [applications, setApplications] = useState([])
  const [canManageInterviews, setCanManageInterviews] = useState(null)
  const [demoRecruitment, setDemoRecruitment] = useState(false)
  const [selected, setSelected] = useState(null)
  const [manualEditing, setManualEditing] = useState(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const formScope = useRef(null)
  const formFlight = useRef(null)
  const [formSelection, setFormSelection] = useState(null)
  const [pendingCreates, setPendingCreates] = useState(() => new Map())
  const [detailOpener, setDetailOpener] = useState(null)
  const [formOpener, setFormOpener] = useState(null)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState(null)
  const [toast, setToast] = useState(null)
  const prefillId = id ? null : readApplicationId(searchParams)
  const prefill = useRecruiterApplication(canManageInterviews ? prefillId : null)
  const prefillTerminal = prefill.application && isTerminalApplicationStatus(prefill.application.status)
  const targetApplication = prefillTerminal ? null : prefill.application
  const editing = prefillId === null ? manualEditing : targetApplication && { applicationId: targetApplication.id }
  const formKey = editing ? editing.id || editing.applicationId || 'new' : null
  const applicationId = formSelection?.key === formKey ? formSelection.applicationId : Number(editing?.applicationId || 0)
  const pending = editing && !editing.id ? pendingCreates.get(applicationId) : null
  const formApplications = targetApplication
    ? [targetApplication, ...applications.filter(application => application.id !== targetApplication.id)]
    : applications

  const load = useCallback(async (context, selectionCurrent = () => true) => {
    const valid = () => isCurrentSession(context) && selectionCurrent()
    if (!valid()) return false
    setLoading(true); setError(''); setToast(null)
    try {
      const company = await recruiterApi.company()
      assertSessionContext(context)
      if (!valid()) return false
      const simulation = company.demoRecruitment === true
      const allowed = company.status === 'ACTIVE' && (company.verificationStatus === 'VERIFIED' || simulation)
      setDemoRecruitment(simulation)
      setCanManageInterviews(allowed)
      if (!allowed) { setItems([]); setApplications([]); return true }
      const [interviews, managed] = await Promise.all([recruiterInterviewsApi.list({ limit: 50, status: status || undefined }), recruiterApi.applications({ limit: 50 })])
      assertSessionContext(context)
      if (!valid()) return false
      setItems(interviews.items || [])
      setApplications((managed.items || []).filter((item) => !isTerminalApplicationStatus(item.status)))
      if (id) {
        const detail = await recruiterInterviewsApi.get(id)
        assertSessionContext(context)
        if (!valid()) return false
        setSelected(detail)
      }
      return true
    } catch (requestError) {
      if (valid() && requestError.code !== 'STALE_SESSION') setError(requestError.message)
      return false
    }
    finally { if (valid()) setLoading(false) }
  }, [id, status])
  useEffect(() => {
    const timer = window.setTimeout(() => load(sessionContext), 0)
    return () => window.clearTimeout(timer)
  }, [load, sessionContext])

  useLayoutEffect(() => {
    formScope.current = {}
    if (formFlight.current) {
      formFlight.current = null
      savingRef.current = false
      setSaving(false)
      setLoading(false)
    }
    return () => { formScope.current = null }
  }, [sessionContext, id, prefillId, formKey, applicationId])

  function clearPrefill() {
    if (prefillId === null) return
    const next = new URLSearchParams(searchParams)
    next.delete('applicationId')
    setSearchParams(next, { replace: true })
  }

  function closeForm() {
    setManualEditing(null)
    setFormError(null)
    setFormSelection(null)
    clearPrefill()
  }

  async function inFormFlight(task) {
    if (!formScope.current || savingRef.current || !isCurrentSession(sessionContext)) return
    const context = captureSessionContext()
    const scope = formScope.current
    const flight = { context, scope }
    const current = () => formScope.current === scope && formFlight.current === flight && isCurrentSession(context)
    formFlight.current = flight
    savingRef.current = true
    setSaving(true)
    setFormError(null)
    setToast(null)
    try {
      await task(context, current)
    } finally {
      if (formFlight.current === flight && isCurrentSession(context)) {
        formFlight.current = null
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  function retain(application, record) {
    setPendingCreates(previous => {
      const next = new Map(previous)
      if (record) next.set(application, record)
      else next.delete(application)
      return next
    })
  }

  function pickApplication(value) {
    const next = Number(value)
    if (next !== applicationId) formScope.current = null
    setFormSelection({ key: formKey, applicationId: next })
    setFormError(null)
  }

  function save(payload, previous) {
    if (payload.applicationId !== applicationId || (!editing.id && pending && !previous)) return
    return inFormFlight(async (context, current) => {
      let intent
      try {
        if (!editing.id) {
          intent = previous?.intent ?? Object.freeze({
            context,
            payload: Object.freeze({ ...payload, requestKey: newRequestKey() })
          })
          if (intent.context !== context) return
          retain(applicationId, { intent, state: 'unknown' })
        }
        const data = editing.id
          ? await recruiterInterviewsApi.update(editing.id, { ...payload, expectedVersion: editing.version })
          : await recruiterInterviewsApi.create(intent.payload, intent.context)
        if (!current()) return
        const reloaded = await load(context, current)
        if (!current()) return
        if (intent) retain(applicationId, null)
        closeForm()
        setSelected(data)
        if (reloaded) setToast({ type: 'success', message: editing.id ? 'Đã cập nhật lịch phỏng vấn.' : 'Đã tạo lịch phỏng vấn.' })
      } catch (requestError) {
        if (!current() || requestError.code === 'STALE_SESSION') return
        const { code, status: responseStatus } = requestError
        if (intent) {
          if (responseStatus === 409 && (code === replayCode || code === keyConflictCode)) {
            retain(applicationId, { intent, state: 'conflict', interviewId: requestError.details?.interviewId })
            return
          }
          if (retryCreateCodes.has(code) || responseStatus === 429 ||
            (previous && [401, 403, 404].includes(responseStatus))) {
            setFormError({ message: requestError.message })
            return
          }
          retain(applicationId, null)
        }
        if (code === applicationErrorCodes.NOTE_REQUIRED) {
          setFormError({ field: 'transitionReason', message: 'Vui lòng nhập lý do đưa hồ sơ trở lại phỏng vấn.' })
        } else if ([applicationErrorCodes.STATUS_STALE, 'APPLICATION_STATUS_VERSION_REQUIRED', 'APPLICATION_HISTORY_UNAVAILABLE',
          applicationErrorCodes.TERMINAL, applicationErrorCodes.TRANSITION_NOT_ALLOWED].includes(code)) {
          const reloaded = await load(context, current)
          if (current()) {
            closeForm()
            if (reloaded) setToast({ type: 'error', message: requestError.message })
          }
        } else if (code === applicationErrorCodes.INTERVIEW_CONFLICT) {
          setFormError({ message: 'Hồ sơ đã có lịch phỏng vấn đang hoạt động. Vui lòng xử lý lịch hiện có trước.' })
        } else {
          setFormError({ message: requestError.message })
        }
      }
    })
  }

  function checkExisting() {
    if (!pending?.interviewId || pending.intent.context !== sessionContext) return
    return inFormFlight(async (context, current) => {
      try {
        const data = await recruiterInterviewsApi.reconcile(pending.interviewId, applicationId, context)
        if (current()) retain(applicationId, { ...pending, state: 'checked', detail: data })
      } catch (error) {
        if (current() && error.code !== 'STALE_SESSION') setFormError({ message: 'Chưa thể xác nhận lịch hiện tại. Vui lòng kiểm tra lại quyền truy cập hoặc thử lại.' })
      }
    })
  }

  async function cancel(note, dialog) {
    if (savingRef.current || !isCurrentSession(sessionContext)) return
    const context = captureSessionContext()
    savingRef.current = true
    const detailClose = formOpener?.closest('dialog')?.querySelector('.ui-icon-button')
    setSaving(true)
    setToast(null)
    try {
      const updated = await recruiterInterviewsApi.cancel(selected.id, selected.version, note)
      assertSessionContext(context)
      dialog.addEventListener('close', () => {
        if (isCurrentSession(context) && detailClose?.isConnected) detailClose.focus()
      }, { once: true })
      setSelected(updated)
      setCancelOpen(false)
      const [reloaded] = await Promise.all([load(context), refreshNotifications({ silent: true })])
      if (reloaded && isCurrentSession(context)) setToast({ type: 'success', message: 'Đã hủy lịch phỏng vấn.' })
    } catch (requestError) {
      if (!isCurrentSession(context) || requestError.code === 'STALE_SESSION') return
      setCancelOpen(false)
      if (await load(context) && isCurrentSession(context)) setToast({ type: 'error', message: requestError.message })
    } finally {
      if (isCurrentSession(context)) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  function openCreate(event) {
    setDetailOpener(event.currentTarget)
    setFormOpener(event.currentTarget)
    setFormError(null)
    setFormSelection(null)
    clearPrefill()
    setManualEditing({})
  }

  function openEdit(event) {
    setFormOpener(event.currentTarget)
    setFormError(null)
    setManualEditing(selected)
  }

  const applicationHref = canManageInterviews && selected?.applicationId
    ? `/recruiter?section=applications&applicationId=${selected.applicationId}`
    : undefined

  return <AppShell user={session.user} logout={logout}>
    <main className="interviews-page recruiter-interviews">
      <header className="interviews-header">
        <div>
          <Link className="recruiter-interview-back" to="/recruiter"><span aria-hidden="true">←</span> Trung tâm tuyển dụng</Link>
          <h1>Quản lý lịch phỏng vấn</h1>
          <p>Đặt lịch, theo dõi phản hồi và quản lý nhiều vòng cho từng hồ sơ.</p>
        </div>
        <div className="interview-header-actions">
          <Button variant="secondary" aria-disabled={loading} onClick={() => { if (!loading) load(sessionContext) }}>Làm mới</Button>
          {canManageInterviews && <Button onClick={openCreate}>Đặt lịch</Button>}
        </div>
      </header>
      {demoRecruitment && <p className="board-message">Lịch phỏng vấn trình diễn</p>}
      {canManageInterviews === false && <div className="interview-error" role="status"><span>Doanh nghiệp cần được xác minh và đang hoạt động trước khi đặt lịch phỏng vấn.</span><Link to="/recruiter?section=company">Xem hồ sơ doanh nghiệp</Link></div>}
      {prefill.loading && <p role="status">Đang tải hồ sơ để đặt lịch…</p>}
      {(prefill.description || prefillTerminal) && <div className="interview-error">
        <ErrorState title="Chưa thể mở form đặt lịch" description={prefill.description || 'Hồ sơ đã kết thúc nên không thể đặt lịch.'} onRetry={prefill.canRetry ? () => prefill.retry() : undefined} />
        <Button variant="outline" onClick={closeForm}>Bỏ chọn hồ sơ</Button>
      </div>}
      <div className="interview-filters">
        <Input label="Trạng thái" as="select" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Tất cả trạng thái</option>
          {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Input>
      </div>
      {loading ? <div className="interview-grid" role="progressbar" aria-label="Đang tải lịch phỏng vấn">
        {[0, 1].map(index => <div className="interview-card" key={index} aria-hidden="true">
          <Skeleton width={100} height={26} /><Skeleton width="62%" height={24} />
          <Skeleton width="80%" /><Skeleton width="45%" /><Skeleton width={112} height={44} />
        </div>)}
      </div> : error ? <ErrorState title="Chưa tải được lịch phỏng vấn" description={error} onRetry={() => load(sessionContext)} /> : canManageInterviews && (
        items.length ? <div className="interview-grid">
          {items.map(item => <article className="interview-card" key={item.id}>
            <div><span className={`interview-status ${item.status.toLowerCase()}`}>{labels[item.status]}</span><small>Vòng {item.round}</small></div>
            <h3>{item.application.candidate.user.fullName}</h3>
            <p>{item.application.job.title}</p>
            <time dateTime={item.scheduledStart}>{displayTime(item.scheduledStart, item.timezone)}</time>
            <Button variant="secondary" onClick={(event) => { setDetailOpener(event.currentTarget); setSelected(item) }}>Xem chi tiết</Button>
          </article>)}
        </div> : <div className="interview-empty"><EmptyState title={status ? 'Không có lịch theo trạng thái đã chọn' : 'Chưa có lịch phỏng vấn'}
          description={status ? 'Chọn trạng thái khác hoặc xem tất cả lịch.' : 'Chọn “Đặt lịch” để bắt đầu.'} /></div>
      )}
    </main>
    {selected && <Modal open title="Chi tiết lịch phỏng vấn" className="recruiter-interview-modal" cycleTab returnFocusTo={detailOpener} onClose={() => { if (!savingRef.current) setSelected(null) }}>
      <InterviewDetail interview={selected} applicationHref={applicationHref} onEdit={openEdit}
        onCancel={(event) => { setFormOpener(event.currentTarget); setCancelOpen(true) }} />
    </Modal>}
    {editing && <Modal open title={editing.id ? 'Đổi lịch phỏng vấn' : 'Đặt lịch phỏng vấn'} className="recruiter-interview-modal" cycleTab returnFocusTo={prefillId === null ? formOpener : undefined}
      onClose={() => { if (!savingRef.current) closeForm() }}>
      <InterviewForm key={formKey} applications={formApplications} initial={editing} applicationId={applicationId}
        onApplicationChange={pickApplication} saving={saving} error={formError} onClearError={() => setFormError(null)} onSubmit={save}
        demoRecruitment={demoRecruitment} pending={pending} onRetry={() => save(pending.intent.payload, pending)} onCheck={checkExisting}
        onNewIntent={() => { if (!savingRef.current) { retain(applicationId, null); setFormError(null) } }} />
    </Modal>}
    {cancelOpen && <Modal open title="Hủy lịch phỏng vấn?" className="recruiter-interview-modal" cycleTab returnFocusTo={formOpener}
      onClose={() => { if (!savingRef.current) setCancelOpen(false) }}>
      <form className="interview-form" onSubmit={(event) => {
        event.preventDefault()
        cancel(new FormData(event.currentTarget).get('note'), event.currentTarget.closest('dialog'))
      }}>
        <p>Người được mời sẽ nhận được thông báo hủy lịch.</p>
        {!demoRecruitment && <Input as="textarea" label="Lý do" name="note" maxLength={5000} />}
        <div className="ui-confirm-actions">
          <Button variant="outline" autoFocus disabled={saving} onClick={() => setCancelOpen(false)}>Quay lại</Button>
          <Button variant="danger" type="submit" disabled={saving}>{saving ? 'Đang xử lý…' : 'Xác nhận hủy'}</Button>
        </div>
      </form>
    </Modal>}
    <Toast message={toast?.message} type={toast?.type} onClose={() => setToast(null)} />
  </AppShell>
}

function InterviewForm({ applications, initial = {}, applicationId, onApplicationChange, saving, error, onClearError, onSubmit,
  pending, onRetry, onCheck, onNewIntent, demoRecruitment }) {
  const [selectedMode, setMode] = useState(initial.mode || 'ONLINE')
  const mode = demoRecruitment ? 'ONSITE' : selectedMode
  const [transitionReason, setTransitionReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const timezoneLabelId = useId()
  const isEditing = Boolean(initial.id)
  const timezone = isEditing ? initial.timezone : browserTimezone
  const formatter = isEditing ? interviewTimeFormatter(timezone) : null
  const invalidEditTimezone = isEditing && !formatter
  const selectedApplication = applications.find((item) => item.id === applicationId)
  const requiresReason = !demoRecruitment && !initial.id && selectedApplication?.status === 'OFFERED'
  const reasonInvalid = requiresReason && !transitionReason.trim()
  const reasonError = error?.field === 'transitionReason'
    ? error.message
    : reasonTouched && reasonInvalid ? 'Vui lòng nhập lý do đưa hồ sơ trở lại phỏng vấn.' : ''

  function clearField(event) {
    const { name } = event.target
    if (fieldErrors[name] || (name === 'start' && fieldErrors.end)) {
      setFieldErrors(current => ({ ...current, [name]: undefined, ...(name === 'start' ? { end: undefined } : {}) }))
    }
  }

  function submit(event) {
    event.preventDefault()
    if (saving || pending || invalidEditTimezone) return
    const target = event.currentTarget
    const nativeErrors = validateForm(target, {
      applicationId: 'Vui lòng chọn hồ sơ ứng tuyển.',
      start: 'Vui lòng nhập thời gian bắt đầu.',
      end: 'Vui lòng nhập thời gian kết thúc.',
      meetingUrl: 'Vui lòng nhập liên kết họp HTTPS.',
      location: 'Vui lòng nhập địa chỉ phỏng vấn.',
      transitionReason: 'Vui lòng nhập lý do đưa hồ sơ trở lại phỏng vấn.'
    })
    if (Object.keys(nativeErrors).length) {
      if (target.elements.meetingUrl?.validity.typeMismatch) nativeErrors.meetingUrl = 'Vui lòng nhập liên kết họp HTTPS hợp lệ.'
      setFieldErrors(nativeErrors)
      return
    }

    const form = new FormData(target)
    const startValue = form.get('start')
    const endValue = form.get('end')
    const { date: start, error: startError } = isEditing
      ? resolveInterviewInput(formatter, startValue, initial.scheduledStart)
      : { date: new Date(startValue) }
    const { date: end, error: endError } = isEditing
      ? resolveInterviewInput(formatter, endValue, initial.scheduledEnd)
      : { date: new Date(endValue) }
    const errors = {}
    if (!isEditing && selectedApplication?.statusVersion === null) errors.applicationId = 'Hãy tải lại hồ sơ trước khi đặt lịch.'
    if (reasonInvalid) errors.transitionReason = 'Vui lòng nhập lý do đưa hồ sơ trở lại phỏng vấn.'
    if (!Number.isFinite(start?.getTime())) errors.start = interviewTimeErrors[startError || 'invalid']
    else if (!isFutureInterviewTime(start)) errors.start = 'Thời gian bắt đầu phải ở trong tương lai.'
    if (!Number.isFinite(end?.getTime())) errors.end = interviewTimeErrors[endError || 'invalid']
    else if (end <= start) errors.end = 'Thời gian kết thúc phải sau thời gian bắt đầu.'
    if (mode === 'ONLINE' && !isSafeMeetingUrl(form.get('meetingUrl'))) errors.meetingUrl = 'Dùng liên kết HTTPS không chứa tên người dùng hoặc mật khẩu.'
    if (!demoRecruitment && mode === 'ONSITE' && !form.get('location').trim()) errors.location = 'Vui lòng nhập địa chỉ phỏng vấn.'
    setFieldErrors(errors)
    const firstError = Object.keys(errors)[0]
    if (firstError) {
      target.elements.namedItem(firstError)?.focus()
      return
    }
    onSubmit({
      applicationId,
      ...(!isEditing && { expectedApplicationStatusVersion: selectedApplication?.statusVersion }),
      scheduledStart: start.toISOString(),
      scheduledEnd: end.toISOString(),
      timezone,
      mode,
      meetingUrl: mode === 'ONLINE' ? form.get('meetingUrl') : undefined,
      location: demoRecruitment ? 'Phòng phỏng vấn mô phỏng · Job Connect' : mode === 'ONSITE' ? form.get('location') : undefined,
      candidateInstructions: form.get('candidateInstructions') || undefined,
      recruiterNote: form.get('recruiterNote') || undefined,
      transitionReason: requiresReason ? transitionReason.trim() : undefined
    })
  }

  return <form className="interview-form" method="post" noValidate onSubmit={submit} onChange={clearField} aria-busy={saving}>
    {error?.message && (!requiresReason || error.field !== 'transitionReason') && <p className="ui-field-error" role="alert">{error.message}</p>}
    <Input as="select" label="Hồ sơ ứng tuyển" name="applicationId" required disabled={Boolean(initial.id)} error={fieldErrors.applicationId} value={applicationId || ''}
      onChange={(event) => { onApplicationChange(event.target.value); setTransitionReason(''); setReasonTouched(false) }}>
      <option value="">Chọn hồ sơ ứng tuyển</option>
      {initial.id && !selectedApplication && initial.application && <option value={applicationId}>{initial.application.candidate.user.fullName} · {initial.application.job.title}</option>}
      {applications.map(item => <option key={item.id} value={item.id}>{item.candidate.user.fullName} · {item.job.title}</option>)}
    </Input>
    {requiresReason && <Input as="textarea" label="Lý do đưa hồ sơ trở lại phỏng vấn" name="transitionReason" required maxLength={2000} rows={4}
      value={transitionReason} error={reasonError || fieldErrors.transitionReason} hint={`${transitionReason.length}/2000 ký tự`}
      onBlur={() => setReasonTouched(true)} onChange={(event) => { setTransitionReason(event.target.value); setReasonTouched(false); onClearError() }} />}
    <div>
      {isEditing && (invalidEditTimezone
        ? <p className="ui-field-error" id={timezoneLabelId} role="alert">Múi giờ đã lưu không hợp lệ. Chưa thể đổi lịch phỏng vấn.</p>
        : <p className="ui-field-hint" id={timezoneLabelId}>Múi giờ của lịch: {displayInterviewTimezone(timezone)}</p>)}
      <div className="interview-form-grid">
        <Input label="Bắt đầu" name="start" type="datetime-local" required disabled={invalidEditTimezone} error={fieldErrors.start}
          aria-describedby={isEditing ? timezoneLabelId : undefined} defaultValue={interviewInputTime(formatter, initial.scheduledStart)} />
        <Input label="Kết thúc" name="end" type="datetime-local" required disabled={invalidEditTimezone} error={fieldErrors.end}
          aria-describedby={isEditing ? timezoneLabelId : undefined} defaultValue={interviewInputTime(formatter, initial.scheduledEnd)} />
      </div>
    </div>
    {demoRecruitment ? <p>Địa điểm: Phòng phỏng vấn mô phỏng · Job Connect</p> : <>
    <fieldset><legend>Hình thức</legend>
      <label><input type="radio" name="mode" checked={mode === 'ONLINE'} onChange={() => setMode('ONLINE')} /> Trực tuyến</label>
      <label><input type="radio" name="mode" checked={mode === 'ONSITE'} onChange={() => setMode('ONSITE')} /> Tại địa điểm</label>
    </fieldset>
    {mode === 'ONLINE'
      ? <Input key="online" label="Liên kết họp (HTTPS)" name="meetingUrl" type="url" required maxLength={1000} error={fieldErrors.meetingUrl} defaultValue={initial.meetingUrl || ''} placeholder="https://meet.example/..." />
      : <Input key="onsite" label="Địa điểm" name="location" required maxLength={500} error={fieldErrors.location} defaultValue={initial.location || ''} placeholder="Nhập địa chỉ phỏng vấn" />}
    <Input as="textarea" label="Hướng dẫn cho người tham gia" name="candidateInstructions" maxLength={5000} defaultValue={initial.candidateInstructions || ''} />
    <Input as="textarea" label="Ghi chú nội bộ" name="recruiterNote" maxLength={5000} defaultValue={initial.recruiterNote || ''} />
    </>}
    {pending && !saving && <div>
      <p role="status">{pending.state === 'checked'
        ? `Đã tìm thấy lịch vòng ${pending.detail.round}. Lịch hiện tại có thể đã thay đổi kể từ lần gửi trước.`
        : pending.interviewId ? 'Đã có lịch gắn với lần gửi này. Hãy kiểm tra lịch hiện tại.'
          : 'Lần gửi trước chưa được xác nhận. Chỉ bắt đầu lần mới nếu bạn muốn đặt một lịch khác.'}</p>
      <div className="ui-confirm-actions">
        {pending.state === 'unknown' && <Button type="button" variant="outline" onClick={onRetry}>Thử lại lần gửi trước</Button>}
        {pending.interviewId && pending.state !== 'checked' && <Button type="button" variant="outline" onClick={onCheck}>Kiểm tra lịch đã tồn tại</Button>}
        {pending.state === 'checked' && <Link to={`/recruiter/interviews/${pending.detail.id}`}>Xem lịch hiện tại</Link>}
        <Button type="button" variant="outline" onClick={onNewIntent}>Xác nhận bắt đầu lần đặt lịch mới</Button>
      </div>
    </div>}
    <div className="ui-confirm-actions"><Button type="submit" disabled={saving || Boolean(pending) || reasonInvalid || invalidEditTimezone}>{saving ? 'Đang lưu…' : 'Lưu lịch phỏng vấn'}</Button></div>
  </form>
}
