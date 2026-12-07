import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import CompanyLogo from '../components/CompanyLogo'
import ReportModal from '../components/ReportModal'
import { Badge, Button, EmptyState, ErrorState, Input, Skeleton } from '../components/ui'
import { useAuth } from '../context/auth'
import { useRouteIndexing } from '../hooks/useDocumentMeta'
import { companiesApi, isCurrentSession } from '../services/api'
import formatSalary from '../utils/formatJobSalary'
import { formatCompanySize } from '../utils/formatBusinessNumber'
import '../board.css'
import '../public.css'
import './company-public.css'

const employmentLabels = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }

function CompanyFacts({ company }) {
  return <section className="company-facts" aria-label="Thông tin nhanh về doanh nghiệp">
    <div><span>Ngành nghề</span><strong>{company.industry || 'Chưa cập nhật'}</strong></div>
    <div><span>Quy mô</span><strong>{formatCompanySize(company.employeeCount)}</strong></div>
    <div><span>Cơ hội tuyển dụng</span><strong>{company.jobs?.length || 0} việc làm đang tuyển</strong></div>
  </section>
}

function useCompanyFollow(companyId, context) {
  const [state, setState] = useState(null)
  const active = useRef(null)
  const visible = state?.companyId === companyId && state.context === context ? state : null

  const read = useCallback(async (scope, message = '') => {
    if (active.current !== scope || !isCurrentSession(scope.context)) return
    scope.read?.abort()
    const controller = new AbortController()
    scope.read = controller
    const current = () => active.current === scope && isCurrentSession(scope.context) && !controller.signal.aborted
    const { id, context } = scope
    scope.following = null
    setState({ companyId: id, context, pending: true, following: null, message })
    try {
      const result = await companiesApi.following(id, controller.signal)
      if (!current()) return
      if (typeof result?.following !== 'boolean') throw new Error('Không thể xác nhận trạng thái theo dõi.')
      scope.following = result.following
      setState({ companyId: id, context, pending: false, following: result.following, message })
    } catch (error) {
      if (current()) setState({ companyId: id, context, pending: false, following: null, message: message || error.message })
    }
  }, [])

  useLayoutEffect(() => {
    if (!context || !companyId) return undefined
    const scope = { id: companyId, context, read: null, write: null, following: null }
    active.current = scope
    const timer = window.setTimeout(() => { void read(scope) }, 0)
    return () => {
      active.current = null
      window.clearTimeout(timer)
      scope.read?.abort()
    }
  }, [companyId, context, read])

  async function toggle() {
    const scope = active.current
    if (!scope || scope.id !== companyId || scope.context !== context || !isCurrentSession(context) ||
      scope.write || visible?.pending || typeof scope.following !== 'boolean') return
    const intent = { next: !scope.following }
    scope.write = intent
    const current = () => active.current === scope && scope.write === intent && isCurrentSession(context)
    setState({ ...visible, pending: true, message: '' })
    try {
      const result = await (intent.next ? companiesApi.follow(companyId) : companiesApi.unfollow(companyId))
      if (!current()) return
      if (result?.following !== intent.next) throw new Error('Chưa xác nhận được thay đổi theo dõi.')
      scope.following = result.following
      setState({ ...visible, following: result.following, pending: false,
        message: intent.next ? 'Đã theo dõi doanh nghiệp.' : 'Đã bỏ theo dõi doanh nghiệp.' })
    } catch (error) {
      if (!current()) return
      if ([401, 403, 404].includes(error.status)) {
        scope.following = null
        setState({ ...visible, following: null, pending: false, message: error.message })
      } else {
        await read(scope, 'Chưa xác nhận được thay đổi theo dõi. Trạng thái được kiểm tra lại.')
      }
    } finally {
      if (current()) scope.write = null
    }
  }

  return { state: visible, toggle, retry() { if (active.current) void read(active.current) } }
}

const reviewFields = [
  { name: 'title', label: 'Tiêu đề', limit: 180, as: 'input' },
  { name: 'pros', label: 'Ưu điểm', limit: 10000, as: 'textarea' },
  { name: 'cons', label: 'Hạn chế', limit: 10000, as: 'textarea' }
]
const emptyReview = { rating: 5, title: '', pros: '', cons: '', isAnonymous: false }
const reviewStatus = { PENDING: 'Chờ kiểm duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Bị từ chối' }
const reviewEligibilityMessage = 'Bạn cần có hồ sơ ứng tuyển chưa rút tại doanh nghiệp này để gửi đánh giá.'

