import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import SharedCompanyLogo from '../components/CompanyLogo'
import { Badge, Button, EmptyState, Modal, Tabs, Toast } from '../components/ui'
import { useAuth } from '../context/auth'
import { useNotifications } from '../context/notifications'
import { candidateApi } from '../services/api'
import './invitations.css'

const statusLabels = { PENDING: 'Đang chờ', ACCEPTED: 'Đã chấp nhận', DECLINED: 'Đã từ chối', APPLIED: 'Đã ứng tuyển', UNAVAILABLE: 'Không còn khả dụng' }
const statusTones = { PENDING: 'warning', ACCEPTED: 'success', APPLIED: 'success', UNAVAILABLE: 'warning' }
const filters = [['', 'Tất cả'], ['PENDING', 'Chưa phản hồi'], ['ACCEPTED', 'Đã chấp nhận'], ['DECLINED', 'Đã từ chối']]
const emptyList = { items: [], totalPages: 0, pendingCount: 0 }
const disclosure = 'Khi chấp nhận, bạn cho phép nhà tuyển dụng đã gửi lời mời xem thông tin liên hệ trong phạm vi tin tuyển dụng này, khi các điều kiện chia sẻ còn được đáp ứng.'

export default function CandidateInvitationsPage() {
  const { session, logout } = useAuth()
  return <AppShell user={session.user} logout={logout}><InvitationInbox key={session.user.id} /></AppShell>
}

function InvitationInbox() {
  const navigate = useNavigate()
  const { id: routeId } = useParams()
  const { refresh: refreshNotifications } = useNotifications()
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [list, setList] = useState(null)
  const [detail, setDetail] = useState(null)
  const [localId, setLocalId] = useState('')
  const [detailTrigger, setDetailTrigger] = useState(null)
  const [confirmation, setConfirmation] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState(null)
  const responseLock = useRef(false)
  const id = routeId || localId
  const listKey = [status, page, revision].join(':')
  const detailKey = id && id + ':' + revision
  const currentDetailKey = useRef(detailKey)
  const data = list?.key === listKey ? list.data || emptyList : emptyList
  const error = list?.key === listKey ? list.error : null
  const loading = list?.key !== listKey
  const selected = detail?.key === detailKey ? detail.data : null
  const detailError = detail?.key === detailKey ? detail.error : null
  const activeConfirmation = confirmation?.key === detailKey ? confirmation : null
  const reload = () => setRevision((value) => value + 1)

  useLayoutEffect(() => {
    currentDetailKey.current = detailKey
    return () => { currentDetailKey.current = null }
  }, [detailKey])

  useEffect(() => {
    const controller = new AbortController()
    candidateApi.invitations({ page, limit: 8, status }, { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setList({ key: listKey, data: response }) })
      .catch((requestError) => { if (!controller.signal.aborted) setList({ key: listKey, error: requestError.message }) })
    return () => controller.abort()
  }, [listKey, page, status])

  useEffect(() => {
    if (!id) return undefined
    const controller = new AbortController()
    candidateApi.invitation(id, { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setDetail({ key: detailKey, data: response }) })
      .catch((requestError) => { if (!controller.signal.aborted) setDetail({ key: detailKey, error: requestError.message }) })
    return () => controller.abort()
  }, [detailKey, id])

  function open(invitation, trigger) {
    setDetail(null)
    setDetailTrigger(trigger)
    setLocalId(String(invitation.id))
  }

  function close() {
    if (submitting) return
    setDetail(null)
    setConfirmation(null)
    setLocalId('')
    if (routeId) navigate('/invitations', { replace: true })
  }

  async function respond() {
    if (!selected || !activeConfirmation || responseLock.current) return
    const requested = activeConfirmation.status
    if (requested === 'ACCEPTED' ? selected.isActionable !== true : selected.canDecline !== true) return
    responseLock.current = true
    setSubmitting(true)
    setToast(null)
    try {
      const updated = await candidateApi.respondToInvitation(selected.id, requested)
      if (currentDetailKey.current !== detailKey) return
      if (updated?.status !== requested) throw new Error('Không thể xác nhận phản hồi lời mời.')
      setConfirmation(null)
      setToast({ type: 'success', message: updated.idempotent ? 'Lời mời này đã được phản hồi trước đó.'
        : requested === 'ACCEPTED' ? 'Bạn đã chấp nhận lời mời.' : 'Bạn đã từ chối lời mời.' })
      reload()
      void refreshNotifications({ silent: true })
    } catch (requestError) {
      if (currentDetailKey.current !== detailKey) return
      setConfirmation(null)
      setToast({ type: 'error', message: requestError.message })
      reload()
    } finally {
      responseLock.current = false
      setSubmitting(false)
    }
  }

  return <>
    <main className="invitations-page">
      <header className="invitations-header"><div><p className="invitations-eyebrow">CƠ HỘI DÀNH CHO BẠN</p><h1>Lời mời tuyển dụng</h1><p>Xem và phản hồi lời mời trực tiếp từ nhà tuyển dụng.</p></div><span className="pending-summary">{data.pendingCount} chưa phản hồi</span></header>
      <Tabs label="Lọc lời mời" value={status} onChange={(value) => { setStatus(value); setPage(1) }} items={filters.map(([value, label]) => ({
        value, label: value === 'PENDING' && data.pendingCount ? label + ' (' + data.pendingCount + ')' : label
      }))} />
      {error && <div className="invitation-error" role="alert"><span>{error}</span><Button type="button" variant="outline" onClick={reload}>Thử lại</Button></div>}
      {loading ? <div className="invitation-list" role="status" aria-label="Đang tải lời mời">{[1, 2, 3].map((item) => <div className="invitation-skeleton" key={item} />)}</div> : data.items.length ? <div className="invitation-list">{data.items.map((invitation) =>
        <article className="invitation-card" key={invitation.id}>
          <CompanyLogo company={invitation.job.company} /><div className="invitation-copy"><div><InvitationBadge invitation={invitation} />{invitation.unavailableReason && <span className="invitation-unavailable">{invitation.unavailableReason}</span>}</div>
            <h2>{invitation.job.title}</h2><Link to={'/companies/' + invitation.job.company.id}>{invitation.job.company.name}</Link><p>{invitation.message || 'Nhà tuyển dụng mời bạn ứng tuyển.'}</p>
            <small>Gửi ngày {new Date(invitation.createdAt).toLocaleDateString('vi-VN')}</small></div>
          <Button type="button" variant="secondary" className="invitation-detail-button" onClick={(event) => open(invitation, event.currentTarget)}>Xem chi tiết</Button>
        </article>)}</div> : !error && <div className="invitation-empty"><EmptyState title="Chưa có lời mời phù hợp"
          description={status ? 'Chọn trạng thái khác để xem lời mời.' : 'Các lời mời từ nhà tuyển dụng sẽ xuất hiện tại đây.'}
          action={!status && <Link className="ui-button ui-button-secondary" to="/jobs">Khám phá việc làm</Link>} /></div>}
      {data.totalPages > 1 && <nav className="invitation-pagination" aria-label="Phân trang lời mời">
        <Button type="button" variant="outline" className="ui-button-compact" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Trang trước</Button>
        <span>Trang {page} / {data.totalPages}</span>
        <Button type="button" variant="outline" className="ui-button-compact" disabled={page >= data.totalPages || loading} onClick={() => setPage(page + 1)}>Trang sau</Button></nav>}
    </main>
    <Modal open={Boolean(id)} title="Chi tiết lời mời" onClose={close} returnFocusTo={detailTrigger}>
      {detailError ? <div className="invitation-error" role="alert"><span>{detailError}</span><Button variant="outline" onClick={reload}>Thử lại</Button></div>
        : selected ? <InvitationDetail invitation={selected} onRespond={(status, trigger) => { setToast(null); setConfirmation({ status, trigger, key: detailKey }) }} />
          : <p role="status">Đang tải lời mời…</p>}
    </Modal>
    <Modal open={Boolean(activeConfirmation)} title={activeConfirmation?.status === 'ACCEPTED' ? 'Chấp nhận lời mời?' : 'Từ chối lời mời?'}
      onClose={() => !submitting && setConfirmation(null)} returnFocusTo={activeConfirmation?.trigger}>
      {activeConfirmation?.status === 'ACCEPTED' ? <><p>{disclosure}</p><p>Chấp nhận lời mời chưa phải là ứng tuyển và không tự động chia sẻ CV.</p></>
        : <p>Bạn sẽ không thể đổi lại phản hồi sau khi xác nhận.</p>}
      <div className="invitation-confirm-actions"><Button type="button" variant="outline" disabled={submitting} onClick={() => setConfirmation(null)}>Quay lại</Button>
        <Button type="button" variant={activeConfirmation?.status === 'DECLINED' ? 'danger' : 'primary'} disabled={submitting} onClick={respond}>{submitting ? 'Đang xử lý…' : 'Xác nhận'}</Button></div>
    </Modal>
    <Toast message={toast?.message} type={toast?.type} onClose={() => setToast(null)} />
  </>
}

