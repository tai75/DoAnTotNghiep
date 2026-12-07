import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { Button, EmptyState, ErrorState, Modal, Toast } from '../components/ui'
import { useAuth } from '../context/auth'
import { useNotifications } from '../context/notifications'
import { candidateInterviewsApi, isCurrentSession } from '../services/api'
import { displayInterviewTime as displayTime, displayInterviewTimezone, isSafeMeetingUrl, finalInterviewStatuses as finalStatuses, interviewStatusLabels as labels } from '../utils/interviewUi'
import './interviews.css'

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh'

export default function CandidateInterviewsPage() {
  const { session, logout } = useAuth()
  const { id } = useParams()
  const { key } = useLocation()
  return <AppShell user={session.user} logout={logout}>
    <InterviewWorkspace key={`${id ?? ''}:${key}`} initialId={id} context={session.context} />
  </AppShell>
}

function InterviewWorkspace({ initialId, context }) {
  const [items, setItems] = useState([])
  const [selectedId, setSelectedId] = useState(initialId ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now] = useState(() => Date.now())
  const listRead = useRef(null)
  const active = useRef(false)

  const load = useCallback(async () => {
    if (!active.current || !isCurrentSession(context)) return
    listRead.current?.abort()
    const controller = new AbortController()
    listRead.current = controller
    const current = () => active.current && listRead.current === controller &&
      !controller.signal.aborted && isCurrentSession(context)
    setLoading(true)
    setError('')
    try {
      const result = await candidateInterviewsApi.list({ limit: 50, sort: 'asc' }, controller.signal)
      if (current()) setItems(result.items || [])
    } catch (requestError) {
      if (current()) setError(requestError.message)
    } finally {
      if (current()) setLoading(false)
    }
  }, [context])
  useLayoutEffect(() => {
    active.current = true
    const timer = window.setTimeout(load, 0)
    return () => {
      active.current = false
      window.clearTimeout(timer)
      listRead.current?.abort()
    }
  }, [load])

  const upcoming = useMemo(() => items.filter((item) => !finalStatuses.has(item.status) && new Date(item.scheduledEnd).getTime() >= now), [items, now])
  const history = useMemo(() => items.filter((item) => finalStatuses.has(item.status) || new Date(item.scheduledEnd).getTime() < now), [items, now])

  return <><main className="interviews-page candidate-interviews">
    <header className="interviews-header"><div><h1>Lịch phỏng vấn</h1><p>Xác nhận tham gia hoặc đề xuất thời gian khác. Xác nhận lịch không đồng nghĩa với chấp nhận offer.</p></div></header>
    {error && <ErrorState title="Chưa tải được lịch phỏng vấn" description={error} onRetry={load} />}
    {loading ? <div className="interview-grid" role="progressbar" aria-label="Đang tải lịch phỏng vấn"><i className="interview-skeleton" /><i className="interview-skeleton" /></div> : (!error || items.length > 0) && <>
      <InterviewGroup title={`Sắp tới (${upcoming.length})`} items={upcoming} onOpen={item => setSelectedId(item.id)} />
      <InterviewGroup title={`Lịch sử (${history.length})`} items={history} onOpen={item => setSelectedId(item.id)} />
    </>}
  </main>
  {selectedId !== null && <InterviewSelection key={selectedId} id={selectedId} context={context}
    onClose={() => setSelectedId(null)} reloadList={load} />}</>
}

