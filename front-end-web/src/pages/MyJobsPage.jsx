import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { applicationsApi, candidateApi, isCurrentSession, messagesApi } from '../services/api'
import { useAuth } from '../context/auth'
import AppShell from '../components/AppShell'
import CompanyLogo from '../components/CompanyLogo'
import ReapplyDialog, { ReapplyBlockedReason } from '../components/ReapplyDialog'
import { Badge, Button, EmptyState, ErrorState, Modal, Tabs } from '../components/ui'
import { canReapply, isReapplyHistoryEvent, terminalApplicationStatuses } from '../utils/applicationStatus'
import './my-jobs.css'

const statusLabels = { APPLIED: 'Đã nộp', REVIEWING: 'Đang xem xét', SHORTLISTED: 'Vào vòng trong', INTERVIEWING: 'Phỏng vấn', OFFERED: 'Đã đề nghị', ACCEPTED: 'Đã nhận', REJECTED: 'Từ chối', WITHDRAWN: 'Đã rút' }
const statusTones = { APPLIED: 'primary', REVIEWING: 'warning', SHORTLISTED: 'primary', INTERVIEWING: 'primary', OFFERED: 'success', ACCEPTED: 'success', REJECTED: 'danger', WITHDRAWN: 'default' }
const employmentLabels = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }

function ApplicationTime({ value, showTime = false }) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return showTime ? 'Chưa cập nhật thời gian' : 'Chưa cập nhật ngày nộp'
  return <>{!showTime && 'Nộp ngày '}<time dateTime={date.toISOString()}>{showTime ? date.toLocaleString('vi-VN') : date.toLocaleDateString('vi-VN')}</time></>
}

function JobSummary({ job, application }) {
  return <div className="my-job-summary">
    <CompanyLogo company={job?.company} className="my-job-logo" decorative />
    <div className="my-job-summary-copy">
      <h2>{job?.title || 'Chưa cập nhật tên việc làm'}</h2>
      <p>{job?.company?.name || 'Chưa cập nhật doanh nghiệp'} · {job?.location || 'Chưa cập nhật địa điểm'}</p>
      <div className="my-job-meta">
        <span>{employmentLabels[job?.employmentType] || 'Chưa cập nhật hình thức'}</span>
        {application && <span><ApplicationTime value={application.appliedAt} /></span>}
      </div>
    </div>
  </div>
}

function ApplicationCard({ application, conversation, onWithdraw, onReapply }) {
  const mayReapply = canReapply(application)
  return <article className="my-job-card application-job-card">
    <div className="application-card-heading">
      <JobSummary job={application.job} application={application} />
      <Badge tone={statusTones[application.status]}>{application.status === 'APPLIED' ? 'Đã ứng tuyển' : statusLabels[application.status] || 'Trạng thái khác'}</Badge>
    </div>
    {application.history?.length > 0 && <ol className="my-job-timeline" role="list" aria-label="Lịch sử trạng thái">
      {application.history.map((event) => <li key={event.id}>
        <span className="my-job-timeline-marker" aria-hidden="true" />
        <div className="my-job-timeline-copy">
          <strong>{isReapplyHistoryEvent(event) ? 'Ứng tuyển lại' : statusLabels[event.toStatus] || 'Trạng thái khác'}</strong>
          <small><ApplicationTime value={event.createdAt} showTime /></small>
          {event.note && <p>{event.note}</p>}
        </div>
      </li>)}
    </ol>}
    <ReapplyBlockedReason code={application.reapply?.blockedReason} />
    <div className="my-job-actions">
      {mayReapply && <Button onClick={event => onReapply(application, event.currentTarget)}>Ứng tuyển lại</Button>}
      <Link className={`ui-button ui-button-${mayReapply ? 'secondary' : 'primary'}`} to={`/jobs/${application.jobId}`}>Xem tin tuyển dụng</Link>
      {conversation && <Link className="ui-button ui-button-secondary" to={`/messages?conversation=${conversation.id}`}>Xem trao đổi</Link>}
      {!terminalApplicationStatuses.includes(application.status) && <Button variant="danger-soft" disabled={application.statusVersion === null}
        onClick={() => onWithdraw(application)}>Rút hồ sơ</Button>}
    </div>
  </article>
}