function InvitationBadge({ invitation }) {
  const displayed = invitation.displayStatus ?? invitation.status
  return <Badge tone={statusTones[displayed] || 'default'}>{statusLabels[displayed] || 'Lời mời'}</Badge>
}

function CompanyLogo({ company }) {
  return <SharedCompanyLogo company={company} className="invitation-logo" fallbackClassName="fallback" />
}

function InvitationDetail({ invitation, onRespond }) {
  return <div className="invitation-detail"><CompanyLogo company={invitation.job.company} /><div><InvitationBadge invitation={invitation} /><h3>{invitation.job.title}</h3><p className="invitation-company">{invitation.job.company.name}</p></div>
    <dl><div><dt>Địa điểm</dt><dd>{invitation.job.location || 'Chưa cập nhật'}</dd></div><div><dt>Ngày gửi</dt><dd>{new Date(invitation.createdAt).toLocaleString('vi-VN')}</dd></div></dl>
    <div className="invitation-message"><strong>Lời nhắn</strong><p>{invitation.message || 'Nhà tuyển dụng mời bạn ứng tuyển.'}</p></div>
    {invitation.unavailableReason && <p className="invitation-warning" role="status">{invitation.unavailableReason}</p>}
    <div className="invitation-detail-actions">
      {invitation.canApply === true && <Link to={'/jobs/' + invitation.job.id + '#continue-apply'}>Ứng tuyển</Link>}
      {invitation.canDecline === true && <Button type="button" variant="danger-soft" onClick={(event) => onRespond('DECLINED', event.currentTarget)}>Từ chối</Button>}
      {invitation.isActionable === true && <Button type="button" onClick={(event) => onRespond('ACCEPTED', event.currentTarget)}>Chấp nhận</Button>}
    </div>
  </div>
}