function CompanyReviewForm({ companyId }) {
  const headingId = useId()
  const [state, setState] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [feedback, setFeedback] = useState(null)
  const [draft, setDraft] = useState(emptyReview)
  const [errors, setErrors] = useState({})
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const controller = useRef(null)
  const savingRef = useRef(false)

  const load = useCallback((signal) => companiesApi.ownReview(companyId, signal)
    .then(result => { if (!signal.aborted) setState(result) })
    .catch(error => { if (!signal.aborted) setLoadError(error.message) })
    .finally(() => { if (!signal.aborted) setLoading(false) }), [companyId])

  useEffect(() => {
    const request = new AbortController()
    controller.current = request
    load(request.signal)
    return () => request.abort()
  }, [load])

  const own = state?.review

  function reload(signal) {
    setLoading(true)
    setLoadError('')
    return load(signal)
  }

  function beginEditing() {
    setDraft(Object.fromEntries(Object.keys(emptyReview).map(name => [name, own[name]])))
    setErrors({})
    setFeedback(null)
    setEditing(true)
  }

  async function submit(event) {
    event.preventDefault()
    if (savingRef.current || loading || !state?.eligible) return
    const form = event.currentTarget
    const body = { ...draft, rating: Number(draft.rating) }
    for (const { name, label, limit } of reviewFields) {
      body[name] = body[name].trim()
      if (!body[name] || body[name].length > limit) {
        setErrors({ [name]: !body[name] ? `Vui lòng nhập ${label.toLowerCase()}.` : `Nhập tối đa ${limit} ký tự.` })
        form.elements.namedItem(name)?.focus()
        return
      }
    }

    const signal = controller.current.signal
    savingRef.current = true
    setSaving(true)
    setFeedback(null)
    try {
      const result = own
        ? await companiesApi.resubmitReview(companyId, { ...body, expectedVersion: own.version }, signal)
        : await companiesApi.review(companyId, body, signal)
      if (signal.aborted) return
      setState({ eligible: true, review: result })
      setEditing(false)
    } catch (error) {
      if (signal.aborted) return
      setFeedback(error.message)
      if ([403, 409].includes(error.status)) {
        setEditing(false)
        await reload(signal)
      }
    } finally {
      if (!signal.aborted) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  return <section className="company-review" aria-labelledby={headingId}>
    <h3 id={headingId}>{own ? 'Đánh giá của bạn' : 'Viết đánh giá'}</h3>
    {feedback && <small className="company-review-feedback" role="alert">{feedback}</small>}
    {loading ? <p role="status">Đang tải đánh giá của bạn...</p> : loadError
      ? <><p className="company-review-feedback" role="alert">{loadError}</p><Button type="button" variant="outline" onClick={() => reload(controller.current.signal)}>Thử lại</Button></>
      : state && <>
        {own && <>
          <p role="status"><Badge tone={own.status === 'APPROVED' ? 'success' : own.status === 'REJECTED' ? 'danger' : 'warning'}>{reviewStatus[own.status]}</Badge></p>
          {own.rejectionReason && <p><strong>Lý do từ chối</strong><br />{own.rejectionReason}</p>}
          {!editing && <div className="company-review">
            <strong>{own.title}</strong><small>{own.rating}/5 sao{own.isAnonymous ? ' · Ẩn danh' : ''}</small>
            <p>Ưu điểm: {own.pros}</p><p>Hạn chế: {own.cons}</p>
          </div>}
        </>}
        {(own?.status === 'REJECTED' || !own) && !state.eligible && <p>{reviewEligibilityMessage}</p>}
        {own?.status === 'REJECTED' && state.eligible && !editing &&
          <div><Button type="button" variant="outline" onClick={beginEditing}>Sửa và gửi lại</Button></div>}
        {state.eligible && (!own || editing) && <form className="company-review-form" aria-labelledby={headingId} method="post" onSubmit={submit} aria-busy={saving}>
          <Input as="select" label="Số sao" name="rating" value={draft.rating} disabled={saving}
            onChange={(event) => setDraft({ ...draft, rating: Number(event.target.value) })}>
            {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} sao</option>)}
          </Input>
          {reviewFields.map(({ name, label, limit, as }) => <Input key={name} as={as} label={label} name={name}
            required maxLength={limit} value={draft[name]} readOnly={saving} error={errors[name]}
            onChange={(event) => {
              setDraft({ ...draft, [name]: event.target.value })
              if (errors[name]) setErrors({ ...errors, [name]: '' })
            }} />)}
          <label className="company-review-anonymous">
            <input type="checkbox" name="isAnonymous" checked={draft.isAnonymous} disabled={saving}
              onChange={(event) => setDraft({ ...draft, isAnonymous: event.target.checked })} /> Đăng ẩn danh
          </label>
          <div className="company-public-actions">
            <Button type="submit" disabled={saving}>{saving ? 'Đang gửi...' : editing ? 'Gửi lại đánh giá' : 'Gửi đánh giá'}</Button>
            {editing && <Button type="button" variant="outline" disabled={saving} onClick={() => setEditing(false)}>Hủy</Button>}
          </div>
        </form>}
      </>}
  </section>
}