function EmptyJobs({ tab }) {
  return <EmptyState title={tab === 'saved' ? 'Bạn chưa lưu việc làm nào' : 'Bạn chưa có đơn ứng tuyển'} description={tab === 'saved' ? 'Lưu những việc phù hợp để xem lại và ứng tuyển sau.' : 'Khám phá việc làm đang tuyển và gửi hồ sơ nhanh chóng.'} action={<Link className="ui-button ui-button-primary" to="/jobs">Tìm việc làm</Link>} />
}

function WithdrawConfirm({ application, pending, onCancel, onConfirm }) {
  return <Modal open={Boolean(application)} title="Rút hồ sơ ứng tuyển" onClose={onCancel}>
    <p>Bạn muốn rút hồ sơ ứng tuyển cho vị trí <strong>{application?.job?.title}</strong>?</p>
    <p>CV đã gửi vẫn được giữ trong lịch sử ứng tuyển. Nhà tuyển dụng của công ty đã nhận hồ sơ vẫn có thể xem và tải bản CV đó theo quyền hiện hành.</p>
    <div className="ui-confirm-actions">
      <Button variant="secondary" onClick={onCancel} disabled={pending}>Giữ đơn</Button>
      <Button variant="danger" onClick={onConfirm} disabled={pending}>{pending ? 'Đang rút hồ sơ...' : 'Xác nhận rút'}</Button>
    </div>
  </Modal>
}

