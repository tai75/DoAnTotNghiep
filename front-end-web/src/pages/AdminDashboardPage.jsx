import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { Badge as UiBadge, Button, EmptyState, Input, Modal, Skeleton, Toast } from '../components/ui'
import CompanyLogo from '../components/CompanyLogo'
import AdminVerificationDetail from './AdminVerificationDetail'
import { useAuth } from '../context/auth'
import { adminApi } from '../services/api'
import AdminCharts from '../components/AdminCharts'
import AdminJobDetail, { AdminJobBadge } from '../components/AdminJobDetail'
import { AdminUserDetail, AdminUserStatusModal, UserRoleBadge, UserStatusBadge } from '../components/AdminUserDetail'
import { buildAdminChartData, hasValidAdminKpis } from '../utils/adminChartData'
import { auditActionLabel, auditEntityLabel, formatAdminTimestamp } from '../utils/adminAuditDisplay'
import './admin-audit.css'
import './admin-company.css'

const sections = [['overview', 'Tổng quan'], ['verification', 'Xác minh doanh nghiệp'], ['jobs', 'Tin tuyển dụng'], ['companies', 'Doanh nghiệp'], ['reports', 'Báo cáo vi phạm'], ['users', 'Tài khoản'], ['reviews', 'Đánh giá'], ['audit', 'Nhật ký kiểm toán']]
const labels = { ACTIVE: 'Đang hoạt động', INACTIVE: 'Chưa kích hoạt', BANNED: 'Đã khóa', SUSPENDED: 'Đã đình chỉ', DRAFT: 'Bản nháp', PENDING: 'Chờ xử lý', PUBLISHED: 'Đã đăng', CLOSED: 'Đã đóng', REJECTED: 'Đã từ chối', REVIEWING: 'Đang xem xét', RESOLVED: 'Đã giải quyết', APPROVED: 'Đã duyệt', CANDIDATE: 'Người tìm việc', RECRUITER: 'Nhà tuyển dụng', ADMIN: 'Quản trị viên', JOB: 'Tin tuyển dụng', COMPANY: 'Doanh nghiệp', SPAM: 'Nội dung rác', MISLEADING: 'Thông tin sai lệch', DISCRIMINATION: 'Phân biệt đối xử', FRAUD: 'Dấu hiệu lừa đảo', OTHER: 'Lý do khác' }
const fmt = (value) => value ? new Date(value).toLocaleString('vi-VN') : 'Chưa cập nhật'
const emptyFilters = () => ({ search: '', status: '', role: '', targetType: '', entity: '', page: 1, limit: 20 })
const defaultFilters = emptyFilters()
const verificationStatuses = [['', 'Chờ xử lý'], ['APPROVED', 'Đã duyệt'], ['REJECTED', 'Đã từ chối']]
const verificationKinds = {
  INITIAL: 'Xác minh lần đầu',
  SUPPLEMENT: 'Bổ sung hồ sơ pháp lý',
  NAME_CHANGE: 'Đề nghị đổi tên đã xác minh',
}

function hasIncompleteInitialEvidence(request) {
  return (request.kind ?? 'INITIAL') === 'INITIAL' && (!request.companyName?.trim() || !request.address?.trim()
    || !/^\d{10}(?:-\d{3})?$/.test(request.taxCode?.trim() ?? '') || !request.licenseFileName?.trim())
}

const moderationLabels = {
  verification: {
    APPROVED: ['Duyệt xác minh doanh nghiệp', 'Duyệt xác minh'],
    REJECTED: ['Từ chối xác minh doanh nghiệp', 'Từ chối xác minh']
  },
  job: {
    PUBLISHED: ['Duyệt tin tuyển dụng', 'Duyệt tin'],
    REJECTED: ['Từ chối tin tuyển dụng', 'Từ chối tin']
  },
  report: {
    REVIEWING: ['Xem xét báo cáo vi phạm', 'Bắt đầu xem xét'],
    RESOLVED: ['Giải quyết báo cáo vi phạm', 'Đánh dấu đã giải quyết'],
    REJECTED: ['Từ chối báo cáo vi phạm', 'Từ chối báo cáo']
  },
  review: {
    APPROVED: ['Duyệt đánh giá doanh nghiệp', 'Duyệt đánh giá'],
    REJECTED: ['Từ chối đánh giá doanh nghiệp', 'Từ chối đánh giá']
  }
}
const moderationTones = { PENDING: 'warning', REVIEWING: 'warning', REJECTED: 'danger', APPROVED: 'success', PUBLISHED: 'success', RESOLVED: 'success' }
const reviewStatuses = [['PENDING', 'Chờ kiểm duyệt'], ['APPROVED', 'Đã duyệt'], ['REJECTED', 'Bị từ chối']]
const reportTarget = (item) => item.job?.title || item.company?.name
const kpiDescription = 'Dữ liệu hệ thống hiện tại'
const kpiGroups = [
  { key: 'operations', title: 'Quy mô và vận hành', metrics: [
    ['pendingJobs', 'Tin chờ duyệt'], ['jobs', 'Tin tuyển dụng'], ['applications', 'Lượt ứng tuyển'], ['users', 'Tổng tài khoản']
  ] },
  { key: 'participants', title: 'Thành phần tham gia', metrics: [
    ['candidates', 'Người tìm việc'], ['recruiters', 'Nhà tuyển dụng'], ['companies', 'Doanh nghiệp']
  ] }
]

function AdminKpis({ stats }) {
  return <div className="stat-grid admin-kpis">
    <p className="admin-kpi-description">{kpiDescription}</p>
    {kpiGroups.map(({ key, title, metrics }) => <div className="admin-kpi-group" key={key}>
      <h2>{title}</h2>
      <div className={`admin-kpi-row admin-kpi-row--${key}`}>
        {metrics.map(([field, label]) => <article className="stat-card" key={field}>
          <span>{label}</span>
          <strong>{stats[field]}</strong>
          <small>{kpiDescription}</small>
        </article>)}
      </div>
    </div>)}
  </div>
}

