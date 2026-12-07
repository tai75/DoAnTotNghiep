import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { DndContext, useDraggable, useDroppable } from '@dnd-kit/core'
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Text, Tooltip, XAxis, YAxis } from 'recharts'
import { assertSessionContext, captureSessionContext, isCurrentSession, recruiterApi, recruiterInterviewsApi } from '../services/api'
import { useAuth } from '../context/auth'
import AppShell from '../components/AppShell'
import { Badge, Button, EmptyState, ErrorState, Input, Modal, Skeleton } from '../components/ui'
import JobWizardStepTwo from '../components/JobWizardStepTwo'
import { categorySubmitMessage, formatJobCategory, useJobCategories } from '../hooks/useJobCategories'
import { RecruiterJobsList, SuggestedCandidates } from '../components/RecruiterJobsList'
import RecruiterCompanyPanel from '../components/RecruiterCompanyPanel'
import { readApplicationId, useRecruiterApplication } from '../hooks/useRecruiterApplication'
import { mergeRecruiterApplication } from '../utils/mergeRecruiterApplication'
import { normalizeCompanyWebsite } from '../utils/companyWebsite'
import formatSalary from '../utils/formatJobSalary'
import { formatMatchNumber } from '../utils/matchPresentation'
import { validateJobStepTwo } from '../utils/jobWizardFields'
import { formatJobExperience, parseJobExperienceInput } from '../utils/jobExperience'
import { deleteJobEditDraft, readJobEditDraft, saveJobEditDraft } from '../utils/jobEditDraftMemory'
import {
  applicationStatusLabels,
  applicationTransitionType,
  applicationTransitionTypes,
  canRecruiterTransition,
  isReapplyHistoryEvent,
  isTerminalApplicationStatus,
  recruiterStatusOptions,
  usesInterviewWorkflow
} from '../utils/applicationStatus'
import '../recruiter.css'
import './recruiter-dashboard.css'

const jobStatuses = { DRAFT: 'Nháp', PENDING: 'Chờ duyệt', PUBLISHED: 'Đang đăng', CLOSED: 'Đã đóng', REJECTED: 'Bị từ chối' }
const applicationStatuses = applicationStatusLabels
const employmentLabels = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }
const applicationChartColors = {
  APPLIED: 'var(--color-primary)',
  REVIEWING: 'var(--color-primary-strong)',
  SHORTLISTED: 'var(--color-accent-blue)',
  INTERVIEWING: 'var(--color-warning)',
  OFFERED: 'var(--color-secondary)',
  ACCEPTED: 'var(--color-success)',
  REJECTED: 'var(--color-danger)',
  WITHDRAWN: 'var(--color-muted)'
}
const ASSET_URL = (import.meta.env.VITE_ASSET_URL || '').replace(/\/$/, '')

const applicationErrorCodes = Object.freeze({
  STATUS_STALE: 'APPLICATION_STATUS_STALE',
  TERMINAL: 'APPLICATION_TERMINAL',
  TRANSITION_NOT_ALLOWED: 'APPLICATION_TRANSITION_NOT_ALLOWED',
  INTERVIEW_CONFLICT: 'APPLICATION_INTERVIEW_CONFLICT',
  NOTE_REQUIRED: 'APPLICATION_TRANSITION_NOTE_REQUIRED'
})
const interviewConflictMessage = 'Hồ sơ còn lịch phỏng vấn đang hoạt động. Mở Quản lý lịch phỏng vấn để xử lý lịch trước.'

const suggestedQuestions = [
  { type: 'NUMBER', question: 'Bạn có bao nhiêu năm kinh nghiệm liên quan?', idealAnswer: '' },
  { type: 'TEXT', question: 'Bạn đã hoàn thành bậc học nào?', idealAnswer: '' },
  { type: 'YES_NO', question: 'Bạn có thể bắt đầu làm việc trong thời gian sớm nhất không?', idealAnswer: 'true' },
  { type: 'TEXT', question: 'Bạn có sử dụng được ngoại ngữ cần thiết cho công việc không?', idealAnswer: '' }
]

function applicationIdentity(application) {
  return {
    candidateName: application?.candidate?.user?.fullName?.trim() || 'Người tìm việc',
    jobTitle: application?.job?.title?.trim() || 'Vị trí ứng tuyển'
  }
}

function LockIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
}

function WarningIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 3 2.8 20h18.4L12 3Z" /><path d="M12 9v5M12 17.5v.5" /></svg>
}