function InterviewSelection({ id, context, onClose, reloadList }) {
  const { refresh: refreshNotifications } = useNotifications()
  const [detail, setDetail] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState(null)
  const detailRead = useRef(null)
  const active = useRef(false)
  const inFlight = useRef(null)

  const load = useCallback(async () => {
    if (!active.current || !isCurrentSession(context)) return
    detailRead.current?.abort()
    const controller = new AbortController()
    detailRead.current = controller
    const current = () => active.current && detailRead.current === controller &&
      !controller.signal.aborted && isCurrentSession(context)
    setLoading(true)
    setError('')
    try {
      const result = await candidateInterviewsApi.get(id, controller.signal)
      if (!current()) return
      if (result?.id !== Number(id)) throw new Error('Không thể xác nhận chi tiết lịch phỏng vấn.')
      setDetail(result)
    } catch (requestError) {
      if (current()) {
        setDetail(null)
        setError(requestError.message)
      }
    } finally {
      if (current()) setLoading(false)
    }
  }, [context, id])

  useLayoutEffect(() => {
    active.current = true
    const timer = window.setTimeout(load, 0)
    return () => {
      active.current = false
      window.clearTimeout(timer)
      detailRead.current?.abort()
    }
  }, [load])

  function openAction(action) {
    if (active.current && detail && !loading && !inFlight.current && isCurrentSession(context)) {
      setDialog({ action, id: detail.id, version: detail.version })
    }
  }

  async function run(intent, payload) {
    if (!intent || !active.current || !isCurrentSession(context) || inFlight.current || intent.id !== Number(id)) return
    inFlight.current = intent
    const current = () => active.current && inFlight.current === intent && isCurrentSession(context)
    setSaving(true)
    setToast(null)
    try {
      let updated
      if (intent.action === 'confirm') updated = await candidateInterviewsApi.confirm(intent.id, intent.version, payload.note)
      if (intent.action === 'decline') updated = await candidateInterviewsApi.decline(intent.id, intent.version, payload.note)
      if (intent.action === 'reschedule') updated = await candidateInterviewsApi.requestReschedule(intent.id, { expectedVersion: intent.version, proposedStart: new Date(payload.start).toISOString(), proposedEnd: new Date(payload.end).toISOString(), timezone, note: payload.note || undefined })
      if (!current()) return
      if (updated?.id !== intent.id) throw new Error('Không thể xác nhận phản hồi lịch phỏng vấn.')
      setDetail(updated)
      setDialog(null)
      setToast({ type: 'success', message: 'Phản hồi lịch phỏng vấn đã được lưu.' })
      await Promise.all([load(), reloadList(), refreshNotifications({ silent: true })])
    } catch (requestError) {
      if (!current() || requestError.code === 'STALE_SESSION') return
      setDialog(null)
      setToast({ type: 'error', message: requestError.status === 409 ? 'Lịch đã thay đổi. Dữ liệu mới nhất đang được tải lại.' : requestError.message })
      await Promise.all([load(), reloadList()])
    } finally {
      if (current()) {
        inFlight.current = null
        setSaving(false)
      }
    }
  }

  const action = dialog?.action
  return <><Modal open={!dialog} title="Chi tiết lịch phỏng vấn" onClose={onClose}>
    {toast?.type === 'error' && <p className="interview-error" role="alert">{toast.message}</p>}
    {loading ? <p role="status">Đang tải lịch phỏng vấn…</p> : error
      ? <ErrorState title="Chưa tải được lịch phỏng vấn" description={error} onRetry={load} />
      : detail && <InterviewDetail interview={detail} candidate onAction={openAction} />}
  </Modal>
  <Modal open={Boolean(dialog)} title={action === 'reschedule' ? 'Đề xuất đổi lịch' : action === 'decline' ? 'Từ chối lịch phỏng vấn' : 'Xác nhận tham gia'} onClose={() => !inFlight.current && setDialog(null)}>
    {dialog && <ResponseForm simulation={detail?.isDemoInterview} submitting={saving} withSchedule={action === 'reschedule'}
      submitLabel={action === 'reschedule' ? undefined : action === 'decline' ? 'Xác nhận từ chối' : 'Xác nhận tham gia'}
      onSubmit={payload => run(dialog, payload)} />}
  </Modal>
  <Toast message={toast?.type === 'success' ? toast.message : null} type="success" onClose={() => setToast(null)} /></>
}

function InterviewGroup({ title, items, onOpen }) {
  return <section className="interview-section"><h2>{title}</h2>{items.length ? <div className="interview-grid">{items.map((item) => <article className="interview-card" key={item.id}><div><span className={`interview-status ${item.status.toLowerCase()}`}>{labels[item.status]}</span><small>Vòng {item.round}</small></div><h3>{item.application.job.title}</h3><p>{item.application.job.company.name}</p><time>{displayTime(item.scheduledStart, item.timezone)}</time><Button variant="secondary" onClick={() => onOpen(item)}>Xem chi tiết</Button></article>)}</div> : <div className="interview-empty"><EmptyState title="Chưa có lịch phỏng vấn trong mục này." /></div>}</section>
}