export default function MyJobsPage() {
  const { session, logout } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'applied' ? 'applied' : 'saved'
  const [saved, setSaved] = useState([])
  const [applications, setApplications] = useState([])
  const [conversations, setConversations] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadedContext, setLoadedContext] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [removingId, setRemovingId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [withdrawTarget, setWithdrawTarget] = useState(null)
  const [withdrawPending, setWithdrawPending] = useState(false)
  const [reapplyTarget, setReapplyTarget] = useState(null)

  useEffect(() => {
    let active = true
    Promise.all([candidateApi.savedJobs(), applicationsApi.list(), messagesApi.list().catch(() => [])])
      .then(([savedItems, applicationItems, conversationItems]) => {
        if (!active || !isCurrentSession(session.context)) return
        setSaved(savedItems)
        setApplications(applicationItems)
        setConversations(conversationItems)
        setLoadedContext(session.context)
        setLoadError('')
      })
      .catch((requestError) => { if (active && isCurrentSession(session.context)) setLoadError(requestError.message || 'Vui lòng thử lại.') })
      .finally(() => { if (active && isCurrentSession(session.context)) setLoading(false) })
    return () => { active = false }
  }, [loadAttempt, session.context])

  function retryLoad() {
    setLoadError('')
    setLoading(true)
    setLoadAttempt((current) => current + 1)
  }

  async function removeSaved(jobId) {
    setRemovingId(jobId)
    setError('')
    setMessage('')
    try { await candidateApi.unsaveJob(jobId); setSaved((current) => current.filter((item) => item.jobId !== jobId)); setMessage('Đã bỏ lưu việc làm.') } catch (requestError) { setError(requestError.message) }
    finally { setRemovingId(null) }
  }

  async function withdraw({ application, context }) {
    if (!application || !isCurrentSession(context)) return
    setWithdrawPending(true)
    setError('')
    setMessage('')
    try {
      const updated = await applicationsApi.withdraw(application.id, application.status, application.statusVersion)
      if (!isCurrentSession(context)) return
      setApplications((current) => current.map((item) => item.id === application.id
        ? { ...item, ...updated, statusVersion: null, reapply: null, history: updated.history ?? item.history } : item))
      if (!updated.history) {
        try {
          const items = await applicationsApi.list()
          if (isCurrentSession(context)) setApplications(items)
        } catch {
          if (isCurrentSession(context)) setError('Chưa tải được lịch sử mới nhất. Hãy tải lại trang để xem lịch sử.')
        }
      }
      if (isCurrentSession(context)) setMessage('Đã rút đơn ứng tuyển.')
    } catch (requestError) {
      if (!isCurrentSession(context)) return
      if (requestError.status === 409) {
        try {
          const items = await applicationsApi.list()
          if (isCurrentSession(context)) {
            setApplications(items)
            setError('Trạng thái đơn ứng tuyển đã thay đổi. Dữ liệu mới nhất đã được tải lại.')
          }
        } catch (reloadError) {
          if (isCurrentSession(context)) setError(`Trạng thái đơn ứng tuyển đã thay đổi nhưng chưa thể tải lại dữ liệu: ${reloadError.message}`)
        }
      } else setError(requestError.message)
    } finally {
      setWithdrawPending(false)
      if (isCurrentSession(context)) setWithdrawTarget(null)
    }
  }

  function refreshReapply(application) {
    const context = session.context
    if (application) setApplications(current => current.map(item => item.id === application.id ? { ...item, ...application } : item))
    applicationsApi.list().then(items => {
      if (isCurrentSession(context)) setApplications(items)
    }).catch(() => {
      if (isCurrentSession(context)) setError('Chưa tải được lịch sử mới nhất. Hãy tải lại trang để xem lịch sử.')
    })
  }

  function confirmReapply(application) {
    setReapplyTarget(null)
    setMessage('Đã ứng tuyển lại thành công.')
    refreshReapply(application)
  }

  const showingSaved = tab === 'saved'
  const hasCurrentData = loadedContext === session.context
  const items = hasCurrentData ? (showingSaved ? saved : applications) : []
  const busy = loading || (!hasCurrentData && !loadError)

  return <AppShell user={session.user} logout={logout}>
    <main className="candidate-page my-jobs-page">
      <header className="simple-page-header">
        <div>
          <Link to="/jobs">← Tìm việc</Link>
          <h1>Việc của tôi</h1>
          <p>Theo dõi việc đã lưu và tiến độ từng hồ sơ ứng tuyển.</p>
        </div>
      </header>
      <Tabs value={tab} onChange={(value) => setSearchParams({ tab: value })} label="Việc của tôi" items={[
        { value: 'saved', label: hasCurrentData ? `Đã lưu (${saved.length})` : 'Đã lưu' },
        { value: 'applied', label: hasCurrentData ? `Đã ứng tuyển (${applications.length})` : 'Đã ứng tuyển' }
      ]} />
      {error && <div className="my-jobs-action-error" role="alert">{error}</div>}
      {message && <div className="board-message ui-success-banner my-jobs-feedback" role="status"><span aria-hidden="true">✓</span><span>{message}</span></div>}

      <section className="my-jobs-list" role="tabpanel" aria-label={showingSaved ? 'Đã lưu' : 'Đã ứng tuyển'} aria-busy={busy}>
        {busy ? <p className="my-jobs-loading" role="status">Đang tải việc làm của bạn...</p>
          : loadError ? <ErrorState title="Chưa tải được việc của bạn" description={loadError} onRetry={retryLoad} />
          : !items.length ? <EmptyJobs tab={tab} />
          : showingSaved ? saved.map(({ jobId, job }) => <article className="my-job-card saved-job-card" key={jobId}>
            <JobSummary job={job} />
            <div className="my-job-actions">
              <Link className="ui-button ui-button-primary" to={`/jobs/${jobId}`}>{applications.some((item) => item.jobId === jobId) ? 'Xem tin tuyển dụng' : 'Xem và ứng tuyển'}</Link>
              <Button variant="outline" disabled={removingId === jobId} onClick={() => removeSaved(jobId)}>{removingId === jobId ? 'Đang bỏ lưu...' : 'Bỏ lưu'}</Button>
            </div>
          </article>) : applications.map((application) => <ApplicationCard
            key={application.id}
            application={application}
            conversation={conversations.find((item) => item.applicationId === application.id)}
            onWithdraw={item => setWithdrawTarget({ application: item, context: session.context })}
            onReapply={(item, opener) => {
              setMessage('')
              setError('')
              setReapplyTarget({ application: item, opener, context: session.context })
            }}
          />)}
      </section>
    </main>
    <WithdrawConfirm application={withdrawTarget?.context === session.context ? withdrawTarget?.application : null}
      pending={withdrawPending} onCancel={() => { if (!withdrawPending) setWithdrawTarget(null) }}
      onConfirm={() => { if (withdrawTarget) withdraw(withdrawTarget) }} />
    {reapplyTarget?.context === session.context && reapplyTarget &&
      <ReapplyDialog target={reapplyTarget} onClose={() => setReapplyTarget(null)} onConfirmed={confirmReapply} onRefresh={refreshReapply} />}
  </AppShell>
}