function useRecruiterApplicationTransitions({ navigate, onError, onReload, onStart, onUpdated }) {
  const [pending, setPending] = useState(null)
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  function closeDialog() {
    if (submittingRef.current) return
    if (pending?.type === applicationTransitionTypes.CORRECTION && reason.trim() && !window.confirm('Bỏ lý do điều chỉnh chưa lưu?')) return
    setPending(null)
    setReason('')
    setReasonTouched(false)
    setDialogError('')
  }

  async function submitTransition(application, targetStatus, note = '') {
    if (submittingRef.current) return
    onStart?.()
    submittingRef.current = true
    setSubmitting(true)
    setDialogError('')
    try {
      const updated = await recruiterApi.updateApplicationStatus(application.id, targetStatus, note.trim() || undefined,
        application.status, application.statusVersion)
      onUpdated(application.statusVersion === undefined ? updated : { ...updated, statusVersion: null }, application)
      setPending(null)
      setReason('')
      setReasonTouched(false)
      if (application.statusVersion !== undefined) await onReload(application.id)
    } catch (actionError) {
      if (actionError.code === applicationErrorCodes.NOTE_REQUIRED) {
        setReasonTouched(true)
        setDialogError('Vui lòng nhập lý do điều chỉnh trạng thái.')
      } else if ([applicationErrorCodes.STATUS_STALE, 'APPLICATION_STATUS_VERSION_REQUIRED', 'APPLICATION_HISTORY_UNAVAILABLE',
        applicationErrorCodes.TERMINAL, applicationErrorCodes.TRANSITION_NOT_ALLOWED].includes(actionError.code)) {
        await onReload(application.id)
        const message = actionError.code === applicationErrorCodes.STATUS_STALE
          ? 'Trạng thái hồ sơ đã thay đổi. Vui lòng kiểm tra lại trước khi tiếp tục.'
          : actionError.message
        if (pending?.type === applicationTransitionTypes.CORRECTION && reason.trim()) {
          setPending({ ...pending, stale: true })
          setDialogError(message)
        } else {
          setPending(null)
          onError(message)
        }
      } else if (actionError.code === applicationErrorCodes.INTERVIEW_CONFLICT) {
        setPending(null)
        onError(interviewConflictMessage)
      } else if (pending) {
        setDialogError(actionError.message)
      } else {
        onError(actionError.message)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  function requestTransition(application, targetStatus, note = '') {
    if (application.statusVersion === null) {
      onReload(application.id)
      onError('Vui lòng tải lại hồ sơ trước khi tiếp tục.')
      return
    }
    const type = applicationTransitionType(application.status, targetStatus)
    if ([applicationTransitionTypes.DENIED, applicationTransitionTypes.NO_OP].includes(type)) return
    if (usesInterviewWorkflow(application.status, targetStatus)) {
      navigate(`/recruiter/interviews?applicationId=${application.id}`)
      return
    }
    if (type === applicationTransitionTypes.CORRECTION || ['ACCEPTED', 'REJECTED'].includes(targetStatus)) {
      setPending({ application, targetStatus, type, note, opener: document.activeElement })
      setReason('')
      setReasonTouched(false)
      setDialogError('')
      return
    }
    submitTransition(application, targetStatus, note)
  }

  function confirmTransition() {
    if (!pending || pending.stale) return
    if (pending.type === applicationTransitionTypes.CORRECTION) {
      if (!reason.trim()) {
        setReasonTouched(true)
        return
      }
      submitTransition(pending.application, pending.targetStatus, reason)
      return
    }
    submitTransition(pending.application, pending.targetStatus, pending.note)
  }

  return {
    dialogProps: {
      pending,
      reason,
      reasonTouched,
      dialogError,
      submitting,
      onCancel: closeDialog,
      onConfirm: confirmTransition,
      onReasonBlur: () => setReasonTouched(true),
      onReasonChange: (value) => { setReason(value); setReasonTouched(false); setDialogError('') }
    },
    requestTransition
  }
}

function ApplicationTransitionDialogs({ pending, reason, reasonTouched, dialogError, submitting, onCancel, onConfirm, onReasonBlur, onReasonChange }) {
  const reasonId = useId()
  const reasonErrorId = useId()
  const reasonHintId = useId()
  if (!pending) return null
  const { candidateName, jobTitle } = applicationIdentity(pending.application)
  const correction = pending.type === applicationTransitionTypes.CORRECTION
  const accepted = pending.targetStatus === 'ACCEPTED'
  const reasonInvalid = !reason.trim()
  const visibleReasonError = correction && (dialogError || (reasonTouched && reasonInvalid ? 'Vui lòng nhập lý do điều chỉnh trạng thái.' : ''))
  const title = correction ? 'Điều chỉnh trạng thái hồ sơ' : accepted ? 'Xác nhận chấp nhận đề nghị' : 'Xác nhận từ chối hồ sơ'

  return <Modal open title={title} returnFocusTo={pending.opener} cycleTab dismissOnBackdrop={false} onClose={onCancel}>{correction ? <form className="application-transition-form" noValidate onSubmit={(event) => { event.preventDefault(); onConfirm() }}>
    <dl className="application-transition-context"><div><dt>Người tìm việc</dt><dd>{candidateName}</dd></div><div><dt>Vị trí ứng tuyển</dt><dd>{jobTitle}</dd></div></dl>
    <div className="application-transition-flow" aria-label={`Từ ${applicationStatuses[pending.application.status]} sang ${applicationStatuses[pending.targetStatus]}`}><span className={`status-pill ${pending.application.status.toLowerCase()}`}>{applicationStatuses[pending.application.status]}</span><span aria-hidden="true">→</span><span className={`status-pill ${pending.targetStatus.toLowerCase()}`}>{applicationStatuses[pending.targetStatus]}</span></div>
    <label className="application-transition-reason" htmlFor={reasonId}>Lý do điều chỉnh <span aria-hidden="true">*</span></label>
    <textarea id={reasonId} readOnly={submitting || pending.stale} autoFocus required maxLength="2000" rows="5" value={reason} aria-invalid={visibleReasonError ? 'true' : undefined} aria-describedby={`${reasonHintId}${visibleReasonError ? ` ${reasonErrorId}` : ''}`} onBlur={onReasonBlur} onChange={(event) => onReasonChange(event.target.value)} />
    <div className="application-transition-meta"><span id={reasonHintId} className="application-private-note"><LockIcon />Lý do được lưu nội bộ và không hiển thị cho người tìm việc.</span><span aria-live="polite">{reason.length}/2000</span></div>
    {visibleReasonError && <p id={reasonErrorId} className="ui-field-error" role="alert">{visibleReasonError}</p>}
    <div className="ui-confirm-actions"><Button variant="outline" onClick={onCancel} disabled={submitting}>Hủy</Button><Button type="submit" disabled={reasonInvalid || submitting || pending.stale}>{submitting ? 'Đang xử lý…' : 'Xác nhận điều chỉnh'}</Button></div>
  </form> : <div className="application-transition-confirm">
    <dl className="application-transition-context"><div><dt>Người tìm việc</dt><dd>{candidateName}</dd></div><div><dt>Vị trí ứng tuyển</dt><dd>{jobTitle}</dd></div><div><dt>Trạng thái hiện tại</dt><dd><span className={`status-pill ${pending.application.status.toLowerCase()}`}>{applicationStatuses[pending.application.status]}</span></dd></div></dl>
    <p>{accepted ? <>Xác nhận <strong>{candidateName}</strong> đã chấp nhận đề nghị cho vị trí <strong>{jobTitle}</strong>?</> : <>Từ chối hồ sơ của <strong>{candidateName}</strong> cho vị trí <strong>{jobTitle}</strong>?</>}</p>
    <div className="application-transition-warning" role="note"><WarningIcon /><span>{accepted ? 'Hành động không thể hoàn tác. Sau khi xác nhận, hồ sơ sẽ kết thúc và không thể chuyển lại trạng thái trước. Các lịch phỏng vấn đang hoạt động sẽ được hủy theo quy định.' : 'Hồ sơ sẽ kết thúc sau khi xác nhận. Các lịch phỏng vấn đang hoạt động sẽ bị hủy. Hãy kiểm tra đúng hồ sơ và vị trí trước khi tiếp tục.'}</span></div>
    {dialogError && <p className="ui-field-error" role="alert">{dialogError}</p>}
    <div className="ui-confirm-actions"><Button variant="outline" autoFocus onClick={onCancel} disabled={submitting}>Hủy</Button><Button variant={accepted ? 'primary' : 'danger'} onClick={onConfirm} disabled={submitting}>{submitting ? 'Đang xử lý…' : accepted ? 'Xác nhận đã chấp nhận' : 'Xác nhận từ chối'}</Button></div>
  </div>}</Modal>
}

function ApplicationContext({ application }) {
  return <dl className="application-facts">
    <div><dt>Vị trí ứng tuyển</dt><dd>{applicationIdentity(application).jobTitle}</dd></div>
    <div><dt>Trạng thái hiện tại</dt><dd><Badge className={`status-pill ${application.status.toLowerCase()}`}>{applicationStatuses[application.status]}</Badge></dd></div>
    <div><dt>Ngày nộp</dt><dd><time dateTime={application.appliedAt}>{new Date(application.appliedAt).toLocaleDateString('vi-VN')}</time></dd></div>
  </dl>
}

function ApplicationStatusEditor({ application, onRequest, submitting }) {
  const [choice, setChoice] = useState(null)
  const targetStatus = choice?.from === application.status ? choice.to : application.status
  const [note, setNote] = useState('')
  const terminal = isTerminalApplicationStatus(application.status)
  const correction = applicationTransitionType(application.status, targetStatus) === applicationTransitionTypes.CORRECTION
  function changeTarget(value) {
    setChoice({ from: application.status, to: value })
    if (usesInterviewWorkflow(application.status, value)) onRequest(application, value)
  }
  return <section className="application-status-editor">
    <h3>Cập nhật trạng thái</h3>
    {terminal && <p>Hồ sơ đã kết thúc. Trạng thái và ghi chú gửi kèm đã được khóa.</p>}
    <div className="application-editor-fields">
      <Input as="select" label="Trạng thái hồ sơ" value={targetStatus} disabled={terminal || submitting} onChange={(event) => changeTarget(event.target.value)}>
        {recruiterStatusOptions(application.status).map((value) => <option key={value} value={value}>{applicationStatuses[value]}</option>)}
      </Input>
      <Input as="textarea" rows={2} label="Ghi chú cho người tìm việc (tùy chọn)" hint={correction ? 'Nhập lý do nội bộ trong bước xác nhận điều chỉnh.' : undefined}
        maxLength="2000" disabled={terminal || correction || submitting} value={note} onChange={(event) => setNote(event.target.value)} />
    </div>
    <Button disabled={submitting || terminal || targetStatus === application.status || usesInterviewWorkflow(application.status, targetStatus)} onClick={() => onRequest(application, targetStatus, note)}>Lưu trạng thái và ghi chú</Button>
  </section>
}

function PipelineColumn({ status, applications, selectedIds, onOpen, onToggle }) {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  return <div ref={setNodeRef} className={`pipeline-column ${isOver ? 'is-over' : ''}`}><h3>{applicationStatuses[status]} <span>{applications.length}</span></h3>{applications.map((application) => <PipelineCard key={application.id} application={application} checked={selectedIds.includes(application.id)} onOpen={onOpen} onToggle={onToggle} />)}</div>
}

function PipelineCard({ application, checked, onOpen, onToggle }) {
  const terminal = isTerminalApplicationStatus(application.status)
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: String(application.id), disabled: terminal })
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined
  const knockoutFailed = application.answers?.some(({ answer, question }) => question.isKnockout && question.idealAnswer && answer.toLowerCase() !== question.idealAnswer.toLowerCase())
  const name = application.candidate.user.fullName
  const storedScore = application.matchScore?.score
  const score = storedScore == null ? null : Number(storedScore)
  return <article ref={setNodeRef} style={style} className={`pipeline-card ${isDragging ? 'dragging' : ''}`}
    onPointerDown={(event) => { if (!event.target.closest('input,button')) listeners?.onPointerDown?.(event) }}
    onClick={(event) => { if (!event.target.closest('input,button')) onOpen(application, event.currentTarget.querySelector('.pipeline-open')) }}>
    <div className="pipeline-card-head">
      <input type="checkbox" aria-label={`Chọn hồ sơ ${name}`} disabled={terminal} checked={checked} onChange={() => onToggle(application.id)} />
      <span className="pipeline-avatar" {...(terminal ? {} : attributes)} onKeyDown={listeners?.onKeyDown} aria-label={`Di chuyển hồ sơ ${name}`}>{name.charAt(0)}</span>
      <button type="button" className="pipeline-open" aria-haspopup="dialog" onClick={(event) => onOpen(application, event.currentTarget)}>{name}</button>
    </div>
    <div className="pipeline-card-meta">
      <span>{Number.isFinite(score) ? `Độ phù hợp: ${formatMatchNumber(score)}/100` : 'Chưa có điểm phù hợp'}</span>
      <time>{new Date(application.appliedAt).toLocaleDateString('vi-VN')}</time>
    </div>
    {knockoutFailed && <small className="knockout-warning">Không đạt câu hỏi loại ngay</small>}
  </article>
}

function ApplicationIntroduction({ coverLetter }) {
  return <>
    <h3>Giới thiệu của người tìm việc</h3>
    <p className="application-introduction">{coverLetter || 'Chưa có nội dung giới thiệu'}</p>
  </>
}

function ApplicationDrawer({ application, note, onNoteChange, onClose, onNoteAdded, onNoteDeleted, onDownload, onStatusChange, onMessage, submitting, error }) {
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const locked = busy || submitting
  const candidate = application.candidate
  const terminal = isTerminalApplicationStatus(application.status)
  const failedScreen = application.answers?.some(({ answer, question }) => question.isKnockout && question.idealAnswer && answer.toLowerCase() !== question.idealAnswer.toLowerCase())
  async function run(action) {
    if (inFlight.current || submitting) return
    inFlight.current = true
    setBusy(true)
    try { await action() } finally { inFlight.current = false; setBusy(false) }
  }
  return <Modal open className="pipeline-drawer" title={candidate.user.fullName} closeLabel="Đóng bảng chi tiết" cycleTab dismissOnBackdrop={false} onClose={() => { if (!inFlight.current && !submitting) onClose() }}>
    <div className="pipeline-drawer-body">
      {error && <p className="ui-field-error" role="alert">{error}</p>}
      <ApplicationContext application={application} />
      <section><h3>Hồ sơ người tìm việc</h3>
        {candidate.headline && <p>{candidate.headline}</p>}
        {candidate.user.phone && <p>{candidate.user.phone}</p>}
        {candidate.bio && <p>{candidate.bio}</p>}
        <p>Kinh nghiệm: {candidate.yearsExperience == null ? 'Chưa cập nhật' : `${candidate.yearsExperience} năm`}</p>
        <div className="candidate-skills">{candidate.skills?.map(({ skill }) => <span key={skill.id}>{skill.name}</span>)}</div>
        {!application.resume && <p className="application-private-note">Hồ sơ này chưa đính kèm CV.</p>}
        {application.resume?.availability === 'UNAVAILABLE' && <p className="application-private-note">CV không còn khả dụng</p>}
        <div className="application-contact-actions">
          {application.resume && application.resume.availability !== 'UNAVAILABLE' && <Button variant="outline" disabled={locked} onClick={() => run(onDownload)}>Tải CV</Button>}
          {!application.isDemoApplication && <Button variant="secondary" disabled={locked} onClick={() => run(onMessage)}>Nhắn tin</Button>}
        </div>
      </section>
      <section><ApplicationIntroduction coverLetter={application.coverLetter} /></section>
      <section><h3>Câu trả lời sàng lọc</h3>{application.answers?.length ? application.answers.map(({ question, answer }) => <div className={question.isKnockout ? 'screening-answer knockout-answer' : 'screening-answer'} key={question.id}><strong>{question.question}</strong><span>{answer}</span></div>) : <p>Không có câu trả lời.</p>}
        {failedScreen && <p className="knockout-warning">Người tìm việc có ít nhất một câu trả lời thuộc diện loại ngay.</p>}
      </section>
      <section><h3>Lịch sử trạng thái</h3><div className="pipeline-timeline">{application.history?.map((entry) => <div key={entry.id}><b>{isReapplyHistoryEvent(entry) ? 'Ứng tuyển lại' : applicationStatuses[entry.toStatus] || 'Trạng thái khác'}</b><time>{new Date(entry.createdAt).toLocaleString('vi-VN')}</time>{entry.note && <span>{entry.note}</span>}</div>)}</div></section>
      <section><h3>Ghi chú nội bộ</h3>{application.notes?.map((item) => <div className="internal-note" key={item.id}><p>{item.content}</p><small>{item.author.fullName} · {new Date(item.createdAt).toLocaleString('vi-VN')}</small><Button variant="danger-soft" className="ui-button-compact" disabled={locked} onClick={() => run(() => onNoteDeleted(item.id))}>Xóa</Button></div>)}
        <form onSubmit={(event) => { event.preventDefault(); if (note.trim()) run(async () => { if (await onNoteAdded(note.trim())) onNoteChange('') }) }}>
          <Input as="textarea" label="Nội dung ghi chú nội bộ" rows={3} readOnly={locked} value={note} onChange={(event) => onNoteChange(event.target.value)} />
          <Button type="submit" disabled={locked || !note.trim()}>Thêm ghi chú</Button>
        </form>
      </section>
      <Input as="select" label="Đổi trạng thái" disabled={terminal || locked} value={application.status} onChange={(event) => onStatusChange(application, event.target.value)}>{recruiterStatusOptions(application.status).map((status) => <option value={status} key={status}>{applicationStatuses[status]}</option>)}</Input>
      {terminal && <p>Hồ sơ đã kết thúc. Trạng thái đã được khóa.</p>}
    </div>
  </Modal>
}

function JobPipeline({ job, error, onError, onActionStart }) {
  const navigate = useNavigate()
  const [applications, setApplications] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const selected = applications.find((item) => item.id === selectedId)
  const [noteDraft, setNoteDraft] = useState('')
  const board = useRef(null)
  const invoker = useRef(null)
  const fetchVersion = useRef(0)
  const bulkInFlight = useRef(false)
  const [bulkPending, setBulkPending] = useState(false)
  const allowLeave = () => !noteDraft || window.confirm('Bỏ nội dung ghi chú nội bộ chưa lưu?')
  function closeDrawer() {
    if (!allowLeave()) return
    setSelectedId(null)
    setNoteDraft('')
    requestAnimationFrame(() => (invoker.current?.isConnected ? invoker.current : board.current)?.focus())
  }
  const [minScore, setMinScore] = useState('')
  const [sort, setSort] = useState('score')
  const [selectedIds, setSelectedIds] = useState([])
  const [bulkRejectOpen, setBulkRejectOpen] = useState(false)
  const [bulkTargets, setBulkTargets] = useState([])
  const [bulkNote, setBulkNote] = useState('')
  const statuses = Object.keys(applicationStatuses)
  const load = useCallback(async () => {
    const version = ++fetchVersion.current
    try {
      const result = await recruiterApi.applications({ jobId: job.id, minScore: minScore || undefined, sort })
      if (version !== fetchVersion.current) return
      const items = result.items || []
      setApplications(items)
      setSelectedIds((ids) => ids.filter(id => items.some(item => item.id === id && !isTerminalApplicationStatus(item.status))))
    } catch (error) { if (version === fetchVersion.current) onError(error.message) }
  }, [job.id, minScore, onError, sort])
  useEffect(() => { load() }, [load])
  const transitions = useRecruiterApplicationTransitions({
    navigate,
    onError,
    onStart: onActionStart,
    onReload: load,
    onUpdated: (updated, application) => {
      setApplications((current) => current.map((item) => item.id === application.id ? mergeRecruiterApplication(item, updated) : item))
      if (isTerminalApplicationStatus(updated.status)) setSelectedIds((ids) => ids.filter(id => id !== application.id))
    }
  })
  async function addNote(content) {
    onActionStart()
    try {
      const created = await recruiterApi.addApplicationNote(selected.id, content)
      setApplications((current) => current.map((item) => item.id === selected.id ? { ...item, notes: [...(item.notes || []), created] } : item))
      return true
    } catch (error) {
      onError(error.message)
      return false
    }
  }
  async function deleteNote(noteId) {
    onActionStart()
    try {
      await recruiterApi.deleteApplicationNote(selected.id, noteId)
      setApplications((current) => current.map((item) => item.id === selected.id ? { ...item, notes: (item.notes || []).filter((note) => note.id !== noteId) } : item))
    } catch (error) {
      onError(error.message)
    }
  }
  async function bulkReject() {
    if (bulkInFlight.current || !bulkTargets.length) return
    bulkInFlight.current = true
    setBulkPending(true)
    onActionStart()
    const message = bulkNote.trim() || undefined
    try {
      const result = await recruiterApi.bulkRejectApplications(bulkTargets, message)
      const changedIds = result.applicationIds || []
      setApplications((current) => current.map((item) => changedIds.includes(item.id) ? { ...item, status: 'REJECTED' } : item))
      setSelectedIds([])
      setBulkRejectOpen(false)
      setBulkNote('')
      if (bulkTargets.some(item => item.statusVersion !== undefined)) await load()
    } catch (error) {
      if ([applicationErrorCodes.STATUS_STALE, 'APPLICATION_STATUS_VERSION_REQUIRED', 'APPLICATION_HISTORY_UNAVAILABLE'].includes(error.code)) {
        await load()
        setSelectedIds([])
        setBulkRejectOpen(false)
        onError('Một hoặc nhiều đơn đã thay đổi. Dữ liệu mới nhất đã được tải lại.')
      } else onError(error.message)
    } finally { bulkInFlight.current = false; setBulkPending(false) }
  }
  const grouped = statuses.reduce((result, status) => { result[status] = applications.filter((application) => application.status === status); return result }, {})
  return <div className="pipeline-wrap">
    <div className="pipeline-toolbar">
      <Input label="Điểm match tối thiểu" type="number" min="0" max="100" value={minScore} onChange={(event) => setMinScore(event.target.value)} />
      <Input as="select" label="Sắp xếp" value={sort} onChange={(event) => setSort(event.target.value)}><option value="score">Điểm cao nhất</option><option value="newest">Mới nhất</option></Input>
      <Button variant="danger-soft" disabled={!selectedIds.length || bulkPending} onClick={() => {
        onActionStart()
        const targets = applications.filter(item => selectedIds.includes(item.id))
        if (targets.some(item => item.statusVersion === null)) {
          onError('Vui lòng tải lại các hồ sơ đã chọn trước khi tiếp tục.')
          load()
          return
        }
        setBulkTargets(targets)
        setBulkRejectOpen(true)
      }}>Từ chối đã chọn ({selectedIds.length})</Button>
    </div>
    <DndContext onDragEnd={({ active, over }) => { if (!over || !statuses.includes(over.id)) return; const application = applications.find((item) => String(item.id) === String(active.id)); if (application && canRecruiterTransition(application.status, over.id) && application.status !== over.id) transitions.requestTransition(application, over.id) }}>
      <div className="pipeline-board" ref={board} role="region" aria-label="Quy trình ứng tuyển theo trạng thái" tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || !['Home', 'End'].includes(event.key)) return
          event.preventDefault()
          event.currentTarget.scrollLeft = event.key === 'Home' ? 0 : event.currentTarget.scrollWidth
        }}>
        {statuses.map((status) => <PipelineColumn key={status} status={status} applications={grouped[status]} selectedIds={selectedIds}
          onOpen={(application, opener) => { onActionStart(); invoker.current = opener; opener.focus(); setNoteDraft(''); setSelectedId(application.id) }}
          onToggle={(id) => setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])} />)}
      </div>
    </DndContext>
    {selected && <ApplicationDrawer application={selected} error={error} note={noteDraft} onNoteChange={setNoteDraft} onClose={closeDrawer} onNoteAdded={addNote} onNoteDeleted={deleteNote}
      submitting={transitions.dialogProps.submitting}
      onDownload={() => recruiterApi.downloadApplicationResume(selected.id, selected.resume.fileName).catch((err) => onError(err.message))}
      onStatusChange={(application, status) => { if (!usesInterviewWorkflow(application.status, status) || allowLeave()) transitions.requestTransition(application, status) }}
      onMessage={async () => { if (!allowLeave()) return; onActionStart(); try { const conversation = await recruiterApi.createConversation(selected.id); navigate(`/messages?conversation=${conversation.id}`) } catch (err) { onError(err.message) } }} />}
    <ApplicationTransitionDialogs {...transitions.dialogProps} />
    <Modal open={bulkRejectOpen} title="Từ chối các hồ sơ đã chọn" cycleTab dismissOnBackdrop={false} onClose={() => { if (!bulkInFlight.current) setBulkRejectOpen(false) }}>
      <div className="recruiter-confirm"><p>Thao tác này sẽ chuyển {selectedIds.length} hồ sơ sang trạng thái từ chối.</p>
        <Input as="textarea" label="Lời nhắn cho người tìm việc (tùy chọn)" rows="4" maxLength="2000" readOnly={bulkPending} value={bulkNote} onChange={(event) => setBulkNote(event.target.value)} />
        {error && <p role="alert" className="ui-field-error">{error}</p>}
        <div className="recruiter-confirm-actions"><Button variant="outline" disabled={bulkPending} onClick={() => setBulkRejectOpen(false)}>Hủy</Button><Button variant="danger" disabled={bulkPending || !bulkTargets.length} onClick={bulkReject}>Xác nhận từ chối</Button></div>
      </div>
    </Modal>
  </div>
}