function InterviewDetail({ interview, candidate, onAction, onEdit, onCancel, applicationHref }) {
  const canRespond = ['PENDING_RESPONSE', 'CONFIRMED'].includes(interview.status)
  const { application } = interview
  const applicant = application.candidate?.user?.fullName
  return <div className="interview-detail">
    <span className={`interview-status ${interview.status.toLowerCase()}`}>{labels[interview.status]}</span>
    {interview.isDemoInterview && <p>Lịch phỏng vấn trình diễn</p>}
    <div className="interview-detail-identity">
      <h3>{application.job.title} · Vòng {interview.round}</h3>
      {candidate
        ? <Link to={`/companies/${application.job.company.id}`}>{application.job.company.name}</Link>
        : applicant && <p>Người tham gia: {applicationHref ? <Link to={applicationHref}>{applicant}</Link> : applicant}</p>}
    </div>
    <dl>
      <div><dt>Bắt đầu</dt><dd><time dateTime={interview.scheduledStart}>{displayTime(interview.scheduledStart, interview.timezone)}</time></dd></div>
      <div><dt>Kết thúc</dt><dd><time dateTime={interview.scheduledEnd}>{displayTime(interview.scheduledEnd, interview.timezone)}</time></dd></div>
      <div><dt>Múi giờ</dt><dd>{displayInterviewTimezone(interview.timezone)}</dd></div>
      <div><dt>Hình thức</dt><dd>{interview.mode === 'ONLINE' ? 'Trực tuyến' : 'Tại địa điểm'}</dd></div>
    </dl>
    {interview.mode === 'ONSITE' && <p><strong>Địa điểm:</strong> {interview.location}</p>}
    {interview.mode === 'ONLINE' && interview.status !== 'CANCELLED' && isSafeMeetingUrl(interview.meetingUrl) &&
      <a className="meeting-link" href={interview.meetingUrl} target="_blank" rel="noreferrer noopener">Mở liên kết phỏng vấn</a>}
    {interview.candidateInstructions && <div className="interview-note"><strong>Hướng dẫn</strong><p>{interview.candidateInstructions}</p></div>}{interview.proposedStart && <div className="interview-note"><strong>Thời gian đề xuất</strong><p>{displayTime(interview.proposedStart, interview.timezone)} – {displayTime(interview.proposedEnd, interview.timezone)}</p></div>}{interview.candidateResponseNote && <div className="interview-note"><strong>Phản hồi của người tham gia</strong><p>{interview.candidateResponseNote}</p></div>}
    {candidate ? (
      <div className="interview-actions interview-candidate-actions" role="group" aria-label="Thao tác lịch phỏng vấn">
        {!interview.isDemoInterview && <Link className="ui-button ui-button-outline" to="/messages">Tin nhắn tuyển dụng</Link>}
        {interview.status === 'PENDING_RESPONSE' && <Button variant="primary" onClick={() => onAction('confirm')}>Xác nhận tham gia</Button>}
        {canRespond && <Button variant="outline" onClick={() => onAction('reschedule')}>Đề xuất đổi lịch</Button>}
        {!finalStatuses.has(interview.status) && <Button variant="danger" onClick={() => onAction('decline')}>Từ chối</Button>}
      </div>
    ) : (
      <div className="interview-actions">
        {onEdit && ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(interview.status) && <button type="button" className="primary-button" onClick={onEdit}>Đổi lịch</button>}
        {onCancel && ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(interview.status) && <button type="button" className="danger-button" onClick={onCancel}>Hủy lịch</button>}
      </div>
    )}
  </div>
}

function ResponseForm({ simulation = false, withSchedule = false, submitting, submitLabel = 'Gửi đề xuất', onSubmit }) {
  return <form className="interview-form" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); onSubmit({ start: form.get('start'), end: form.get('end'), note: form.get('note') }) }}>{withSchedule && <div className="interview-form-grid"><label>Thời gian bắt đầu<input name="start" type="datetime-local" required /></label><label>Thời gian kết thúc<input name="end" type="datetime-local" required /></label></div>}{!simulation && <label>Ghi chú<textarea name="note" maxLength="5000" placeholder="Thông tin bổ sung (không bắt buộc)" /></label>}<button className="primary-button" disabled={submitting}>{submitting ? 'Đang xử lý…' : submitLabel}</button></form>
}

export { InterviewDetail, ResponseForm }