export default function CompanyPage() {
  const { session, logout } = useAuth()
  const { id } = useParams()
  const [state, setState] = useState({ id, loading: true, error: '', company: null })
  const requestRef = useRef(0)
  const company = state.id === id ? state.company : null
  const loading = state.id !== id || state.loading
  useRouteIndexing(!loading && !state.error && Number(id) === company?.id)
  const follow = useCompanyFollow(company ? id : null, session?.user?.role === 'CANDIDATE' ? session.context : null)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportMessage, setReportMessage] = useState('')

  const load = useCallback(() => {
    const request = ++requestRef.current
    setState((current) => ({ id, loading: true, error: '', company: current.id === id ? current.company : null }))
    return companiesApi.get(id).then((result) => {
      if (request === requestRef.current) setState({ id, loading: false, error: '', company: result })
    }).catch((error) => {
      if (request !== requestRef.current) return
      setState((current) => ({
        id,
        loading: false,
        error: error.status === 404 ? '' : error.message || 'Vui lòng thử lại.',
        company: error.status === 404 ? null : current.company
      }))
    })
  }, [id])

  useEffect(() => {
    load()
    return () => { requestRef.current += 1 }
  }, [load])

  return <AppShell user={session?.user} logout={logout}><main className="company-public-page">
    <Link className="company-directory-back" to="/companies">← Danh sách doanh nghiệp</Link>
    {!loading && state.error && <ErrorState title="Không tải được thông tin doanh nghiệp" description={state.error} onRetry={load} />}
    {loading && !company && <div className="company-loading" role="progressbar" aria-label="Đang tải thông tin doanh nghiệp"><Skeleton height={160} /><Skeleton height={320} /></div>}
    {!loading && !state.error && !company && <EmptyState title="Không tìm thấy doanh nghiệp" description="Hồ sơ doanh nghiệp có thể đã bị gỡ. Bạn có thể xem các doanh nghiệp khác trong danh sách." />}
    {company && <>
      <header className="company-public-header">
        <CompanyLogo company={company} className="company-public-logo" fallbackAs="div" />
        <div>
          <p className="eyebrow">NHÀ TUYỂN DỤNG</p>
          <div className="company-public-name">
            <h1>{company.name}</h1>
            {company.isVerified === true && <Badge tone="success">Đã xác minh</Badge>}
          </div>
          <p>{company.address || 'Địa chỉ đang cập nhật'}{company.website && <> · <a href={company.website} target="_blank" rel="noreferrer">Trang web doanh nghiệp</a></>}</p>
          {['CANDIDATE', 'RECRUITER'].includes(session?.user?.role) && <div className="company-public-actions">
            {session.user.role === 'CANDIDATE' && <button className="primary-button" onClick={follow.toggle} disabled={follow.state?.pending || typeof follow.state?.following !== 'boolean'}>{follow.state?.following ? 'Đang theo dõi' : 'Theo dõi doanh nghiệp'}</button>}
            <Button variant="outline" onClick={() => setReportOpen(true)}>Báo cáo</Button>
          </div>}
          {follow.state?.message && <small role="status">{follow.state.message}{follow.state.following === null && !follow.state.pending &&
            <> <button type="button" className="ghost-button" onClick={follow.retry}>Kiểm tra lại</button></>}</small>}
          {reportMessage && <small role="status">{reportMessage}</small>}
        </div>
      </header>
      <CompanyFacts company={company} />
      <ReportModal open={reportOpen} onClose={() => setReportOpen(false)} targetType="COMPANY" targetId={company.id} targetName={company.name} onSuccess={setReportMessage} />
      <section className="company-public-content"><article><h2>Giới thiệu doanh nghiệp</h2><p>{company.description || 'Thông tin doanh nghiệp đang được cập nhật.'}</p><h2>Đánh giá {company.averageRating ? `★ ${Number(company.averageRating).toFixed(1)}/5` : ''}</h2>{company.reviews?.length ? company.reviews.map((item) => <div className="company-review" key={item.id}><strong>{'★'.repeat(item.rating)} {item.title}</strong><small>{item.author ? item.author.fullName : 'Ẩn danh'} · {new Date(item.createdAt).toLocaleDateString('vi-VN')}</small><p>Ưu điểm: {item.pros}</p><p>Hạn chế: {item.cons}</p></div>) : <p>Chưa có đánh giá đã duyệt.</p>}{session?.user?.role === 'CANDIDATE' && <CompanyReviewForm
        key={`${company.id}:${session.context.generation}`} companyId={company.id} />
      }</article><section><div className="public-list-heading"><div><p className="eyebrow">CƠ HỘI TẠI {company.name?.toUpperCase()}</p><h2>{company.jobs?.length || 0} việc làm đang tuyển</h2></div></div>{company.jobs?.length ? <div className="company-job-list">{company.jobs.map((job) => <Link className="company-job-card" to={`/jobs/${job.id}`} key={job.id}><strong>{job.title}</strong><span>{job.location || 'Toàn quốc'} · {employmentLabels[job.employmentType] || 'Linh hoạt'}</span><b>{formatSalary(job, { separator: ' – ' })}</b><small>{job.applicantCount || 0} người đã ứng tuyển{job.deadline ? ` · Hạn ${new Date(job.deadline).toLocaleDateString('vi-VN')}` : ''}</small></Link>)}</div> : <EmptyState title="Chưa có việc làm đang tuyển" description="Doanh nghiệp hiện chưa có vị trí công khai còn nhận hồ sơ." />}</section></section>
    </>}
  </main></AppShell>
}