function screeningSemantics(questions = []) {
  return JSON.stringify(questions.map(question => [
    question.type, question.question, question.options ?? null,
    question.isRequired ?? false, question.isKnockout ?? false, question.idealAnswer ?? null
  ]))
}

function changedJobPayload(current, baseline) {
  const changed = {}
  const skillKeys = ['skillIds', 'requiredSkills', 'requiredSkillNames', 'preferredSkillNames']
  for (const [key, value] of Object.entries(current)) {
    if (key === 'status' || skillKeys.includes(key)) continue
    const serialize = key === 'screeningQuestions' ? screeningSemantics : JSON.stringify
    if (serialize(value) !== serialize(baseline[key])) changed[key] = value
  }
  if (skillKeys.some((key) => JSON.stringify(current[key]) !== JSON.stringify(baseline[key]))) {
    for (const key of skillKeys) if (current[key] !== undefined) changed[key] = current[key]
  }
  return changed
}

function experienceSnapshot(value) {
  const parsed = parseJobExperienceInput(value)
  return parsed === undefined ? String(value) : parsed
}

function confirmedJobSnapshot(snapshot, job) {
  if (!job) return snapshot
  return JSON.stringify({
    ...JSON.parse(snapshot),
    ...(Object.hasOwn(job, 'requiredYearsExperience') ? { requiredYearsExperience: experienceSnapshot(job.requiredYearsExperience) } : {}),
    ...(Object.hasOwn(job, 'jobCategoryId') ? { jobCategoryId: job.jobCategoryId } : {}),
    ...(Array.isArray(job.screeningQuestions) ? { screeningQuestions: job.screeningQuestions } : {})
  })
}

const screeningProtectedMessage = 'Bộ câu hỏi này đã có câu trả lời trong hồ sơ ứng tuyển nên không thể thay đổi. Bạn vẫn có thể lưu các thông tin khác của tin tuyển dụng.'

function QuestionOptions({ options, onChange }) {
  const [text, setText] = useState(null)
  return <Input label="Các lựa chọn" hint="Phân cách các lựa chọn bằng dấu phẩy." value={text ?? (options || []).join(', ')}
    onChange={(event) => {
      setText(event.target.value)
      onChange(event.target.value.split(',').map((item) => item.trim()).filter(Boolean))
    }} onBlur={() => setText(null)} />
}