function Badge({ status }) { return <span className={`status-pill ${String(status).toLowerCase()}`}>{labels[status] || status}</span> }
function Table({ headings, children, className = '' }) { return <div className="data-table-wrap" role="region" aria-label={`Bảng ${headings.join(', ')}`} tabIndex={0}><table className={`data-table ${className}`.trim()}><thead><tr>{headings.map((item) => <th key={item} scope="col">{item}</th>)}</tr></thead><tbody>{children}</tbody></table></div> }
function Pager({ value, onPage }) {
  return value?.totalPages > 1 && <nav className="admin-pagination" aria-label="Phân trang">
    <Button type="button" variant="outline" className="ui-button-compact" disabled={value.page <= 1} onClick={() => onPage(value.page - 1)}>Trang trước</Button>
    <span>Trang {value.page}/{value.totalPages} · {value.total} kết quả</span>
    <Button type="button" variant="outline" className="ui-button-compact" disabled={value.page >= value.totalPages} onClick={() => onPage(value.page + 1)}>Trang sau</Button>
  </nav>
}

export default function AdminDashboardPage() {
  const { session, logout } = useAuth()
  const [searchParams] = useSearchParams()
  const requested = searchParams.get('section')
  const section = sections.some(([key]) => key === requested) ? requested : 'overview'
  const isVerification = section === 'verification'
  const isAudit = section === 'audit'
  const [data, setData] = useState(null)
  const requestIdRef = useRef(0)
  const [stats, setStats] = useState(null)
  const [filtersBySection, setFiltersBySection] = useState({})
  const [verificationStatusDraft, setVerificationStatusDraft] = useState('')
  const filters = filtersBySection[section] || defaultFilters
  const queryKey = JSON.stringify([section, filters])
  const setFilters = (next) => setFiltersBySection((current) => ({
    ...current,
    [section]: typeof next === 'function' ? next(current[section] || defaultFilters) : next
  }))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState(null)
  const [action, setAction] = useState(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const actionPendingRef = useRef(false)
  const [toast, setToast] = useState(null)
  const [actionError, setActionError] = useState('')
  const companyDetailRequestRef = useRef(0)
  const userDetailRequestRef = useRef(0)
  const reportDetailRequestRef = useRef(0)
  const [companyDetailTrigger, setCompanyDetailTrigger] = useState(null)
  const actionReturnRef = useRef(null)
  const refreshButtonRef = useRef(null)

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true); setError(''); setToast(null)
    try {
      const query = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ''))
      let nextData
      if (section === 'overview') {
        const result = await adminApi.dashboard({ groupBy: 'day' })
        if (!hasValidAdminKpis(result.stats)) throw new Error('Dữ liệu thống kê chưa hợp lệ. Vui lòng thử lại.')
        if (requestId === requestIdRef.current) setStats(result.stats)
        nextData = result.jobs
      }
      else if (section === 'verification') nextData = await adminApi.verificationRequests({ status: filters.status || 'PENDING', page: filters.page, limit: filters.limit })
      else if (section === 'jobs') nextData = await adminApi.jobs(query)
      else if (section === 'companies') nextData = await adminApi.companies(query)
      else if (section === 'reports') nextData = await adminApi.reports(query)
      else if (section === 'users') nextData = await adminApi.users(query)
      else if (section === 'reviews') nextData = { items: await adminApi.reviews(filters.status || 'PENDING'), pagination: null }
      else nextData = await adminApi.auditLogs(query)
      if (requestId !== requestIdRef.current) return false
      setData({ ...nextData, queryKey: JSON.stringify([section, filters]), verificationFiltered: section === 'verification' && Boolean(filters.status) })
      return true
    } catch (requestError) {
      if (requestId !== requestIdRef.current) return false
      setError(requestError.message || 'Không tải được dữ liệu. Vui lòng thử lại.')
      return false
    } finally { if (requestId === requestIdRef.current) setLoading(false) }
  }, [section, filters, setData, setStats])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    const pending = actionReturnRef.current
    if (!pending || section !== pending.section || action || saving || loading) return
    const { focusId, trigger } = pending
    actionReturnRef.current = null
    if (trigger?.isConnected || document.activeElement !== document.body) return
    const target = document.getElementById(focusId) || refreshButtonRef.current
    target?.focus()
  }, [section, action, saving, loading])

  async function openDetail(item, trigger) {
    setToast(null); setError('')
    if (section === 'verification') {
      setDetail({ verificationSnapshot: item, trigger })
      return
    }
    if (section === 'jobs') {
      setDetail({ jobSnapshot: item, trigger })
      return
    }
    if (section === 'reviews') {
      setDetail({ reviewSnapshot: item, trigger })
      return
    }
    if (section === 'companies') {
      const requestId = ++companyDetailRequestRef.current
      const isCurrent = () => requestId === companyDetailRequestRef.current && trigger.isConnected
      try {
        const company = await adminApi.company(item.id)
        if (!isCurrent()) return
        setCompanyDetailTrigger(trigger)
        setDetail(company)
      } catch (requestError) {
        if (isCurrent()) setError(requestError.message)
      }
      return
    }
    if (section === 'users') {
      const requestId = ++userDetailRequestRef.current
      const isCurrent = () => requestId === userDetailRequestRef.current && trigger.isConnected
      try {
        const user = await adminApi.user(item.id)
        if (isCurrent()) setDetail({ userSnapshot: user, trigger })
      } catch (requestError) {
        if (isCurrent()) setError(requestError.message)
      }
      return
    }
    if (section === 'reports') {
      const requestId = ++reportDetailRequestRef.current
      const isCurrent = () => requestId === reportDetailRequestRef.current && trigger.isConnected
      try {
        const report = await adminApi.report(item.id)
        if (isCurrent()) setDetail({ reportSnapshot: report, trigger })
      } catch (requestError) {
        if (isCurrent()) setError(requestError.message)
      }
      return
    }
    setDetail(item)
  }
  function closeDetail() {
    if (section === 'users') userDetailRequestRef.current += 1
    if (section === 'reports') reportDetailRequestRef.current += 1
    setDetail(null)
  }
  function prepare(kind, item, targetStatus, trigger) {
    if (kind === 'company') companyDetailRequestRef.current += 1
    if (kind === 'user') userDetailRequestRef.current += 1
    if (kind === 'report') reportDetailRequestRef.current += 1
    actionReturnRef.current = { section, focusId: `admin-${kind}-detail-${item.id}`, trigger }
    setToast(null); setError(''); setAction({ kind, item, targetStatus, trigger }); setNote(''); setActionError('')
  }
  async function confirmAction(event) {
    event.preventDefault()
    if (actionPendingRef.current) return
    actionPendingRef.current = true
    setSaving(true); setActionError(''); setToast(null); setError('')
    try {
      if (action.kind === 'job') await adminApi.moderateJob(action.item.id, action.targetStatus, note, action.item.updatedAt)
      if (action.kind === 'company') await adminApi.updateCompanyStatus(action.item.id, action.targetStatus, note, action.item.updatedAt)
      if (action.kind === 'report') await adminApi.updateReportStatus(action.item.id, action.targetStatus, note, action.item.updatedAt)
      if (action.kind === 'user') await adminApi.updateUserStatus(action.item.id, action.targetStatus)
      if (action.kind === 'review') await adminApi.moderateReview(action.item.id, action.targetStatus, note.trim(), action.item.version)
      if (action.kind === 'verification') await adminApi.decideVerification(action.item.id, action.targetStatus, action.targetStatus === 'REJECTED' ? note : undefined, action.targetStatus === 'APPROVED' ? note : undefined)
      setAction(null); setDetail(null)
      if (await load()) setToast({ type: 'success', message: 'Thao tác đã được ghi nhận.' })
    } catch (requestError) {
      const message = requestError.message || 'Không thể hoàn thành thao tác. Vui lòng thử lại.'
      setToast(null)
      if (requestError.status === 409) {
        setAction(null); setDetail(null)
        if (await load()) setToast({ type: 'error', message: `${message} Dữ liệu mới nhất đã được tải lại.` })
      } else setActionError(message)
    } finally {
      actionPendingRef.current = false
      setSaving(false)
    }
  }

  const statusOptions = section === 'verification' ? verificationStatuses : section === 'jobs' ? [['', 'Tất cả trạng thái'], ['PENDING', 'Chờ duyệt'], ['PUBLISHED', 'Đã đăng'], ['REJECTED', 'Đã từ chối'], ['CLOSED', 'Đã đóng'], ['DRAFT', 'Bản nháp']] : section === 'companies' ? [['', 'Tất cả trạng thái'], ['ACTIVE', 'Đang hoạt động'], ['SUSPENDED', 'Đã đình chỉ']] : section === 'reports' ? [['', 'Tất cả trạng thái'], ['PENDING', 'Chờ xử lý'], ['REVIEWING', 'Đang xem xét'], ['RESOLVED', 'Đã giải quyết'], ['REJECTED', 'Đã từ chối']] : section === 'users' ? [['', 'Tất cả trạng thái'], ['ACTIVE', 'Đang hoạt động'], ['BANNED', 'Đã khóa']] : null
  const title = sections.find(([key]) => key === section)?.[1]
  const chartData = useMemo(() => stats ? buildAdminChartData(stats) : null, [stats])
  const kpiMismatch = Boolean(stats && (data?.items?.length || 0) > stats.pendingJobs)
  const currentData = data?.queryKey === queryKey ? data : null
  const items = currentData?.items || []
  const viewLoading = loading || (!currentData && !error)
  const showTable = Boolean(currentData && (!error || items.length))

  return <AppShell user={session.user} logout={logout}><main className="admin-shell">
    <section className="admin-main"><header className="admin-header"><div><p className="eyebrow">TRUNG TÂM ĐIỀU HÀNH</p><h1>{title}</h1></div><button ref={refreshButtonRef} className="refresh-button" aria-label="Làm mới" onClick={load}>↻ <span>Làm mới</span></button></header>{error && <div className="admin-alert ui-retry-banner" role="alert"><span>{isAudit && <>Không tải được nhật ký kiểm toán. </>}{error}</span><Button variant="outline" disabled={loading} onClick={load}>Thử lại</Button></div>}
      {section === 'overview' && !viewLoading && !error && stats && <>
        <AdminKpis stats={stats} />
        {kpiMismatch && <div className="admin-kpi-warning" role="status">Số tin chờ duyệt trong thống kê thấp hơn số tin hiển thị trong danh sách. Vui lòng làm mới để kiểm tra.</div>}
      </>}
      {section === 'reviews' && <div className="admin-filters">
        <label>Trạng thái<select value={filters.status || 'PENDING'} onChange={(event) => {
          setDetail(null)
          setFilters({ ...filters, status: event.target.value })
        }}>{reviewStatuses.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      </div>}
      {section !== 'overview' && section !== 'reviews' && <form className={`admin-filters${isVerification ? ' admin-verification-filters' : ''}`} onSubmit={(event) => {
        event.preventDefault()
        setFilters({ ...filters, status: isVerification ? verificationStatusDraft : filters.status, page: 1 })
      }}>
        {!['audit', 'verification'].includes(section) && <label>Tìm kiếm<input value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} placeholder="Nhập từ khóa" /></label>}
        {statusOptions && <label>Trạng thái<select value={isVerification ? verificationStatusDraft : filters.status} onChange={(event) => {
          if (isVerification) setVerificationStatusDraft(event.target.value)
          else setFilters({ ...filters, status: event.target.value })
        }}>{statusOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
        {section === 'users' && <label>Vai trò<select value={filters.role} onChange={(event) => setFilters({ ...filters, role: event.target.value })}><option value="">Tất cả vai trò</option><option value="CANDIDATE">Người tìm việc</option><option value="RECRUITER">Nhà tuyển dụng</option><option value="ADMIN">Quản trị viên</option></select></label>}
        {section === 'reports' && <label>Đối tượng<select value={filters.targetType} onChange={(event) => setFilters({ ...filters, targetType: event.target.value })}><option value="">Tất cả đối tượng</option><option value="JOB">Tin tuyển dụng</option><option value="COMPANY">Doanh nghiệp</option></select></label>}
        {section === 'audit' && <label>Đối tượng<select value={filters.entity} onChange={(event) => setFilters({ ...filters, entity: event.target.value })}><option value="">Tất cả đối tượng</option><option value="User">Tài khoản</option><option value="Job">Tin tuyển dụng</option><option value="Company">Doanh nghiệp</option><option value="Report">Báo cáo</option></select></label>}
        <Button type="submit">Áp dụng</Button>
        <Button type="button" variant="outline" onClick={() => {
          if (isVerification) setVerificationStatusDraft('')
          setFilters(emptyFilters())
        }}>Đặt lại</Button>
      </form>}
      {viewLoading ? <div className="admin-skeletons" role="progressbar" aria-label="Đang tải dữ liệu"><Skeleton height={80} /><Skeleton height={80} /><Skeleton height={80} /></div> : !showTable ? null : isAudit
        ? <AuditLog items={items} pagination={currentData.pagination} filtered={Boolean(filters.entity)} onPage={page => setFilters({ ...filters, page })} />
        : section === 'overview' ? <><section className="admin-section admin-priority-section" aria-labelledby="pending-jobs-title"><div className="section-heading"><div><p className="eyebrow">CÔNG VIỆC ƯU TIÊN</p><h2 id="pending-jobs-title">Tin tuyển dụng chờ duyệt</h2></div></div><AdminTable section={section} items={items} onDetail={openDetail} onAction={prepare} /><Pager value={currentData.pagination} onPage={(page) => setFilters({ ...filters, page })} /></section>{chartData && <AdminCharts data={chartData} />}</> : <><AdminTable section={section} items={items} verificationFiltered={currentData.verificationFiltered} companyFiltered={Boolean(filters.search || filters.status)} userFiltered={Boolean(filters.search || filters.status || filters.role)} onDetail={openDetail} onAction={prepare} /><Pager value={currentData.pagination} onPage={(page) => setFilters({ ...filters, page })} /></>}
    </section><DetailModal companyTrigger={companyDetailTrigger} section={section} detail={detail} onClose={closeDetail} onAction={prepare} /><ActionModal action={action} note={note} setNote={setNote} saving={saving} error={actionError} onClose={() => { if (!saving) { setAction(null); setActionError('') } }} onSubmit={confirmAction} /><Toast message={toast?.message} type={toast?.type} onClose={() => setToast(null)} /></main></AppShell>
}

function AdminTable({ section, items, verificationFiltered, companyFiltered, userFiltered, onDetail, onAction }) {
  if (!items.length && section === 'overview') return <div className="admin-queue-empty"><EmptyState title="Không có tin chờ duyệt" description="Hiện không có tin tuyển dụng nào đang chờ duyệt." /></div>
  if (!items.length && section === 'verification') return <div className="admin-queue-empty">
    {verificationFiltered
      ? <EmptyState title="Không có yêu cầu phù hợp" description="Chọn trạng thái khác để xem các yêu cầu xác minh." />
      : <EmptyState title="Không có yêu cầu chờ xác minh" description="Yêu cầu mới từ doanh nghiệp sẽ xuất hiện tại đây." />}
  </div>
  if (!items.length && section === 'companies') return companyFiltered
    ? <EmptyState title="Không có doanh nghiệp phù hợp" description="Hãy đổi từ khóa hoặc trạng thái, hoặc đặt lại bộ lọc." />
    : <EmptyState title="Chưa có doanh nghiệp" description="Doanh nghiệp sẽ xuất hiện tại đây sau khi được tạo." />
  if (!items.length && section === 'users') return userFiltered
    ? <EmptyState title="Không có tài khoản phù hợp" description="Hãy điều chỉnh hoặc đặt lại bộ lọc." />
    : <EmptyState title="Chưa có tài khoản" description="Tài khoản mới sẽ xuất hiện tại đây." />
  if (!items.length) return <EmptyState title="Chưa có dữ liệu" description="Không có kết quả phù hợp với bộ lọc hiện tại." />
  if (section === 'verification') return <Table className="admin-moderation-table admin-verification-table"
    headings={['Doanh nghiệp', 'Loại yêu cầu', 'Ngày gửi', 'Trạng thái', 'Thao tác']}>
    {items.map(item => <tr key={item.id}>
      <td><strong className="admin-moderation-company-name">{item.company?.name || item.companyName}</strong></td>
      <td>{item.devDemo ? 'Xác minh lần đầu · DEV local' : verificationKinds[item.kind] || 'Xác minh lần đầu'}</td>
      <td>{formatAdminTimestamp(item.submittedAt) || 'Chưa cập nhật'}</td>
      <td><Badge status={item.status} /></td>
      <td><Button id={`admin-verification-detail-${item.id}`} variant="outline" className="ui-button-compact"
        onClick={event => onDetail(item, event.currentTarget)}>Xem chi tiết</Button></td>
    </tr>)}
  </Table>
  if (section === 'jobs') return <JobTable items={items} onDetail={onDetail} onAction={onAction} />
  if (section === 'overview') return <Table headings={['Tin tuyển dụng', 'Doanh nghiệp', 'Trạng thái', 'Cập nhật', 'Thao tác']}>{items.map((item) => <tr key={item.id}><td><button className="table-link" onClick={() => onDetail(item)}>{item.title}</button><small>{item.location || 'Chưa cập nhật địa điểm'}</small></td><td>{item.company?.name}</td><td><Badge status={item.status} /></td><td>{fmt(item.updatedAt)}</td><td><div className="table-actions"><JobModerationActions item={item} onAction={onAction} /></div></td></tr>)}</Table>
  if (section === 'companies') return <CompanyTable items={items} onDetail={onDetail} onAction={onAction} />
  if (section === 'reports') return <Table className="admin-moderation-table" headings={['Báo cáo', 'Đối tượng', 'Người gửi', 'Trạng thái', 'Thao tác']}>
    {items.map(item => <tr key={item.id}>
      <td><button className="table-link" onClick={event => onDetail(item, event.currentTarget)}>Báo cáo #{item.id}</button><small>{labels[item.reason]}</small></td>
      <td>{reportTarget(item)}</td>
      <td>{item.reporter?.fullName}</td>
      <td><Badge status={item.status} /></td>
      <td><Button id={`admin-report-detail-${item.id}`} variant="outline" className="ui-button-compact"
        onClick={event => onDetail(item, event.currentTarget)}>Xem và xử lý</Button></td>
    </tr>)}
  </Table>
  if (section === 'users') return <UserTable items={items} onDetail={onDetail} onAction={onAction} />
  if (section === 'reviews') return <Table className="admin-moderation-table admin-review-table" headings={['Doanh nghiệp', 'Đánh giá', 'Tác giả', 'Thao tác']}>
    {items.map(item => <tr key={item.id}>
      <td>{item.company?.name}</td>
      <td><strong>{item.title}</strong><small>{item.rating}/5 sao</small></td>
      <td>{item.author?.fullName || 'Ẩn danh'}</td>
      <td><div className="table-actions"><Button id={`admin-review-detail-${item.id}`} variant="outline" className="ui-button-compact"
        onClick={event => onDetail(item, event.currentTarget)}>Xem đánh giá</Button></div></td>
    </tr>)}
  </Table>
}

function UserTable({ items, onDetail, onAction }) {
  return <Table className="admin-user-table" headings={['Tài khoản', 'Vai trò', 'Trạng thái', 'Ngày tạo', 'Thao tác']}>
    {items.map(item => {
      const locking = item.status === 'ACTIVE'
      const identityId = `admin-user-identity-${item.id}`
      return <tr key={item.id}>
        <td id={identityId}>
          <span className="admin-user-name">{item.fullName || 'Chưa cập nhật tên'}</span>
          <small>{item.email || 'Chưa cập nhật email'}</small>
        </td>
        <td><UserRoleBadge role={item.role} /></td>
        <td><UserStatusBadge status={item.status} /></td>
        <td>{formatAdminTimestamp(item.createdAt) || 'Chưa cập nhật'}</td>
        <td><div className="table-actions admin-user-row-actions">
          <Button id={`admin-user-detail-${item.id}`} variant="outline" className="ui-button-compact"
            aria-label={`Chi tiết ${item.fullName || item.email || 'người dùng'}, tài khoản #${item.id}`}
            onClick={event => onDetail(item, event.currentTarget)}>Chi tiết</Button>
          {item.role !== 'ADMIN' && <Button variant={locking ? 'danger-soft' : 'outline'} className="ui-button-compact"
            aria-describedby={identityId}
            onClick={event => onAction('user', item, locking ? 'BANNED' : 'ACTIVE', event.currentTarget)}>
            {locking ? 'Khóa' : 'Mở khóa'}
          </Button>}
        </div></td>
      </tr>
    })}
  </Table>
}

function ModerationButtons({ kind, item, approveStatus, onAction }) {
  return <>
    <Button className="ui-button-compact" onClick={event => onAction(kind, item, approveStatus, event.currentTarget)}>Duyệt</Button>
    <Button className="ui-button-compact" variant="danger-soft" onClick={event => onAction(kind, item, 'REJECTED', event.currentTarget)}>Từ chối</Button>
  </>
}

function JobModerationActions({ item, onAction }) {
  return item.status === 'PENDING' && <ModerationButtons kind="job" item={item} approveStatus="PUBLISHED" onAction={onAction} />
}

function JobTable({ items, onDetail, onAction }) {
  return <Table className="admin-job-table" headings={['Tin tuyển dụng', 'Doanh nghiệp', 'Trạng thái', 'Cập nhật', 'Thao tác']}>
    {items.map(item => <tr key={item.id}>
      <td><span className="admin-job-title">{item.title}</span><small>{item.location || 'Chưa cập nhật địa điểm'}</small></td>
      <td>{item.company?.name || 'Chưa cập nhật'}</td>
      <td><AdminJobBadge status={item.status} /></td>
      <td>{fmt(item.updatedAt)}</td>
      <td><div className="table-actions admin-job-row-actions">
        <Button id={`admin-job-detail-${item.id}`} variant="outline" className="ui-button-compact" aria-label={`Chi tiết ${item.title}, tin #${item.id}`}
          onClick={event => onDetail(item, event.currentTarget)}>Chi tiết</Button>
        <JobModerationActions item={item} onAction={onAction} />
      </div></td>
    </tr>)}
  </Table>
}

function CompanyStatus({ status }) {
  const tone = status === 'ACTIVE' ? 'success' : status === 'SUSPENDED' ? 'danger' : 'default'
  return <UiBadge tone={tone}>{labels[status] || 'Chưa cập nhật'}</UiBadge>
}

const companyVerification = new Map([
  ['UNVERIFIED', ['Chưa xác minh', 'default']],
  ['PENDING', ['Đang chờ duyệt', 'warning']],
  ['VERIFIED', ['Đã xác minh', 'success']],
  ['REJECTED', ['Xác minh bị từ chối', 'danger']]
])

function CompanyVerificationStatus({ status }) {
  const [label, tone] = companyVerification.get(status) || ['Chưa có dữ liệu xác minh', 'default']
  return <UiBadge tone={tone}>{label}</UiBadge>
}

function CompanyTable({ items, onDetail, onAction }) {
  return <Table className="admin-company-table" headings={['Doanh nghiệp', 'Trạng thái', 'Quy mô dữ liệu', 'Cập nhật', 'Thao tác']}>
    {items.map(item => {
      const active = item.status === 'ACTIVE'
      const actionLabel = active ? 'Đình chỉ' : 'Khôi phục'
      return <tr key={item.id}>
        <td>
          <div className="admin-company-identity">
            <CompanyLogo company={item} className="admin-company-logo" decorative />
            <div>
              <span className="admin-company-name">{item.name}</span>
              <small>{item.industry || 'Chưa cập nhật ngành'}</small>
            </div>
          </div>
        </td>
        <td>
          <small>Hoạt động</small><CompanyStatus status={item.status} />
          <small>Xác minh</small><CompanyVerificationStatus status={item.verificationStatus} />
        </td>
        <td>
          <span>{item._count?.recruiters == null ? 'Chưa rõ số nhà tuyển dụng' : `${item._count.recruiters} nhà tuyển dụng`}</span>
          <small>{item._count?.jobs == null ? 'Chưa rõ số tin tuyển dụng' : `${item._count.jobs} tin tuyển dụng`}</small>
        </td>
        <td className="admin-company-updated">{formatAdminTimestamp(item.updatedAt) || 'Chưa cập nhật'}</td>
        <td>
          <div className="table-actions admin-company-row-actions">
            <Button id={`admin-company-detail-${item.id}`} variant="outline" className="ui-button-compact"
              aria-label={`Chi tiết ${item.name}`} onClick={event => onDetail(item, event.currentTarget)}>Chi tiết</Button>
            <Button variant={active ? 'danger-soft' : 'secondary'} className="ui-button-compact"
              aria-label={`${actionLabel} ${item.name}`}
              onClick={event => onAction('company', item, active ? 'SUSPENDED' : 'ACTIVE', event.currentTarget)}>
              {actionLabel}
            </Button>
          </div>
        </td>
      </tr>
    })}
  </Table>
}

function CompanyDetail({ company, trigger, onClose, onAction }) {
  const active = company.status === 'ACTIVE'
  const missing = 'Chưa cập nhật'
  return <Modal open title={company.name} className="admin-company-detail" onClose={onClose} returnFocusTo={trigger} cycleTab>
    <div className="admin-company-identity">
      <CompanyLogo company={company} className="admin-company-logo" decorative />
      <div>Trạng thái hoạt động <CompanyStatus status={company.status} /></div>
    </div>
    <dl className="admin-company-facts">
      <div><dt>Trạng thái xác minh</dt><dd><CompanyVerificationStatus status={company.verificationStatus} /></dd></div>
      <div><dt>Ngành nghề</dt><dd>{company.industry || missing}</dd></div>
      <div><dt>Ngày tạo</dt><dd>{formatAdminTimestamp(company.createdAt) || missing}</dd></div>
      <div><dt>Nhà tuyển dụng</dt><dd>{company._count?.recruiters ?? missing}</dd></div>
      <div><dt>Tin tuyển dụng</dt><dd>{company._count?.jobs ?? missing}</dd></div>
      <div><dt>Địa chỉ</dt><dd>{company.address || missing}</dd></div>
      <div><dt>Trang web</dt><dd>{company.website || missing}</dd></div>
    </dl>
    <section aria-label="Giới thiệu doanh nghiệp" className="admin-company-description">
      <h3>Giới thiệu</h3>
      <p>{company.description || 'Chưa có giới thiệu doanh nghiệp.'}</p>
    </section>
    <div className="admin-modal-actions">
      <Button variant="outline" onClick={onClose}>Đóng</Button>
      <Button variant={active ? 'danger-soft' : 'secondary'}
        onClick={event => onAction('company', company, active ? 'SUSPENDED' : 'ACTIVE', event.currentTarget)}>
        {active ? 'Đình chỉ doanh nghiệp' : 'Khôi phục doanh nghiệp'}
      </Button>
    </div>
  </Modal>
}

function CompanyActionModal({ action, note, setNote, saving, error, onClose, onSubmit }) {
  const [noteError, setNoteError] = useState('')
  const suspending = action.targetStatus === 'SUSPENDED'
  const title = suspending ? 'Đình chỉ doanh nghiệp' : 'Khôi phục doanh nghiệp'

  function showNoteError(control) {
    setNoteError('Vui lòng nhập lý do đình chỉ.')
    control.focus()
  }

  function submit(event) {
    if (suspending && !note.trim()) {
      event.preventDefault()
      showNoteError(event.currentTarget.elements.namedItem('company-note'))
      return
    }
    onSubmit(event)
  }

  return <Modal open title={title} className="admin-company-confirmation" onClose={onClose}
    closeLabel="Đóng xác nhận" dismissOnBackdrop={false} cycleTab returnFocusTo={action.trigger}>
    <form className="admin-action-form" onSubmit={submit} aria-busy={saving}>
      <p className="admin-company-action-target"><strong>{action.item.name}</strong></p>
      {suspending ? <div className="admin-company-consequences">
        <p>Doanh nghiệp và các tin đang đăng sẽ bị ẩn khỏi trang công khai. Dữ liệu ứng tuyển hiện có vẫn được giữ nguyên.</p>
        <p>Nhà tuyển dụng thuộc doanh nghiệp tạm thời mất quyền quản lý tin, hồ sơ ứng tuyển và lịch phỏng vấn.</p>
      </div> : <p>Doanh nghiệp sẽ hoạt động trở lại. Các tin còn đủ điều kiện có thể xuất hiện lại trên trang công khai.</p>}
      <Input label={suspending ? 'Lý do đình chỉ (bắt buộc)' : 'Ghi chú (tùy chọn)'} name="company-note" as="textarea"
        rows={4} required={suspending} maxLength={2000} value={note} readOnly={saving} error={noteError}
        onChange={event => {
          const value = event.target.value
          setNote(value)
          if (value.trim()) setNoteError('')
        }}
        onInvalid={event => {
          event.preventDefault()
          showNoteError(event.target)
        }} />
      {error && <p className="admin-alert" role="alert">{error} Bạn có thể thử lại hoặc hủy.</p>}
      <div className="admin-modal-actions">
        <Button variant="outline" onClick={onClose} disabled={saving}>Hủy</Button>
        <Button type="submit" variant={suspending ? 'danger' : 'primary'} disabled={saving}>
          {saving ? 'Đang lưu...' : error ? 'Thử lại' : suspending ? 'Xác nhận đình chỉ' : 'Xác nhận khôi phục'}
        </Button>
      </div>
    </form>
  </Modal>
}

function AuditLog({ items, pagination, filtered, onPage }) {
  if (!items.length) {
    return <div className="admin-queue-empty">
      {filtered
        ? <EmptyState title="Không có nhật ký phù hợp" description="Chọn đối tượng khác hoặc đặt lại bộ lọc." />
        : <EmptyState title="Chưa có nhật ký kiểm toán" description="Các sự kiện đã ghi nhận sẽ xuất hiện tại đây." />}
    </div>
  }

  return <>
    <div className="data-table-wrap" role="region" aria-label="Bảng nhật ký kiểm toán" tabIndex={0}>
      <table className="data-table admin-audit-table">
        <thead><tr>{['Thời gian', 'Người thực hiện', 'Hành động', 'Đối tượng'].map(heading =>
          <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{items.map(item => {
          const actorId = item.userId ?? item.user?.id
          const timestamp = formatAdminTimestamp(item.createdAt)
          const metadata = item.metadata
          const restoreNote = item.action === 'COMPANY_STATUS_UPDATED' && item.entity === 'Company' &&
            metadata?.fromStatus === 'SUSPENDED' && metadata?.toStatus === 'ACTIVE' &&
            typeof metadata.restoreNote === 'string' ? metadata.restoreNote.trim() : ''
          return <tr key={item.id}>
            <td>{timestamp ? <time dateTime={item.createdAt}>{timestamp}</time> : 'Chưa có thời gian hợp lệ'}</td>
            <td>
              {item.user?.fullName || (actorId == null ? 'Chưa ghi nhận tài khoản' : 'Tài khoản')}
              {actorId != null && <span className="audit-reference">ID tài khoản: {actorId}</span>}
            </td>
            <td>
              {auditActionLabel(item.action)}
              {item.action && <code className="audit-reference">{item.action}</code>}
              {restoreNote && <details className="audit-reference">
                <summary>Ghi chú khôi phục</summary>
                <p>{restoreNote}</p>
              </details>}
            </td>
            <td>
              {auditEntityLabel(item.entity)}
              {item.entityId != null && <span className="audit-reference">ID đối tượng: {item.entityId}</span>}
            </td>
          </tr>
        })}</tbody>
      </table>
    </div>
    {pagination?.totalPages > 1 ? <Pager value={pagination} onPage={onPage} />
      : pagination?.total != null && <p className="admin-audit-total">{pagination.total} kết quả</p>}
  </>
}

function DetailModal({ section, detail, companyTrigger, onClose, onAction }) {
  if (!detail) return null
  if (detail.verificationSnapshot) {
    if (section !== 'verification') return null
    const request = detail.verificationSnapshot
    return <AdminVerificationDetail key={request.id} request={request} trigger={detail.trigger}
      kindLabel={verificationKinds[request.kind] || 'Xác minh lần đầu'} status={<Badge status={request.status} />}
      companyStatus={labels[request.company?.status]}
      companyVerificationStatus={<CompanyVerificationStatus status={request.company?.verificationStatus} />}
      incomplete={hasIncompleteInitialEvidence(request)}
      onClose={onClose} onAction={onAction} />
  }
  if (detail.userSnapshot) return section === 'users'
    ? <AdminUserDetail user={detail.userSnapshot} trigger={detail.trigger} onClose={onClose} />
    : null
  if (detail.jobSnapshot) return section === 'jobs'
    ? <AdminJobDetail job={detail.jobSnapshot} trigger={detail.trigger} onClose={onClose} />
    : null
  if (detail.reportSnapshot) return section === 'reports'
    ? <ReportDetail report={detail.reportSnapshot} trigger={detail.trigger} onClose={onClose} onAction={onAction} />
    : null
  if (detail.reviewSnapshot) return section === 'reviews'
    ? <ReviewDetail review={detail.reviewSnapshot} trigger={detail.trigger} onClose={onClose} onAction={onAction} />
    : null
  if (section === 'companies') return <CompanyDetail company={detail} trigger={companyTrigger} onClose={onClose} onAction={onAction} />
  if (section !== 'overview') return null
  return <Modal open title={detail.title} onClose={onClose}><div className="admin-detail" /></Modal>
}

function ReviewDetail({ review, trigger, onClose, onAction }) {
  const canApprove = review.status === 'PENDING'
  const canReject = canApprove || review.status === 'APPROVED'
  const prepare = (status) => {
    onClose()
    onAction('review', review, status, trigger)
  }
  const fields = [
    ['Doanh nghiệp', review.company?.name],
    ['Tác giả', review.author?.fullName || 'Ẩn danh'],
    ['Điểm', `${review.rating}/5 sao`],
    ['Trạng thái', reviewStatuses.find(([value]) => value === review.status)?.[1]],
    ['Ưu điểm', review.pros],
    ['Hạn chế', review.cons],
    ['Lý do từ chối', review.status === 'REJECTED' ? review.moderationNote : null]
  ]
  return <Modal open title={review.title} onClose={onClose} cycleTab returnFocusTo={trigger}>
    <dl className="admin-moderation-context">
      {fields.filter(([, value]) => value).map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{value}</dd>
      </div>)}
    </dl>
    {canReject && <div className="admin-modal-actions">
      {canApprove && <Button onClick={() => prepare('APPROVED')}>Duyệt</Button>}
      <Button variant="danger-soft" onClick={() => prepare('REJECTED')}>
        {canApprove ? 'Từ chối' : 'Từ chối và gỡ đánh giá'}
      </Button>
    </div>}
  </Modal>
}

function ReportDetail({ report, trigger, onClose, onAction }) {
  const canModerate = ['PENDING', 'REVIEWING'].includes(report.status)

  return <Modal open title={`Báo cáo #${report.id}`} onClose={onClose} cycleTab returnFocusTo={trigger}>
    <div className="admin-detail">
      <p><strong>Đối tượng:</strong> {reportTarget(report) || labels[report.targetType]}</p>
      <p><strong>Lý do:</strong> {labels[report.reason]}</p>
      <p><strong>Mô tả:</strong> {report.description}</p>
      <p><strong>Người gửi:</strong> {report.reporter?.fullName} · {report.reporter?.email}</p>
      <p><strong>Trạng thái:</strong> {labels[report.status]}</p>
      {canModerate && <div className="admin-modal-actions">
        {report.status === 'PENDING' && <Button variant="outline"
          onClick={event => onAction('report', report, 'REVIEWING', event.currentTarget)}>{moderationLabels.report.REVIEWING[1]}</Button>}
        <Button onClick={event => onAction('report', report, 'RESOLVED', event.currentTarget)}>{moderationLabels.report.RESOLVED[1]}</Button>
        <Button variant="danger-soft"
          onClick={event => onAction('report', report, 'REJECTED', event.currentTarget)}>{moderationLabels.report.REJECTED[1]}</Button>
      </div>}
    </div>
  </Modal>
}

function ActionModal({ action, note, setNote, saving, error, onClose, onSubmit }) {
  if (!action) return null
  if (action.kind === 'company') return <CompanyActionModal {...{ action, note, setNote, saving, error, onClose, onSubmit }} />
  if (action.kind === 'user') return <AdminUserStatusModal {...{ action, saving, error, onClose, onSubmit }} />
  return <ModerationActionModal {...{ action, note, setNote, saving, error, onClose, onSubmit }} />
}

function ModerationActionModal({ action, note, setNote, saving, error, onClose, onSubmit }) {
  const [noteError, setNoteError] = useState('')
  const { kind, item, targetStatus } = action
  const [title, confirmLabel] = moderationLabels[kind][targetStatus]
  const rejecting = targetStatus === 'REJECTED'
  const needsBasis = kind === 'verification' && targetStatus === 'APPROVED' && (item.devDemo || hasIncompleteInitialEvidence(item))
  const needsNote = rejecting || targetStatus === 'RESOLVED' || needsBasis
  const noteLabel = needsBasis ? 'Căn cứ xét duyệt' : rejecting && ['verification', 'job', 'review'].includes(kind) ? 'Lý do từ chối' : 'Ghi chú'
  const noteMessage = `Vui lòng nhập ${noteLabel.toLowerCase()}.`

  function submit(event) {
    if ((needsBasis || (['review', 'verification'].includes(kind) && rejecting)) && !note.trim()) {
      event.preventDefault()
      setNoteError(noteMessage)
      event.currentTarget.elements.namedItem('note')?.focus()
      return
    }
    onSubmit(event)
  }

  return <Modal open title={title} onClose={onClose} cycleTab returnFocusTo={action.trigger}>
    <form className="admin-action-form" onSubmit={submit} aria-busy={saving}>
      <ModerationContext kind={kind} item={item} targetStatus={targetStatus} />
      {kind === 'verification' && item.devDemo && <p className="admin-alert">Quyết định chỉ phục vụ kiểm thử trên DEV local.</p>}
      <Input label={`${noteLabel} ${needsNote ? '(bắt buộc)' : '(tùy chọn)'}`} as="textarea" rows={4}
        name="note" required={needsNote} maxLength={2000} value={note} readOnly={saving} error={noteError}
        hint={needsBasis ? 'Ghi rõ nội dung đã đối chiếu và căn cứ của quyết định.'
          : kind === 'review' && rejecting ? 'Người tìm việc sẽ thấy lý do này.' : undefined}
        onChange={event => {
          setNote(event.target.value)
          if (event.target.value.trim()) setNoteError('')
        }}
        onInvalid={event => {
          event.preventDefault()
          setNoteError(noteMessage)
          event.currentTarget.focus()
        }} />
      {error && <p className="admin-alert" role="alert">{error} Bạn có thể thử lại hoặc hủy.</p>}
      <div className="admin-modal-actions">
        <Button variant="outline" onClick={onClose} disabled={saving}>Hủy</Button>
        <Button type="submit" variant={rejecting ? 'danger' : 'primary'} disabled={saving}>
          {saving ? 'Đang lưu...' : error ? 'Thử lại' : confirmLabel}
        </Button>
      </div>
    </form>
  </Modal>
}

function ModerationContext({ kind, item, targetStatus }) {
  const companyName = item.company?.name
  const fields = {
    verification: [['Yêu cầu xác minh', `#${item.id}`], ['Doanh nghiệp', item.companyName || companyName]],
    job: [['Tin tuyển dụng', `#${item.id} · ${item.title}`], ['Doanh nghiệp', companyName]],
    report: [['Báo cáo', `#${item.id}`], ['Đối tượng bị báo cáo', reportTarget(item)]],
    review: [['Đánh giá', item.title ? `#${item.id} · ${item.title}` : `#${item.id}`], ['Doanh nghiệp', companyName], ['Tác giả', item.author?.fullName]]
  }
  const currentLabel = kind === 'job' && item.status === 'PENDING' ? 'Chờ duyệt' : labels[item.status]

  return <dl className="admin-moderation-context">
    {fields[kind].filter(([, value]) => value).map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    {currentLabel && <div className="admin-moderation-state">
      <dt>Trạng thái hiện tại</dt><dd><UiBadge tone={moderationTones[item.status]}>{currentLabel}</UiBadge></dd>
    </div>}
    <div className="admin-moderation-state">
      <dt>Trạng thái sau thao tác</dt><dd><UiBadge tone={moderationTones[targetStatus]}>{labels[targetStatus]}</UiBadge></dd>
    </div>
  </dl>
}