function JobPreview({ form, companyName, skills, category }) {
  const facts = [
    ['Địa điểm', form.location],
    ['Hình thức làm việc', employmentLabels[form.employmentType]],
    ['Mức lương', formatSalary(form)],
    ['Kinh nghiệm', formatJobExperience(experienceSnapshot(form.requiredYearsExperience))],
    ['Ngành nghề', formatJobCategory(category, form.jobCategoryId == null ? undefined : 'Ngành nghề đã chọn')],
    ['Hạn nhận hồ sơ', form.deadline && new Date(form.deadline + 'T00:00:00').toLocaleDateString('vi-VN')],
    ['Hồ sơ ứng tuyển', form.requiresCv ? 'Yêu cầu CV' : 'Không yêu cầu CV'],
    ['Kỹ năng', skills.map((skill) => skill.name).join(', ')]
  ]
  return <section className="job-preview" aria-label="Xem trước cho người tìm việc">
    <h3>Xem trước cho người tìm việc</h3>
    {form.title && <h4>{form.title}</h4>}
    {companyName && <p>{companyName}</p>}
    <dl>{facts.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {form.description && <><h4>Mô tả công việc</h4><p className="job-preview-description">{form.description}</p></>}
  </section>
}

function JobForm({ companyName, canSave, canSubmit, initialJob, initialDraft, onDraftChange, skills, onSave, onAutoSave, onSubmitForReview, onCancel }) {
  const catalog = useJobCategories()
  const [editingExisting] = useState(Boolean(initialJob?.id))
  const [step, setStep] = useState(initialDraft?.step || 1)
  const [saving, setSaving] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false)
  const savingRef = useRef(false)
  const lastAutoSaveSnapshot = useRef(null)
  const [saveMessage, setSaveMessage] = useState(initialDraft?.recovered ? 'Đã khôi phục thay đổi chưa lưu trong phiên này.' : '')
  const [conflict, setConflict] = useState(Boolean(initialDraft?.conflict))
  const [confirmedSkills, setConfirmedSkills] = useState(initialJob?.skills || [])
  const [screeningProtected, setScreeningProtected] = useState(Boolean(initialDraft?.screeningProtected))
  const [submissionUnconfirmed, setSubmissionUnconfirmed] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})
  const [wizardError, setWizardError] = useState('')
  const [formValues, setForm] = useState(() => initialDraft?.formValues || ({
    title: initialJob?.title || '', description: initialJob?.description || '', location: initialJob?.location || '',
    employmentType: initialJob?.employmentType || '', minSalary: initialJob?.minSalary ?? '', maxSalary: initialJob?.maxSalary ?? '',
    requiredYearsExperience: String(initialJob?.requiredYearsExperience ?? ''), jobCategoryId: initialJob?.jobCategoryId ?? null,
    requiresCv: initialJob?.requiresCv ?? true, deadline: initialJob?.deadline?.slice(0, 10) || '',
    skillIds: initialJob?.skills?.map(({ skill }) => skill.id) || [], requiredSkillIds: initialJob?.skills?.filter(({ isRequired }) => isRequired).map(({ skill }) => skill.id) || [], preferredSkillIds: initialJob?.skills?.filter(({ isRequired }) => !isRequired).map(({ skill }) => skill.id) || [], screeningQuestions: initialJob?.screeningQuestions || []
  }))
  const form = formValues
  const selectedCategory = catalog.items.find(item => item.id === form.jobCategoryId) ||
    (initialJob?.jobCategory?.id === form.jobCategoryId ? initialJob.jobCategory : null)
  const wizardRef = useRef(null)
  const categoryFocusPending = useRef(false)
  const screeningErrorRef = useRef(null)
  const screeningFocusPending = useRef(false)
  useLayoutEffect(() => {
    if (step !== 2 || !categoryFocusPending.current) return
    const field = wizardRef.current?.querySelector('[name="jobCategoryId"]')
    if (!field) return
    categoryFocusPending.current = false
    field.focus({ preventScroll: true })
    field.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [step, fieldErrors])
  useLayoutEffect(() => {
    if (step !== 3 || !screeningFocusPending.current || !screeningErrorRef.current) return
    screeningFocusPending.current = false
    screeningErrorRef.current.focus({ preventScroll: true })
    screeningErrorRef.current.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [step, screeningProtected])
  const change = (key, value) => { setSaveMessage(''); setWizardError(''); setFieldErrors((current) => ({ ...current, [key]: undefined, ...(key === 'minSalary' ? { maxSalary: undefined } : {}) })); setForm((current) => ({ ...current, [key]: value })) }
  const wizardSkills = useMemo(() => {
    const byId = new Map(skills.map((skill) => [skill.id, skill]))
    for (const item of confirmedSkills) byId.set(item.skill.id, item.skill)
    return [...byId.values()]
  }, [skills, confirmedSkills])
  const selectedSkills = [...new Set([...form.requiredSkillIds, ...form.preferredSkillIds])].flatMap((value) => {
    if (typeof value === 'string') return [{ name: value }]
    return wizardSkills.filter((skill) => skill.id === value)
  })
  function updateSkill(id, classification) {
    setSaveMessage('')
    setForm((current) => ({
      ...current,
      requiredSkillIds: classification === 'required' ? [...new Set([...current.requiredSkillIds, id])] : current.requiredSkillIds.filter((value) => value !== id),
      preferredSkillIds: classification === 'preferred' ? [...new Set([...current.preferredSkillIds, id])] : current.preferredSkillIds.filter((value) => value !== id)
    }))
  }
  const payload = useCallback((status = 'DRAFT') => {
    const { requiredSkillIds, preferredSkillIds, skillIds: _skillIds, ...fields } = formValues
    const ids = [...new Set([...requiredSkillIds, ...preferredSkillIds])].filter(Number.isInteger)
    const requiredSkillNames = requiredSkillIds.filter((skill) => typeof skill === 'string')
    const preferredSkillNames = preferredSkillIds.filter((skill) => typeof skill === 'string')
    return { ...fields, jobCategoryId: formValues.jobCategoryId ?? null, skillIds: ids, requiredSkills: requiredSkillIds.filter(Number.isInteger),
      ...(requiredSkillNames.length ? { requiredSkillNames } : {}), ...(preferredSkillNames.length ? { preferredSkillNames } : {}), status, employmentType: formValues.employmentType || undefined, minSalary: formValues.minSalary === '' ? undefined : Number(formValues.minSalary), maxSalary: formValues.maxSalary === '' ? undefined : Number(formValues.maxSalary), requiredYearsExperience: experienceSnapshot(formValues.requiredYearsExperience), deadline: formValues.deadline || undefined }
  }, [formValues])
  const [baseline, setBaseline] = useState(() => initialDraft?.baseline || JSON.stringify(payload('DRAFT')))
  const [baselineUpdatedAt, setBaselineUpdatedAt] = useState(() => initialDraft?.baselineUpdatedAt || initialJob?.updatedAt || '')
  const currentSnapshot = JSON.stringify(payload('DRAFT'))
  const busy = saving || autoSaving
  const hasPendingSkillNames = selectedSkills.some((skill) => skill.id == null)
  const confirmedFields = useMemo(() => JSON.parse(baseline), [baseline])
  const changes = useMemo(() => changedJobPayload(payload('DRAFT'), confirmedFields), [confirmedFields, payload])
  const dirty = screeningProtected || Object.keys(changes).length > 0
  const { screeningQuestions: _screeningChange, ...otherChanges } = changes
  const hasOtherChanges = Object.values(otherChanges).some(value => value !== undefined)
  const mutationBlocked = conflict || submissionUnconfirmed
  const confirmedExperience = confirmedFields.requiredYearsExperience
  const canClearCategory = !initialJob || initialJob.status === 'DRAFT' || confirmedFields.jobCategoryId == null
  const mutationPayload = useCallback((status) => {
    const current = payload(status)
    if (editingExisting || baselineUpdatedAt) return changes
    if (current.requiredYearsExperience === null) delete current.requiredYearsExperience
    if (current.jobCategoryId === null) delete current.jobCategoryId
    return current
  }, [baselineUpdatedAt, changes, editingExisting, payload])
  const showCategoryError = useCallback((message) => {
    categoryFocusPending.current = true
    setFieldErrors(current => ({ ...current, jobCategoryId: message }))
    setWizardError('')
    setStep(2)
  }, [])
  const showScreeningProtected = useCallback(() => {
    screeningFocusPending.current = true
    setScreeningProtected(true)
    setStep(3)
  }, [])
  const acknowledgeSnapshot = useCallback((job, snapshot, sentQuestions) => {
    if (!job?.updatedAt) return
    const fields = JSON.parse(snapshot)
    if (Array.isArray(job.skills) && (fields.requiredSkillNames?.length || fields.preferredSkillNames?.length)) {
      const requiredSkillIds = job.skills.filter(({ isRequired }) => isRequired).map(({ skill }) => skill.id)
      const preferredSkillIds = job.skills.filter(({ isRequired }) => !isRequired).map(({ skill }) => skill.id)
      setConfirmedSkills(job.skills)
      setForm((current) => ({ ...current, requiredSkillIds, preferredSkillIds }))
      delete fields.requiredSkillNames
      delete fields.preferredSkillNames
      fields.skillIds = [...requiredSkillIds, ...preferredSkillIds]
      fields.requiredSkills = requiredSkillIds
    }
    setBaseline(confirmedJobSnapshot(JSON.stringify(fields), job))
    setBaselineUpdatedAt(job.updatedAt)
    if (sentQuestions && Array.isArray(job.screeningQuestions)) {
      setForm(current => current.screeningQuestions === sentQuestions
        ? { ...current, screeningQuestions: job.screeningQuestions }
        : current)
    }
  }, [])
  useEffect(() => { onDraftChange({ step, formValues, dirty, baseline, baselineUpdatedAt, conflict, screeningProtected }) }, [step, formValues, dirty, baseline, baselineUpdatedAt, conflict, screeningProtected, onDraftChange])
  function checkBasicFields() {
    const errors = {}
    if (form.title.trim().length < 3) errors.title = 'Nhập chức danh có ít nhất 3 ký tự.'
    if (form.description.trim().length < 20) errors.description = 'Nhập mô tả có ít nhất 20 ký tự.'
    const first = Object.keys(errors)[0]
    if (!first) return true
    setFieldErrors(errors)
    setWizardError('')
    setStep(1)
    requestAnimationFrame(() => wizardRef.current?.querySelector(`[name="${first}"]`)?.focus())
    return false
  }
  function next() {
    if (step === 1 && !checkBasicFields()) return
    if (step === 2) {
      const errors = validateJobStepTwo(formValues, confirmedExperience)
      setFieldErrors(errors)
      if (Object.keys(errors).length) {
        setWizardError('Kiểm tra lại lương và kinh nghiệm trước khi tiếp tục.')
        requestAnimationFrame(() => wizardRef.current?.querySelector('[aria-invalid="true"]')?.focus())
        return
      }
    }
    setWizardError('')
    setStep((current) => Math.min(3, current + 1))
  }
  async function finish(action, status, otherFieldsOnly = false) {
    if (savingRef.current || mutationBlocked || (screeningProtected && !otherFieldsOnly)) return
    if (otherFieldsOnly && (!baselineUpdatedAt || !hasOtherChanges)) return
    if (!checkBasicFields()) return
    const errors = validateJobStepTwo(formValues, confirmedExperience)
    if (Object.keys(errors).length) {
      setFieldErrors(errors)
      setWizardError('Kiểm tra lại lương và kinh nghiệm trước khi lưu tin.')
      setStep(2)
      requestAnimationFrame(() => wizardRef.current?.querySelector('[aria-invalid="true"]')?.focus())
      return
    }
    if (editingExisting && status === 'DRAFT' && !dirty) {
      setSaveMessage('Không có thay đổi cần lưu.')
      return
    }
    if (status === 'PENDING' && (form.jobCategoryId == null || selectedCategory?.active !== true ||
      (!catalog.loading && !catalog.error && !catalog.items.some(item => item.id === form.jobCategoryId)))) {
      showCategoryError(categorySubmitMessage)
      return
    }
    savingRef.current = true
    setSaving(true)
    setSaveMessage('')
    const writePayload = otherFieldsOnly ? otherChanges : mutationPayload(status)
    const snapshot = otherFieldsOnly
      ? JSON.stringify({ ...confirmedFields, ...JSON.parse(JSON.stringify(writePayload)) })
      : currentSnapshot
    // An explicit write and autosave share the same failed-snapshot guard.
    lastAutoSaveSnapshot.current = currentSnapshot
    const acknowledge = (job) => acknowledgeSnapshot(job, snapshot, writePayload.screeningQuestions)
    try {
      const result = await action(writePayload, {
        newJob: !editingExisting && !otherFieldsOnly, expectedUpdatedAt: baselineUpdatedAt, acknowledge
      })
      acknowledge(result?.job)
      if (result?.screeningProtected) {
        showScreeningProtected()
        return
      }
      if (result?.categoryError) {
        showCategoryError(result.categoryError)
        return
      }
      if (result?.conflict) {
        setConflict(true)
        return
      }
      if (result?.submissionUnconfirmed) {
        setSubmissionUnconfirmed(true)
        return
      }
      if (result?.ok && otherFieldsOnly) {
        setSaveMessage('Đã lưu thông tin khác. Các chỉnh sửa câu hỏi vẫn chưa được lưu.')
      } else if ((result?.ok || result === true) && editingExisting && status === 'DRAFT') {
        setSaveMessage('Đã lưu thay đổi.')
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  function discardScreeningEdits() {
    if (savingRef.current) return
    const screeningQuestions = confirmedFields.screeningQuestions
    lastAutoSaveSnapshot.current = JSON.stringify({ ...JSON.parse(currentSnapshot), screeningQuestions })
    change('screeningQuestions', screeningQuestions)
    setScreeningProtected(false)
  }
  function addQuestion(question = { type: 'TEXT', question: '', options: [], isRequired: false, isKnockout: false, idealAnswer: '' }) { change('screeningQuestions', [...form.screeningQuestions, question]) }
  function updateQuestion(index, key, value) { change('screeningQuestions', form.screeningQuestions.map((question, itemIndex) => itemIndex === index ? { ...question, [key]: value } : question)) }
  useEffect(() => {
    if (editingExisting || !canSave || mutationBlocked || screeningProtected || busy || !dirty || hasPendingSkillNames || lastAutoSaveSnapshot.current === currentSnapshot) return undefined
    if (formValues.title.trim().length < 3 || formValues.description.trim().length < 20 ||
      Object.keys(validateJobStepTwo(formValues, confirmedExperience)).length) return undefined
    const timer = setTimeout(() => {
      if (savingRef.current) return
      savingRef.current = true
      lastAutoSaveSnapshot.current = currentSnapshot
      setAutoSaving(true)
      const writePayload = mutationPayload('DRAFT')
      onAutoSave(writePayload, { expectedUpdatedAt: baselineUpdatedAt })
        .then((result) => {
          if (result?.conflict) setConflict(true)
          if (result?.categoryError) showCategoryError(result.categoryError)
          if (result?.screeningProtected) showScreeningProtected()
          acknowledgeSnapshot(result, currentSnapshot, writePayload.screeningQuestions)
        }).finally(() => {
          savingRef.current = false
          setAutoSaving(false)
        })
    }, 1200)
    return () => clearTimeout(timer)
  }, [acknowledgeSnapshot, baselineUpdatedAt, busy, canSave, confirmedExperience, currentSnapshot, dirty, editingExisting, formValues, hasPendingSkillNames, mutationBlocked, mutationPayload, onAutoSave, screeningProtected, showCategoryError, showScreeningProtected])
  return <>
    <header className="job-wizard-heading">
      <h2>{editingExisting ? initialJob.title : 'Nội dung tin tuyển dụng'}</h2>
      {editingExisting && jobStatuses[initialJob.status] && <Badge tone={{ PUBLISHED: 'success', PENDING: 'warning', REJECTED: 'danger' }[initialJob.status]}>{jobStatuses[initialJob.status]}</Badge>}
    </header>
    <div ref={wizardRef} className="recruiter-form job-wizard">
      <div className="wizard-steps">{['Thông tin cơ bản', 'Yêu cầu & mức lương', 'Câu hỏi & xem trước'].map((label, index) =>
        <strong key={label} className={step === index + 1 ? 'active' : ''} aria-current={step === index + 1 ? 'step' : undefined}>{index + 1}. {label}</strong>)}</div>
      {wizardError && <p className="wizard-error" role="alert">{wizardError}</p>}{conflict && <p className="wizard-error" role="alert">Tin tuyển dụng đã được cập nhật ở phiên khác. Nội dung bạn đang sửa vẫn được giữ. <a href={`/recruiter?section=jobs&jobId=${initialJob.id}`} target="_blank" rel="noreferrer">Mở phiên bản mới nhất trong tab mới</a> để đối chiếu. Hãy sao chép phần cần giữ trước khi tải lại hoặc đóng tab vì bản nháp khôi phục chỉ tồn tại trong phiên trang hiện tại.</p>}
      {submissionUnconfirmed && <p className="wizard-error" role="alert">Chưa xác nhận được kết quả gửi duyệt. Hãy tải lại trang để kiểm tra trạng thái tin tuyển dụng trước khi tiếp tục.</p>}
      {step === 1 && <div className="wizard-panel">
        <div className="form-grid">
          <Input label={<>Chức danh <span aria-hidden="true">*</span></>} name="title" required minLength={3} error={fieldErrors.title} value={form.title} onChange={(event) => change('title', event.target.value)} />
          <Input label="Địa điểm" value={form.location} onChange={(event) => change('location', event.target.value)} />
          <Input as="select" label="Hình thức" value={form.employmentType} onChange={(event) => change('employmentType', event.target.value)}>
            <option value="">Chọn hình thức</option>
            {Object.entries(employmentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Input>
          <Input label="Hạn nhận hồ sơ" type="date" value={form.deadline} onChange={(event) => change('deadline', event.target.value)} />
        </div>
        <Input as="textarea" label={<>Mô tả công việc <span aria-hidden="true">*</span></>} name="description" required minLength={20} rows={8} error={fieldErrors.description} value={form.description} onChange={(event) => change('description', event.target.value)} />
      </div>}
      {step === 2 && <JobWizardStepTwo form={form} skills={wizardSkills} selected={selectedSkills} skillsBusy={busy} errors={fieldErrors} onChange={change}
        onBlur={() => setFieldErrors(current => ({ ...validateJobStepTwo(formValues, confirmedExperience), jobCategoryId: current.jobCategoryId }))}
        onSkillChange={updateSkill} catalog={catalog} selectedCategory={selectedCategory} canClearCategory={canClearCategory} />}
      {step === 3 && <div className="wizard-panel">
        <h3>Câu hỏi sàng lọc</h3>
        {screeningProtected && <div>
          <p ref={screeningErrorRef} tabIndex={-1} className="wizard-error" role="alert">{screeningProtectedMessage}</p>
          <div className="form-actions">
            <Button type="button" variant="secondary" disabled={!canSave || busy || mutationBlocked || !hasOtherChanges}
              onClick={() => finish(onSave, 'DRAFT', true)}>Lưu thông tin khác</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={discardScreeningEdits}>Hủy chỉnh sửa câu hỏi</Button>
          </div>
        </div>}
        <div className="suggested-question-list">{suggestedQuestions.map((question) => <Button variant="secondary" className="ui-button-compact" key={question.question} onClick={() => addQuestion({ ...question, options: [], isRequired: true, isKnockout: false })}>+ {question.question}</Button>)}</div>
        {form.screeningQuestions.map((question, index) => <fieldset className="question-editor" key={question.id ? `id-${question.id}` : `new-${index}`}>
          <legend>Câu hỏi {index + 1}</legend>
          <div className="question-fields">
            <Input label="Nội dung câu hỏi" value={question.question} onChange={(event) => updateQuestion(index, 'question', event.target.value)} />
            <Input as="select" label="Loại câu trả lời" value={question.type} onChange={(event) => updateQuestion(index, 'type', event.target.value)}>
              {[['YES_NO', 'Có / Không'], ['NUMBER', 'Số'], ['TEXT', 'Văn bản'], ['SINGLE_CHOICE', 'Chọn một']].map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </Input>
          </div>
          {question.type === 'SINGLE_CHOICE' && <QuestionOptions options={question.options} onChange={(options) => updateQuestion(index, 'options', options)} />}
          {question.isKnockout && <Input label="Đáp án mong muốn" value={question.idealAnswer || ''} onChange={(event) => updateQuestion(index, 'idealAnswer', event.target.value)} />}
          <div className="question-actions">
            <label><input type="checkbox" checked={question.isRequired} onChange={(event) => updateQuestion(index, 'isRequired', event.target.checked)} /> Bắt buộc</label>
            <label><input type="checkbox" checked={question.isKnockout} onChange={(event) => updateQuestion(index, 'isKnockout', event.target.checked)} /> Loại ngay</label>
            <Button type="button" variant="danger-soft" className="ui-button-compact" aria-label={`Xóa câu hỏi ${index + 1}`} onClick={() => change('screeningQuestions', form.screeningQuestions.filter((_, itemIndex) => itemIndex !== index))}>Xóa</Button>
          </div>
        </fieldset>)}
        <Button type="button" variant="outline" onClick={() => addQuestion()}>+ Thêm câu hỏi</Button>
        <JobPreview form={form} companyName={companyName} skills={selectedSkills} category={selectedCategory} />
      </div>}
      {saveMessage && <p role="status">{dirty && saveMessage === 'Đã lưu thay đổi.' ? 'Đã lưu phiên bản trước. Bạn còn thay đổi chưa lưu.' : saveMessage}</p>}
      <div className="form-actions wizard-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Hủy</Button>
        {step > 1 && <Button type="button" variant="ghost" onClick={() => setStep((current) => current - 1)}>Quay lại</Button>}
        {editingExisting && <Button type="button" variant="secondary" disabled={!canSave || saving || !dirty || mutationBlocked || screeningProtected} onClick={() => finish(onSave, 'DRAFT')}>{saving ? 'Đang lưu...' : 'Lưu thay đổi'}</Button>}
        {step < 3 ? <Button type="button" disabled={saving} onClick={next}>Tiếp tục</Button> : <>
          {!editingExisting && <Button type="button" variant="secondary" disabled={!canSave || busy || mutationBlocked || screeningProtected} onClick={() => finish(onSave, 'DRAFT')}>Lưu nháp</Button>}
          {(!initialJob || initialJob.status === 'DRAFT') && <Button type="button" disabled={!canSubmit || busy || mutationBlocked || screeningProtected} onClick={() => finish(onSubmitForReview, 'PENDING')}>Gửi duyệt</Button>}
        </>}
      </div>
    </div>
  </>
}

const dashboardMetrics = [
  ['Tổng tin tuyển dụng', (_stats, statuses) => statuses.reduce((total, [, count]) => total + count, 0)],
  ['Tổng đơn ứng tuyển', (stats) => stats.applicationsTotal],
  ['Tin đang đăng', (stats) => stats.jobsByStatus?.PUBLISHED || 0],
  ['Đang chờ duyệt', (stats) => stats.jobsByStatus?.PENDING || 0]
]
const timelineHeight = 280
const statusChartHeight = 244
const statusChartRadius = 90
const minimumJobChartHeight = 260

function WorklistSkeleton() {
  return <ul className="role-worklist recruiter-dash-worklist-skeleton" aria-hidden="true">
    {[0, 1].map(row => <li key={row}>
      <span><Skeleton width="12ch" height={12} /><Skeleton width="17ch" height={9} /></span>
      <Skeleton width={48} height={10} />
    </li>)}
  </ul>
}

function WorklistLoading({ children }) {
  return <>
    <p className="role-worklist-empty recruiter-dash-worklist-loading-text" role="status">{children}</p>
    <WorklistSkeleton />
  </>
}

function DashboardLoading() {
  return <div role="progressbar" aria-label="Đang tải dữ liệu">
    <div className="admin-loading recruiter-loading recruiter-dash-loading-text" aria-hidden="true">Đang tải dữ liệu...</div>
    <div className="recruiter-dashboard-overview recruiter-dashboard-skeleton" aria-hidden="true">
      <div className="recruiter-stat-grid">
        {dashboardMetrics.map(([label]) => <article key={label}>
          <span><Skeleton width="10ch" height=".8em" /></span>
          <strong><Skeleton width="2ch" height=".75em" /></strong>
        </article>)}
      </div>
      <div className="recruiter-overview-work">
        {[0, 1, 2].map(card => <article className="recruiter-card" key={card}>
          <div className="section-heading"><h2><Skeleton width={132} height={14} /></h2><Skeleton width={60} height={10} /></div>
          <WorklistSkeleton />
        </article>)}
      </div>
      <div className="recruiter-chart-grid">
        <section className="recruiter-card recruiter-dash-chart">
          <h2><Skeleton width="18ch" height={15} /></h2>
          <Skeleton height={timelineHeight} className="recruiter-dash-skeleton-plot" />
        </section>
        <section className="recruiter-card recruiter-dash-chart">
          <h2><Skeleton width="16ch" height={15} /></h2>
          <div className="recruiter-dash-skeleton-pie" style={{ minBlockSize: statusChartHeight }}>
            <Skeleton width={statusChartRadius * 2} height={statusChartRadius * 2} />
          </div>
          <div className="recruiter-dash-legend">
            <p><Skeleton width="11ch" height={11} /></p>
            <ul>{[0, 1].map(item => <li className="recruiter-dash-skeleton-legend-item" key={item}><Skeleton width="10ch" height={10} /></li>)}</ul>
          </div>
        </section>
      </div>
      <section className="recruiter-card recruiter-dash-chart">
        <h2><Skeleton width="11ch" height={15} /></h2>
        <Skeleton height={minimumJobChartHeight} className="recruiter-dash-skeleton-plot" />
        <div className="recruiter-dash-job-data recruiter-dash-skeleton-job-data"><Skeleton width="16ch" height={12} /></div>
      </section>
      <section className="recruiter-card recruiter-dash-chart">
        <h2><Skeleton width="17ch" height={15} /></h2>
        <div className="status-summary">
          {Object.keys(jobStatuses).map(status => <div key={status}>
            <strong><Skeleton width="2ch" height=".72em" /></strong>
            <span><Skeleton width="7ch" height=".8em" /></span>
          </div>)}
        </div>
      </section>
    </div>
  </div>
}

function OverviewWorklist({ jobs, queue }) {
  const followUpJobs = jobs.filter((job) => ['DRAFT', 'REJECTED'].includes(job.status)).slice(0, 4)
  const recentApplications = queue.applications.slice(0, 4)
  const upcomingInterviews = queue.interviews.filter((item) => ['PENDING_RESPONSE', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(item.status)).slice(0, 4)
  return <section className="recruiter-overview-work" aria-label="Công việc tuyển dụng cần theo dõi">
    <article className="recruiter-card"><div className="section-heading"><h2>Tin cần hoàn thiện</h2><Link to="/recruiter?section=jobs">Xem tất cả</Link></div>{followUpJobs.length ? <ul className="role-worklist">{followUpJobs.map((job) => <li key={job.id}><span><strong>{job.title}</strong><small>{jobStatuses[job.status]}</small></span><Link to={`/recruiter?section=jobs&jobId=${job.id}`}>Xem tin</Link></li>)}</ul> : <EmptyState title="Không có tin cần hoàn thiện" description="Hiện không có tin nháp hoặc tin bị từ chối cần xử lý." />}</article>
    <article className="recruiter-card"><div className="section-heading"><h2>Hồ sơ gần đây</h2><Link to="/recruiter?section=applications">Hồ sơ ứng tuyển</Link></div>{queue.loading && !recentApplications.length ? <WorklistLoading>Đang tải hồ sơ…</WorklistLoading> : queue.failed.includes('applications') ? <p className="role-worklist-empty" role="alert">Chưa tải được hồ sơ ứng tuyển.</p> : recentApplications.length ? <ul className="role-worklist">{recentApplications.map((item) => <li key={item.id}><span><strong>{item.candidate?.user?.fullName || 'Người tìm việc'}</strong><small>{item.job?.title || 'Tin tuyển dụng'} · {applicationStatuses[item.status] || item.status}</small></span><Link to={`/recruiter?section=applications&applicationId=${item.id}`}>Xem hồ sơ</Link></li>)}</ul> : <EmptyState title="Chưa có hồ sơ ứng tuyển" />}</article>
    <article className="recruiter-card"><div className="section-heading"><h2>Phỏng vấn sắp tới</h2><Link to="/recruiter/interviews">Quản lý lịch</Link></div>{queue.loading && !upcomingInterviews.length ? <WorklistLoading>Đang tải lịch…</WorklistLoading> : queue.failed.includes('interviews') ? <p className="role-worklist-empty" role="alert">Chưa tải được lịch phỏng vấn.</p> : upcomingInterviews.length ? <ul className="role-worklist">{upcomingInterviews.map((item) => <li key={item.id}><span><strong>{item.application?.candidate?.user?.fullName || 'Người tìm việc'}</strong><small>{item.application?.job?.title || 'Vị trí tuyển dụng'}</small></span><Link to={`/recruiter/interviews/${item.id}`}>Xem lịch</Link></li>)}</ul> : <EmptyState title="Chưa có lịch phỏng vấn cần theo dõi" />}</article>
  </section>
}

function formatStatsDate(value, full = false) {
  const [year, month, day] = value.split('-')
  return full ? day + '/' + month + '/' + year : day + '/' + month
}

function DashboardJobChart({ jobs }) {
  const [labelWidth, setLabelWidth] = useState(150)
  const hasApplications = jobs.some(({ count }) => count > 0)
  return <section className="recruiter-card recruiter-dash-chart">
    <h2>Đơn theo từng tin</h2>
    {hasApplications ? <ResponsiveContainer width="100%" height={Math.max(minimumJobChartHeight, jobs.length * 44 + 32)}
      onResize={(width) => setLabelWidth(Math.min(216, Math.max(90, Math.round(width * .32))))}>
      <BarChart data={jobs} layout="vertical" margin={{ left: 8, right: 32 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 13, fill: 'var(--color-muted)' }} />
        <YAxis type="category" dataKey="title" width={labelWidth} interval={0} tickLine={false} tickMargin={12}
          tick={({ x, y, payload }) => <Text x={x} y={y} width={labelWidth - 20} maxLines={2} breakAll
            textAnchor="end" verticalAnchor="middle" fill="var(--color-ink)"
            style={{ fontSize: 13, fontFamily: 'Lexend, sans-serif' }}>{payload.value}</Text>} />
        <Tooltip contentStyle={{ whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 'min(280px, 65vw)' }} />
        <Bar dataKey="count" name="Đơn" fill="var(--color-primary-strong)" radius={[0, 4, 4, 0]}
          maxBarSize={32} isAnimationActive={false}>
          <LabelList dataKey="count" position="right" offset={7} fill="var(--color-ink)" fontSize={13} />
        </Bar>
      </BarChart>
    </ResponsiveContainer> : <EmptyState title={jobs.length ? 'Các tin hiện có chưa nhận đơn ứng tuyển.' : 'Chưa có đơn ứng tuyển cho tin nào.'} />}
    {jobs.length > 0 && <details className="recruiter-dash-job-data">
      <summary>Xem số đơn theo từng tin</summary>
      <table>
        <thead><tr><th scope="col">Tin tuyển dụng</th><th scope="col">Số đơn</th></tr></thead>
        <tbody>{jobs.map(({ id, title, count }, index) => <tr key={id ?? index}>
          <th scope="row">{title}</th><td>{count}</td>
        </tr>)}</tbody>
      </table>
    </details>}
  </section>
}

function Dashboard({ stats, jobs, queue }) {
  const statusData = Object.entries(stats.jobsByStatus || {})
  const applicationData = Object.entries(stats.applicationsByStatus || {}).map(([status, value]) => ({
    status, name: applicationStatuses[status] || status, value,
    color: applicationChartColors[status] || 'var(--color-muted)'
  }))
  const pieData = applicationData.filter(({ value }) => value > 0)
  const displayedApplications = applicationData.reduce((total, { value }) => total + value, 0)
  const hasTimeline = stats.timeline?.some(({ count }) => count > 0)

  return <div className="recruiter-dashboard-overview">
    <div className="recruiter-stat-grid">
      {dashboardMetrics.map(([label, value]) => <article key={label}><span>{label}</span><strong>{value(stats, statusData)}</strong></article>)}
    </div>
    <OverviewWorklist jobs={jobs} queue={queue} />
    <div className="recruiter-chart-grid">
      <section className="recruiter-card recruiter-dash-chart">
        <h2>Đơn ứng tuyển theo thời gian</h2>
        {hasTimeline ? <ResponsiveContainer width="100%" height={timelineHeight}>
          <BarChart data={stats.timeline} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--color-border)" />
            <XAxis dataKey="date" tickFormatter={(date) => formatStatsDate(date)} minTickGap={14} tick={{ fontSize: 13, fill: 'var(--color-muted)' }} />
            <YAxis allowDecimals={false} width={40} tick={{ fontSize: 13, fill: 'var(--color-muted)' }} />
            <Tooltip labelFormatter={(date) => formatStatsDate(date, true)} />
            <Bar dataKey="count" name="Đơn" fill="var(--color-primary)" radius={[4, 4, 0, 0]}
              maxBarSize={52} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer> : <EmptyState title={stats.timeline?.length ? 'Không có đơn trong các mốc thống kê.' : 'Chưa có đơn ứng tuyển theo thời gian.'} />}
      </section>
      <section className="recruiter-card recruiter-dash-chart">
        <h2>Tỉ lệ đơn theo trạng thái</h2>
        {pieData.length > 0 ? <ResponsiveContainer width="100%" height={statusChartHeight}>
          <PieChart>
            <Pie isAnimationActive={false} data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={statusChartRadius}
              stroke={pieData.length === 1 ? 'none' : 'var(--color-surface)'}>
              {pieData.map(({ status, color }) => <Cell key={status} fill={color} />)}
            </Pie>
            <Tooltip />
          </PieChart>
        </ResponsiveContainer> : <EmptyState title="Chưa có đơn để phân loại theo trạng thái." />}
        {applicationData.length > 0 && <div className="recruiter-dash-legend">
          <p>Tổng trong biểu đồ <strong>{displayedApplications}</strong></p>
          <ul aria-label="Số đơn theo trạng thái">
            {applicationData.map(({ status, name, value, color }) => <li key={status}>
              <span aria-hidden="true" style={{ backgroundColor: color }} />
              <span>{name}</span>
              <strong>{value}</strong>
            </li>)}
          </ul>
        </div>}
      </section>
    </div>
    <DashboardJobChart jobs={stats.applicationsByJob || []} />
    <section className="recruiter-card recruiter-dash-chart">
      <h2>Phân bổ tin theo trạng thái</h2>
      {statusData.length ? <div className="status-summary">
        {statusData.map(([status, value]) => <div key={status}>
          <strong>{value}</strong><span>{jobStatuses[status] || status}</span>
        </div>)}
      </div> : <EmptyState title="Chưa có tin tuyển dụng để thống kê." />}
    </section>
  </div>
}

export default function RecruiterDashboardPage() {
  const { session, logout } = useAuth()
  const sessionContext = session.context
  const navigate = useNavigate()
  const { key: locationKey } = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedSection = searchParams.get('section')
  const section = ['dashboard', 'jobs', 'applications', 'company'].includes(requestedSection) ? requestedSection : 'dashboard'
  const applicationId = section === 'applications' ? readApplicationId(searchParams) : null
  const detail = useRecruiterApplication(applicationId)
  const selectedApplication = detail.application
  const [stats, setStats] = useState(null)
  const [company, setCompany] = useState(null)
  const [companyReadError, setCompanyReadError] = useState('')
  const companyReadRef = useRef(0)
  const dashboardReadRef = useRef(0)
  const previousSection = useRef(section)
  const [editingCompany, setEditingCompany] = useState(false)
  const [verificationRequests, setVerificationRequests] = useState([])
  const verificationReadRef = useRef(0)
  const [refreshingCompany, setRefreshingCompany] = useState(false)
  const [companyRefreshError, setCompanyRefreshError] = useState('')
  const [requestingVerification, setRequestingVerification] = useState(false)
  const [jobs, setJobs] = useState([])
  const [skills, setSkills] = useState([])
  const [applicationListResult, setApplicationListResult] = useState(null)
  const [jobEditor, setJobEditor] = useState(null)
  const editingJob = jobEditor?.job
  const editorKey = jobEditor?.key
  const editorSequence = useRef(0)
  const activeEditor = useRef(null)
  const editorUrl = useRef(null)
  const editorUrlPendingFrom = useRef(null)
  const [jobDraft, setJobDraft] = useState(null)
  const applicationStatus = searchParams.get('status') || ''
  const applicationPage = searchParams.get('page')
  const applicationSort = searchParams.get('sort')
  const applicationJobId = searchParams.get('jobId')
  const applicationMinScore = searchParams.get('minScore')
  const applicationLimit = searchParams.get('limit')
  const applicationListQuery = useMemo(() => section === 'applications' ? {
    status: applicationStatus, page: applicationPage, sort: applicationSort,
    jobId: applicationJobId, minScore: applicationMinScore, limit: applicationLimit
  } : null, [section, applicationStatus, applicationPage, applicationSort, applicationJobId, applicationMinScore, applicationLimit])
  const applicationList = applicationListResult?.query === applicationListQuery ? applicationListResult : null
  const applicationListLoading = !applicationList || applicationList.status === 'loading'
  const [jobStatusFilter, setJobStatusFilter] = useState('')
  const [savedVersions, setSavedVersions] = useState({})
  const applicationRead = useRef(0)
  const [error, setErrorState] = useState('')
  const [notice, setNotice] = useState(null)
  const [websiteError, setWebsiteError] = useState('')
  const [taxCodeError, setTaxCodeError] = useState('')
  const [companySaveMessage, setCompanySaveMessage] = useState(null)
  const [savingCompany, setSavingCompany] = useState(false)
  const [loading, setLoading] = useState(true)
  const [suggestedCandidates, setSuggestedCandidates] = useState(null)
  const [pipelineJob, setPipelineJob] = useState(null)
  const suggestionRequest = useRef(0)
  const [jobsLoadFailed, setJobsLoadFailed] = useState(false)
  const [closePending, setClosePending] = useState(false)
  const closeInFlight = useRef(false)
  const [closingJob, setClosingJob] = useState(null)
  const [overviewQueue, setOverviewQueue] = useState({ applications: [], interviews: [], failed: [], loading: true })
  const [overviewRefresh, setOverviewRefresh] = useState(0)
  const confirmedCompany = companyReadError ? null : company
  const companyActive = confirmedCompany?.status === 'ACTIVE'
  const companyVerified = companyActive && confirmedCompany.verificationStatus === 'VERIFIED'
  const canSubmitJob = companyVerified || (companyActive && editingJob?.status === 'DRAFT' && editingJob.canSubmitDevDemo === true)
  const canSaveJob = companyActive && (!editingJob?.id || editingJob.status === 'DRAFT' || companyVerified)
  const suggestionsAvailable = section === 'jobs' && companyVerified && !editingJob
  const suggestionCompanyId = confirmedCompany?.id
  const suggestions = suggestionsAvailable && suggestedCandidates?.locationKey === locationKey &&
    suggestedCandidates.companyId === suggestionCompanyId ? suggestedCandidates : null
  if (suggestedCandidates && !suggestions) setSuggestedCandidates(null)

  const clearSuggestions = useCallback(() => {
    suggestionRequest.current += 1
    setSuggestedCandidates(null)
  }, [])
  useLayoutEffect(() => () => { suggestionRequest.current += 1 }, [locationKey, suggestionCompanyId, suggestionsAvailable])

  const setError = useCallback((message) => {
    setNotice(null)
    setErrorState(message)
  }, [])
  const clearActionFeedback = useCallback(() => {
    setError('')
    setNotice(null)
  }, [setError])
  const showActionError = useCallback((message) => {
    setNotice(null)
    setError(message || 'Không thể hoàn tất thao tác. Vui lòng thử lại.')
  }, [setError])
  const showActionNotice = useCallback((targetSection, text, targetApplicationId) => {
    setError('')
    setNotice({ section: targetSection, text, applicationId: targetApplicationId })
  }, [setError])

  const draftSessionId = session?.draftSessionId
  const draftUserId = session?.user?.id
  const draftCompanyId = company?.id
  const editingJobId = editingJob?.id
  const jobDraftScope = useCallback((jobId) => ({
    sessionId: draftSessionId,
    userId: draftUserId,
    companyId: draftCompanyId,
    jobId
  }), [draftCompanyId, draftSessionId, draftUserId])
  const restoreJobDraft = useCallback((jobId) => {
    const restored = readJobEditDraft(jobDraftScope(jobId))
    return restored ? { ...restored, recovered: true } : null
  }, [jobDraftScope])
  const handleJobDraftChange = useCallback((draft) => {
    if (!activeEditor.current || activeEditor.current.key !== editorKey) return
    setJobDraft(draft)
    if (!editingJobId) return
    const scope = jobDraftScope(editingJobId)
    if (draft.dirty) saveJobEditDraft(scope, draft)
    else deleteJobEditDraft(scope)
  }, [editingJobId, editorKey, jobDraftScope])
  const replaceEditorJobId = useCallback((jobId) => {
    const route = editorUrl.current
    if (route.jobId === jobId && editorUrlPendingFrom.current === null) return
    editorUrlPendingFrom.current = route.key
    route.setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('section', 'jobs')
      if (jobId) next.set('jobId', String(jobId))
      else next.delete('jobId')
      return next
    }, { replace: true })
  }, [])
  const setEditor = useCallback((job) => {
    const key = job ? ++editorSequence.current : null
    activeEditor.current = job ? { key, jobId: job.id ?? null } : null
    setJobEditor(job ? { key, job } : null)
    setJobDraft(job?.id ? restoreJobDraft(job.id) : null)
  }, [restoreJobDraft])
  function openJobEditor(job) {
    setEditor(job)
    replaceEditorJobId(job.id)
  }

  const urlJobId = Number(searchParams.get('jobId')) || null
  const urlJob = section === 'jobs' && urlJobId && company?.id ? jobs.find(job => job.id === urlJobId) : null
  useLayoutEffect(() => {
    const locationChanged = editorUrl.current?.key !== locationKey
    editorUrl.current = { key: locationKey, jobId: urlJobId, setSearchParams }
    // Local editor state may commit before React Router publishes the replacement URL.
    if (editorUrlPendingFrom.current === locationKey) return
    editorUrlPendingFrom.current = null
    if (section !== 'jobs') {
      if (activeEditor.current) setEditor(null)
    } else if (locationChanged && !urlJobId && activeEditor.current?.jobId === null) {
      setEditor(null)
    } else if (activeEditor.current?.jobId !== urlJobId && (activeEditor.current || urlJob)) {
      setEditor(urlJob || null)
    }
  }, [locationKey, section, setEditor, setSearchParams, urlJob, urlJobId])
  useLayoutEffect(() => () => { activeEditor.current = null }, [])

  const upsertJob = useCallback((updated) => {
    setJobs(current => current.some(job => job.id === updated.id)
      ? current.map(job => job.id === updated.id ? { ...job, ...updated } : job)
      : [updated, ...current])
  }, [])
  const acknowledgeJobWrite = useCallback((key, job) => {
    const editor = activeEditor.current
    if (!editor || editor.key !== key) return false
    const needsJobId = editor.jobId === null
    editor.jobId = job.id
    upsertJob(job)
    setJobEditor(current => current?.key === key ? { key, job: { ...current.job, ...job } } : current)
    if (needsJobId) replaceEditorJobId(job.id)
    return true
  }, [replaceEditorJobId, upsertJob])

  useEffect(() => {
    if (!jobDraft?.dirty) return undefined
    const warnBeforeUnload = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [jobDraft?.dirty])
  useEffect(() => {
    if (!editingJob?.id || !jobDraft?.dirty) return undefined
    const confirmLink = (event) => {
      if (!event.target.closest?.('a[href]') || window.confirm('Bạn có thay đổi chưa lưu. Bạn có muốn rời trang?')) return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('click', confirmLink, true)
    return () => document.removeEventListener('click', confirmLink, true)
  }, [editingJob?.id, jobDraft?.dirty])

  useEffect(() => {
    if (requestedSection === section) return
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('section', section)
      return next
    }, { replace: true })
  }, [requestedSection, section, setSearchParams])


  const applyCompany = useCallback((updated, read) => {
    if (read !== companyReadRef.current) return false
    setCompany(updated)
    setCompanyReadError('')
    return true
  }, [])

  const loadCompany = useCallback(async () => {
    if (!isCurrentSession(sessionContext)) return null
    const read = ++companyReadRef.current
    try {
      const updated = await recruiterApi.company()
      assertSessionContext(sessionContext)
      if (!applyCompany(updated, read)) return null
      return { updated, read }
    } catch (actionError) {
      if (!isCurrentSession(sessionContext) || actionError.code === 'STALE_SESSION' || read !== companyReadRef.current) return null
      const message = actionError.message || 'Không thể tải lại hồ sơ doanh nghiệp. Vui lòng thử lại.'
      setCompanyReadError(message)
      if (actionError.status === 401 || actionError.status === 403) {
        setCompany(null)
        setVerificationRequests([])
        verificationReadRef.current += 1
      }
      throw actionError
    }
  }, [applyCompany, sessionContext])

  const load = useCallback(async () => {
    if (!isCurrentSession(sessionContext)) return false
    const context = captureSessionContext()
    clearSuggestions()
    const read = ++dashboardReadRef.current
    setLoading(true)
    try {
      const profile = await loadCompany()
      assertSessionContext(context)
      if (read !== dashboardReadRef.current || !profile) return false
      const { updated, read: profileRead } = profile
      const [nextJobs, nextSkills] = await Promise.all([recruiterApi.jobs(), recruiterApi.skills()])
      assertSessionContext(context)
      const nextStats = updated.status === 'ACTIVE' && updated.verificationStatus === 'VERIFIED' ? await recruiterApi.stats() : null
      assertSessionContext(context)
      if (read !== dashboardReadRef.current) return false
      if (profileRead === companyReadRef.current) setStats(nextStats)
      setJobsLoadFailed(false)
      setJobs(nextJobs); setSkills(nextSkills); setError('')
      return true
    } catch (actionError) {
      if (!isCurrentSession(context) || actionError.code === 'STALE_SESSION' || read !== dashboardReadRef.current) return false
      setJobsLoadFailed(true)
      if (actionError.status === 401 || actionError.status === 403) {
        suggestionRequest.current += 1
        setSuggestedCandidates(null)
        setPipelineJob(null)
        setJobs([])
      }
      showActionError(actionError.message)
      return false
    } finally { if (isCurrentSession(context) && read === dashboardReadRef.current) setLoading(false) }
  }, [clearSuggestions, loadCompany, sessionContext, setError, showActionError])
  useEffect(() => { load() }, [load])
  const companyId = confirmedCompany?.id
  const needsVerificationHistory = companyActive && (section === 'company' || confirmedCompany.verificationStatus === 'REJECTED')
  const loadVerificationHistory = useCallback(async () => {
    if (!isCurrentSession(sessionContext)) return
    const read = ++verificationReadRef.current
    try {
      const requests = await recruiterApi.verificationRequests()
      assertSessionContext(sessionContext)
      if (read === verificationReadRef.current) setVerificationRequests(requests)
    } catch (actionError) {
      if (read === verificationReadRef.current) throw actionError
    }
  }, [sessionContext])
  useEffect(() => {
    if (!companyId || !needsVerificationHistory || (section === 'company' && previousSection.current !== section)) return
    let active = true
    loadVerificationHistory().catch((actionError) => {
      if (active && isCurrentSession(sessionContext) && actionError.code !== 'STALE_SESSION') setCompanyRefreshError(actionError.message)
    })
    return () => { active = false }
  }, [section, companyId, needsVerificationHistory, loadVerificationHistory, sessionContext])
  useEffect(() => {
    if (section !== 'dashboard' || !companyVerified) return undefined
    let active = true
    const timer = window.setTimeout(async () => {
      setOverviewQueue((current) => ({ ...current, loading: true, failed: [] }))
      const [applicationsResult, interviewsResult] = await Promise.allSettled([recruiterApi.applications({ limit: 5 }), recruiterInterviewsApi.list({ limit: 5 })])
      if (!active) return
      setOverviewQueue({
        applications: applicationsResult.status === 'fulfilled' ? applicationsResult.value.items || [] : [],
        interviews: interviewsResult.status === 'fulfilled' ? interviewsResult.value.items || [] : [],
        failed: [applicationsResult.status === 'rejected' && 'applications', interviewsResult.status === 'rejected' && 'interviews'].filter(Boolean),
        loading: false
      })
    }, 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [section, companyVerified, overviewRefresh])
  const loadApplications = useCallback(async () => {
    if (!applicationListQuery || !isCurrentSession(sessionContext)) return
    const version = ++applicationRead.current
    const isLatest = () => version === applicationRead.current && isCurrentSession(sessionContext)
    setApplicationListResult({ query: applicationListQuery, status: 'loading' })
    try {
      const result = await recruiterApi.applications(applicationListQuery)
      if (!Array.isArray(result?.items)) throw new Error('Phản hồi danh sách hồ sơ ứng tuyển không hợp lệ.')
      if (isLatest()) setApplicationListResult({ query: applicationListQuery, status: 'ready', items: result.items })
    } catch (requestError) {
      if (!isLatest()) return
      const denied = requestError.status === 401 || requestError.status === 403
      setApplicationListResult({
        query: applicationListQuery,
        status: denied ? 'denied' : 'error',
        needsVerification: requestError.status === 403 && requestError.code === 'COMPANY_VERIFICATION_REQUIRED',
        message: requestError.message
      })
    }
  }, [applicationListQuery, sessionContext])
  const applicationTransitions = useRecruiterApplicationTransitions({
    navigate,
    onError: showActionError,
    onReload: (id) => {
      detail.retry(id)
      return loadApplications()
    },
    onStart: clearActionFeedback,
    onUpdated: (updated, application) => {
      setApplicationListResult(current => current?.query === applicationListQuery && current.status === 'ready'
        ? { ...current, items: current.items.map(item => item.id === application.id ? mergeRecruiterApplication(item, updated) : item) }
        : current)
      detail.merge(application.id, updated)
      setSavedVersions(current => ({ ...current, [application.id]: (current[application.id] || 0) + 1 }))
      showActionNotice('applications', 'Đã cập nhật trạng thái hồ sơ.', application.id)
    }
  })
  useEffect(() => {
    if (section !== 'applications') return
    const timer = window.setTimeout(loadApplications, 0)
    return () => {
      window.clearTimeout(timer)
      applicationRead.current += 1
    }
  }, [section, loadApplications])
  function setApplicationQuery(key, value) {
    const previous = searchParams.getAll(key)
    if (value ? previous.length === 1 && previous[0] === String(value) : previous.length === 0) return
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, String(value))
    else next.delete(key)
    clearActionFeedback()
    setSearchParams(next)
  }
  function closeJobEditor(saved = false) {
    if (saved !== true && jobDraft?.dirty && !window.confirm('Bạn có thay đổi chưa lưu. Bạn có muốn đóng form?')) return
    const jobId = activeEditor.current?.jobId
    if (jobId) deleteJobEditDraft(jobDraftScope(jobId))
    setEditor(null)
    replaceEditorJobId(null)
  }
  const refreshCompanyProfile = useCallback(async () => {
    if (!isCurrentSession(sessionContext) || refreshingCompany || savingCompany || requestingVerification) return
    const context = captureSessionContext()
    setRefreshingCompany(true)
    setCompanyRefreshError('')
    setCompanySaveMessage(null)
    try {
      const [profile, history] = await Promise.allSettled([loadCompany(), loadVerificationHistory()])
      assertSessionContext(context)
      if (history.status === 'rejected' && history.reason.code === 'STALE_SESSION') return
      if (profile.status === 'rejected' || !profile.value) return
      const { updated, read } = profile.value
      if (read !== companyReadRef.current) return
      const verified = updated.status === 'ACTIVE' && updated.verificationStatus === 'VERIFIED'
      if (verified !== companyVerified) {
        const nextStats = verified ? await recruiterApi.stats() : null
        assertSessionContext(context)
        if (read === companyReadRef.current) setStats(nextStats)
      }
      if (read === companyReadRef.current && history.status === 'rejected') throw history.reason
    } catch (actionError) {
      if (isCurrentSession(context) && actionError.code !== 'STALE_SESSION') {
        setCompanyRefreshError(actionError.message || 'Không thể tải lại hồ sơ doanh nghiệp. Vui lòng thử lại.')
      }
    } finally {
      if (isCurrentSession(context)) setRefreshingCompany(false)
    }
  }, [companyVerified, loadCompany, loadVerificationHistory, refreshingCompany, requestingVerification, savingCompany, sessionContext])
  useEffect(() => {
    if (previousSection.current === section) return
    previousSection.current = section
    if (section !== 'company' || !company?.id) return
    const timer = window.setTimeout(() => { refreshCompanyProfile() }, 0)
    return () => window.clearTimeout(timer)
  }, [section, company?.id, refreshCompanyProfile])
  async function saveCompany(event) {
    event.preventDefault()
    if (refreshingCompany || savingCompany || !companyActive || company.verificationStatus === 'PENDING') return
    const formElement = event.currentTarget
    const websiteInput = formElement.elements.namedItem('website')
    const website = normalizeCompanyWebsite(websiteInput?.value)
    setWebsiteError(website.error)
    setTaxCodeError('')
    setCompanySaveMessage(null)
    setCompanyRefreshError('')
    clearActionFeedback()
    if (website.error) {
      websiteInput?.focus()
      return
    }
    const form = new FormData(formElement)
    const payload = Object.fromEntries([...form.entries()].map(([key, value]) => [key, value || undefined]))
    payload.website = website.value
    if (form.has('taxCode')) payload.taxCode = form.get('taxCode').trim() || null
    setSavingCompany(true)
    const read = ++companyReadRef.current
    try {
      const saved = await recruiterApi.updateCompany(payload)
      if (!applyCompany(saved, read)) return
      websiteInput.value = saved.website || ''
      setError('')
      setCompanySaveMessage({ type: 'success', text: 'Đã lưu hồ sơ doanh nghiệp.' })
      setEditingCompany(false)
    } catch (actionError) {
      if (read === companyReadRef.current) {
        if (actionError.details?.code === 'COMPANY_TAX_CODE_ALREADY_USED') {
          setTaxCodeError(actionError.message)
          formElement.elements.namedItem('taxCode')?.focus()
        } else {
          setCompanySaveMessage({ type: 'error', text: actionError.message || 'Không thể lưu hồ sơ doanh nghiệp. Vui lòng thử lại.' })
        }
      }
    } finally {
      setSavingCompany(false)
    }
  }
  async function requestCompanyVerification({ file, requestKey, proposal }) {
    if (requestingVerification || refreshingCompany || savingCompany || !companyActive) return false
    if (proposal) {
      if (!file || company.verificationStatus !== 'VERIFIED' || !company.legalVerification || company.legalVerification.pending) return false
    } else if (!['UNVERIFIED', 'REJECTED'].includes(company.verificationStatus)
      || !company.name?.trim()) return false
    verificationReadRef.current += 1
    clearActionFeedback()
    setRequestingVerification(true)
    setCompanySaveMessage(null)
    setCompanyRefreshError('')
    try {
      await recruiterApi.requestVerification(file, requestKey, company.verificationVersion, proposal)
      const [profile] = await Promise.all([loadCompany(), loadVerificationHistory()])
      if (profile?.read === companyReadRef.current) {
        setCompanySaveMessage({ type: 'success', text: profile.updated.verificationStatus === 'PENDING' || profile.updated.legalVerification?.pending
          ? 'Đã gửi yêu cầu xác minh. Hồ sơ đang chờ quản trị viên xét duyệt.'
          : 'Đã gửi yêu cầu xác minh.' })
      }
      return true
    } catch (actionError) {
      setCompanySaveMessage({ type: 'error', text: actionError.message })
      return false
    }
    finally { setRequestingVerification(false) }
  }
  async function uploadCompanyLogo(file) {
    if (!companyActive || company.verificationStatus === 'PENDING') return
    clearActionFeedback()
    setCompanySaveMessage(null)
    setCompanyRefreshError('')
    const read = ++companyReadRef.current
    try {
      if (applyCompany(await recruiterApi.uploadLogo(file), read)) setCompanySaveMessage({ type: 'success', text: 'Đã cập nhật biểu trưng doanh nghiệp.' })
    } catch (actionError) {
      if (read === companyReadRef.current) setCompanySaveMessage({ type: 'error', text: actionError.message })
    }
  }
  async function saveJob(payload, { newJob = false, expectedUpdatedAt } = {}) {
    const editor = activeEditor.current
    if (!canSaveJob || !editor || editor.key !== editorKey) return { ok: false }
    clearActionFeedback()
    try {
      if (editor.jobId) {
        if (Object.keys(payload).length) {
          const updated = await recruiterApi.updateJob(editor.jobId, { ...payload, expectedUpdatedAt })
          if (!acknowledgeJobWrite(editorKey, updated)) return
          if (!newJob) return { ok: true, job: updated }
        }
      } else {
        const created = await recruiterApi.createJob(payload)
        if (activeEditor.current !== editor) return
        upsertJob(created)
      }
      closeJobEditor(true)
      if (await load() && editorSequence.current === editorKey) showActionNotice('jobs', 'Đã lưu tin tuyển dụng.')
      return { ok: true }
    } catch (actionError) {
      if (activeEditor.current !== editor) return
      if (actionError.code === 'SCREENING_HISTORY_PROTECTED') return { screeningProtected: true }
      if (actionError.code === 'JOB_EDIT_CONFLICT') return { ok: false, conflict: true }
      if (actionError.jobCategoryField === 'jobCategoryId') return { categoryError: 'Chọn một ngành nghề đang sử dụng hoặc để trống nếu lưu nháp.' }
      showActionError(actionError.message)
      return { ok: false }
    }
  }
  const autoSaveJob = useCallback(async (payload, { expectedUpdatedAt } = {}) => {
    const editor = activeEditor.current
    if (!canSaveJob || !editor || editor.key !== editorKey) return { ok: false }
    clearActionFeedback()
    try {
      const saved = editor.jobId
        ? await recruiterApi.updateJob(editor.jobId, { ...payload, expectedUpdatedAt })
        : await recruiterApi.createJob(payload)
      if (acknowledgeJobWrite(editorKey, saved)) return saved
    } catch (actionError) {
      if (activeEditor.current !== editor) return
      if (actionError.code === 'SCREENING_HISTORY_PROTECTED') return { screeningProtected: true }
      if (actionError.code === 'JOB_EDIT_CONFLICT') return { ok: false, conflict: true }
      if (actionError.jobCategoryField === 'jobCategoryId') return { categoryError: 'Chọn một ngành nghề đang sử dụng hoặc để trống nếu lưu nháp.' }
      showActionError(actionError.message)
      return { ok: false }
    }
  }, [acknowledgeJobWrite, canSaveJob, clearActionFeedback, editorKey, showActionError])
  async function submitJob(payload, { expectedUpdatedAt, acknowledge } = {}) {
    const editor = activeEditor.current
    if (!canSubmitJob || !editor || editor.key !== editorKey) return { ok: false }
    clearActionFeedback()
    let version = expectedUpdatedAt
    let phase = editor.jobId ? 'update' : 'create'
    try {
      if (phase === 'create' || Object.keys(payload).length) {
        const savedDraft = phase === 'create'
          ? await recruiterApi.createJob({ ...payload, status: 'DRAFT' })
          : await recruiterApi.updateJob(editor.jobId, { ...payload, expectedUpdatedAt })
        if (activeEditor.current !== editor) return
        if (!savedDraft?.id || !savedDraft.updatedAt) return { submissionUnconfirmed: true }
        if (!acknowledgeJobWrite(editorKey, savedDraft)) return
        acknowledge(savedDraft)
        version = savedDraft.updatedAt
      }
      phase = 'submit'
      const submitted = await recruiterApi.submitJob(editor.jobId, version)
      if (activeEditor.current !== editor) return
      if (submitted?.id !== editor.jobId || submitted.status !== 'PENDING') return { submissionUnconfirmed: true }
      upsertJob(submitted)
      closeJobEditor(true)
      if (await load() && editorSequence.current === editorKey) showActionNotice('jobs', 'Đã gửi tin tuyển dụng để duyệt.')
      return { ok: true }
    } catch (actionError) {
      if (activeEditor.current !== editor) return
      if (actionError.code === 'SCREENING_HISTORY_PROTECTED') return { screeningProtected: true }
      if (actionError.code === 'JOB_EDIT_CONFLICT' || (phase === 'submit' && actionError.status === 409)) {
        return { conflict: true }
      }
      if (actionError.jobCategoryField === 'jobCategoryId') return { categoryError: categorySubmitMessage }
      if (phase !== 'update' && (!actionError.status || actionError.status >= 500)) {
        return { submissionUnconfirmed: true }
      }
      showActionError(actionError.message)
      return { ok: false }
    }
  }
  async function showSuggestions(job, params = {}) {
    if (!suggestionsAvailable || !isCurrentSession(sessionContext)) return
    const context = captureSessionContext()
    const request = ++suggestionRequest.current
    const current = () => request === suggestionRequest.current && isCurrentSession(context)
    const selection = { job, locationKey, companyId: suggestionCompanyId }
    clearActionFeedback()
    setSuggestedCandidates({ ...selection, pending: true })
    try {
      const result = await recruiterApi.recommendations(job.id, params)
      if (!current()) return
      if (result?.job?.id !== job.id || !Array.isArray(result.items)) throw new Error('Không thể xác nhận gợi ý của tin tuyển dụng này.')
      setSuggestedCandidates({ ...selection, items: result.items })
    } catch (actionError) {
      if (!current() || actionError.code === 'STALE_SESSION') return
      setSuggestedCandidates({ ...selection, error: actionError.message || 'Không thể tải gợi ý người tìm việc.' })
    }
  }
  function invalidateSuggestionFilters() {
    if (!suggestions || !isCurrentSession(sessionContext)) return
    suggestionRequest.current += 1
    setSuggestedCandidates({ job: suggestions.job, locationKey, companyId: suggestionCompanyId })
  }
  async function closeJob() {
    if (!companyVerified || !closingJob || closeInFlight.current) return
    closeInFlight.current = true
    setClosePending(true)
    clearActionFeedback()
    try { await recruiterApi.closeJob(closingJob.id, closingJob.updatedAt); setClosingJob(null); await load() }
    catch (actionError) { showActionError(actionError.message); setClosingJob(null) }
    finally { closeInFlight.current = false; setClosePending(false) }
  }
  const nav = [{ id: 'dashboard', label: 'Tổng quan' }, { id: 'jobs', label: 'Quản lý tin' }, { id: 'applications', label: 'Hồ sơ ứng tuyển' }, { id: 'company', label: 'Hồ sơ doanh nghiệp' }]
  const visibleApplications = (applicationList?.items || []).filter(item => !applicationStatus || item.status === applicationStatus)
  const sectionTitle = section === 'jobs' && editingJob
    ? editingJob.id ? 'Chỉnh sửa tin tuyển dụng' : 'Tạo tin tuyển dụng'
    : nav.find(item => item.id === section)?.label
  const refreshingDashboard = section === 'dashboard' && loading && Boolean(stats)
  const pageError = section === 'company' && companyReadError ? '' : companyReadError || error

  return <AppShell user={session.user} logout={logout} companyVerification={{ company: confirmedCompany, requests: verificationRequests,
    historyError: section !== 'company' && confirmedCompany?.verificationStatus === 'REJECTED' ? companyRefreshError : undefined }}><main className="recruiter-shell">
    {section === 'dashboard' && <span className="recruiter-dashboard-live" role="status">
      {refreshingDashboard ? 'Đang làm mới dữ liệu…' : loading ? 'Đang tải dữ liệu…' : ''}
    </span>}
    <section className="recruiter-main" aria-busy={loading || (section === 'applications' && applicationListLoading)}>
      <header className="recruiter-header">
        <div><p className="eyebrow">TRUNG TÂM TUYỂN DỤNG</p><h1>{sectionTitle}</h1></div>
        {section !== 'company' && <Button variant="secondary" onClick={() => {
          load()
          if (section === 'applications') loadApplications()
          setOverviewRefresh(value => value + 1)
        }}>
          <span aria-hidden="true">↻</span> {refreshingDashboard ? 'Đang làm mới…' : 'Làm mới'}
        </Button>}
      </header>
      {pageError && <div className="recruiter-alert ui-retry-banner" role="alert"><span>{pageError}</span>{pageError === interviewConflictMessage && <Link to="/recruiter/interviews">Quản lý lịch phỏng vấn</Link>}<Button variant="outline" disabled={loading} onClick={load}>Thử lại</Button></div>}
      {!pageError && notice?.section === section && (!notice.applicationId || notice.applicationId === selectedApplication?.id) && <p className="role-success ui-success-banner" role="status"><span aria-hidden="true">✓</span><span>{notice.text}</span></p>}
      {loading && !refreshingDashboard && !(section === 'jobs' && editingJob)
        ? section === 'dashboard' ? <DashboardLoading /> : <div className="admin-loading recruiter-loading" role="progressbar" aria-label="Đang tải dữ liệu">Đang tải dữ liệu...</div>
        : error && !company && !['applications', 'company'].includes(section) ? null : section === 'dashboard' ? companyVerified && stats ? <Dashboard stats={stats} jobs={jobs} queue={overviewQueue} /> : <section className="recruiter-card role-worklist-empty"><h2>Thống kê chưa sẵn sàng</h2><p>Xác minh doanh nghiệp để xem số liệu tuyển dụng.</p><Link to="/recruiter?section=company">Mở hồ sơ doanh nghiệp</Link></section> : section === 'jobs' ? <section className="recruiter-card">{editingJob ? <JobForm key={editorKey} companyName={company?.name} canSave={canSaveJob} canSubmit={canSubmitJob} initialJob={editingJob.id ? editingJob : null} initialDraft={jobDraft} onDraftChange={handleJobDraftChange} skills={skills} onSave={saveJob} onAutoSave={autoSaveJob} onSubmitForReview={submitJob} onCancel={closeJobEditor} /> : <RecruiterJobsList jobs={jobs} statuses={jobStatuses} filter={jobStatusFilter} onFilter={value => { setJobStatusFilter(value); clearSuggestions() }}
      company={confirmedCompany} loadFailed={jobsLoadFailed} onCreate={() => setEditor({})}
      onEdit={openJobEditor} onPipeline={setPipelineJob} onSuggest={showSuggestions} onClose={setClosingJob} />}
    {suggestions && <SuggestedCandidates key={suggestions.job.id} result={suggestions}
      onClose={clearSuggestions} onFilterChange={invalidateSuggestionFilters} onSearch={showSuggestions} />}{pipelineJob && companyVerified && <div className="pipeline-panel"><div className="section-heading"><h2>Quy trình tuyển dụng · {pipelineJob.title}</h2><Button variant="outline" onClick={() => setPipelineJob(null)}>Đóng</Button></div><JobPipeline key={pipelineJob.id} job={pipelineJob} error={error} onError={showActionError} onActionStart={clearActionFeedback} /></div>}</section> : section === 'applications' ? <section className="recruiter-card">
      <div className="section-heading">
        <h2>Hồ sơ ứng tuyển{confirmedCompany?.demoRecruitment && <small> · Trình diễn</small>}</h2>
        <Input as="select" label="Lọc hồ sơ theo trạng thái" value={applicationStatus} onChange={event => setApplicationQuery('status', event.target.value)}>
          <option value="">Tất cả trạng thái</option>
          {Object.entries(applicationStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Input>
      </div>
      {applicationListLoading ? <p role="progressbar" aria-label="Đang tải danh sách hồ sơ ứng tuyển">Đang tải danh sách hồ sơ ứng tuyển…</p>
        : applicationList.needsVerification ? <EmptyState title="Cần xác minh doanh nghiệp"
          description="Hãy hoàn tất xác minh doanh nghiệp để xem hồ sơ ứng tuyển."
          action={<Link className="ui-button ui-button-outline" to="/recruiter?section=company">Xem hồ sơ doanh nghiệp</Link>} />
        : applicationList.status === 'denied' ? <ErrorState title="Bạn chưa có quyền xem hồ sơ ứng tuyển"
          description={applicationList.message} />
        : applicationList.status === 'error' ? <ErrorState title="Không tải được danh sách hồ sơ ứng tuyển"
          description={applicationList.message} onRetry={loadApplications} />
        : visibleApplications.length === 0 ? <EmptyState title="Chưa có hồ sơ ứng tuyển phù hợp với bộ lọc." />
        : <div className="data-table-wrap" role="region" aria-label="Bảng hồ sơ ứng tuyển" tabIndex={0}>
          <table className="data-table">
            <thead><tr><th>Người tìm việc</th><th>Tin tuyển dụng</th><th>Trạng thái</th><th>Ngày nộp</th><th>Thao tác</th></tr></thead>
            <tbody>{visibleApplications.map(application => <tr key={application.id} className={selectedApplication?.id === application.id ? 'application-row-selected' : undefined}>
              <td><strong>{application.candidate.user.fullName}</strong><small>{application.candidate.user.email}</small></td>
              <td>{application.job.title}</td>
              <td><span className={`status-pill ${application.status.toLowerCase()}`}>{applicationStatuses[application.status]}</span></td>
              <td>{new Date(application.appliedAt).toLocaleDateString('vi-VN')}</td>
              <td><button className="table-link" onClick={() => setApplicationQuery('applicationId', application.id)}
                aria-current={selectedApplication?.id === application.id || undefined}>{selectedApplication?.id === application.id ? 'Đang xem' : 'Xem hồ sơ'}</button></td>
            </tr>)}</tbody>
          </table>
        </div>}
      {applicationId !== null && applicationList?.status !== 'denied' && <section className="candidate-detail recruiter-application-detail" aria-busy={detail.loading}>
      <button className="close-detail" aria-label="Đóng bảng chi tiết" onClick={() => setApplicationQuery('applicationId', null)}>×</button>
      {detail.loading && <p role="status">Đang tải chi tiết hồ sơ ứng tuyển…</p>}
      {detail.description && <ErrorState title="Chưa mở được hồ sơ ứng tuyển" description={detail.description} onRetry={detail.canRetry ? () => detail.retry() : undefined} />}
      {selectedApplication && <>
      <h2>{selectedApplication.candidate.user.fullName}</h2>
      <ApplicationContext application={selectedApplication} />
      <p>{[selectedApplication.candidate.user.email, selectedApplication.candidate.user.phone].filter(Boolean).join(' · ')}</p>
      <p>{selectedApplication.candidate.headline || 'Chưa cập nhật tiêu đề hồ sơ'}</p>
      <div className="candidate-skills">{(selectedApplication.candidate.skills ?? []).map(({ skill }) => <span key={skill.id}>{skill.name}</span>)}</div>
      <ApplicationIntroduction coverLetter={selectedApplication.coverLetter} />
      {!selectedApplication.resume && <p className="application-private-note">Hồ sơ này chưa đính kèm CV.</p>}
      {selectedApplication.resume?.availability === 'UNAVAILABLE' && <p className="application-private-note">CV không còn khả dụng</p>}
      <div className="application-contact-actions">{selectedApplication.resume && selectedApplication.resume.availability !== 'UNAVAILABLE' && <Button variant="outline" onClick={() => recruiterApi.downloadApplicationResume(selectedApplication.id, selectedApplication.resume.fileName).catch((err) => showActionError(err.message))}>Tải CV</Button>}
        {!selectedApplication.isDemoApplication && <Button variant="secondary" onClick={async () => { try { const conversation = await recruiterApi.createConversation(selectedApplication.id); navigate(`/messages?conversation=${conversation.id}`) } catch (actionError) { setError(actionError.message) } }}>Nhắn tin</Button>}
      </div>
      <ApplicationStatusEditor key={`${selectedApplication.id}:${savedVersions[selectedApplication.id] || 0}`} application={selectedApplication} submitting={applicationTransitions.dialogProps.submitting} onRequest={applicationTransitions.requestTransition} />
      </>}
    </section>}<ApplicationTransitionDialogs {...applicationTransitions.dialogProps} pending={applicationTransitions.dialogProps.pending?.application.id === applicationId ? applicationTransitions.dialogProps.pending : null} /></section> : <RecruiterCompanyPanel company={company} statusAvailable={Boolean(confirmedCompany)} requests={verificationRequests} editing={editingCompany} onEdit={(next) => { setTaxCodeError(''); setEditingCompany(next) }} onSave={saveCompany} onRefresh={company ? refreshCompanyProfile : load} refreshing={refreshingCompany || loading} refreshError={companyReadError || companyRefreshError} onRequestVerification={requestCompanyVerification} onUploadLogo={uploadCompanyLogo} saving={savingCompany} requesting={requestingVerification} websiteError={websiteError} taxCodeError={taxCodeError} onTaxCodeChange={() => setTaxCodeError('')} onWebsiteChange={() => { setWebsiteError(''); setCompanySaveMessage(null) }} onWebsiteBlur={(event) => setWebsiteError(normalizeCompanyWebsite(event.target.value).error)} feedback={companySaveMessage} assetUrl={ASSET_URL} />}</section></main>{closingJob && companyVerified && <Modal open title={`Đóng tin tuyển dụng: ${closingJob.title}`} onClose={() => { if (!closeInFlight.current) setClosingJob(null) }}><div className="recruiter-confirm"><p>Tin sẽ không còn hiển thị trên trang công khai. Bạn có muốn tiếp tục?</p><div className="recruiter-confirm-actions"><Button type="button" variant="outline" disabled={closePending} onClick={() => setClosingJob(null)}>Hủy</Button><Button type="button" variant="danger" disabled={closePending} onClick={closeJob}>Xác nhận đóng tin</Button></div></div></Modal>}</AppShell>}
