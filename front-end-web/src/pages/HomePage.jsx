import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AppShell from '../components/AppShell'
import CompanyLogo from '../components/CompanyLogo'
import HomeJobSection from '../components/HomeJobSection'
import HomePages from '../components/HomePages'
import { EmptyState, ErrorState, Skeleton } from '../components/ui'
import { useAuth } from '../context/auth'
import { useJobCategories } from '../hooks/useJobCategories'
import { candidateApi, companiesApi, jobsApi } from '../services/api'
import heroBanner from '../assets/hero-banner.avif'
import '../public.css'

async function readAllPages(readPage, active) {
  const first = await readPage(1)
  const last = first.pagination?.totalPages ?? 1
  const items = new Map(first.items.map((item) => [item.id, item]))
  for (let page = 2; page <= last && active(); page += 1) {
    const next = await readPage(page)
    next.items.forEach((item) => items.set(item.id, item))
  }
  if (active() && first.pagination?.total != null && items.size !== first.pagination.total) {
    throw new Error('Danh sách vừa thay đổi. Vui lòng tải lại.')
  }
  return [...items.values()]
}

function readFilteredJobs(filters, active) {
  return readAllPages((page) => jobsApi.list({ ...filters, page, limit: 50, sort: 'newest' }), active)
}

export default function HomePage() {
  const categories = useJobCategories()
  const { session, logout, isLoading } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState({ keyword: '', location: '' })
  const [jobs, setJobs] = useState([])
  const [noCvJobs, setNoCvJobs] = useState([])
  const [companies, setCompanies] = useState([])
  const [jobState, setJobState] = useState({ loading: true, error: '' })
  const [noCvJobState, setNoCvJobState] = useState({ loading: true, error: '' })
  const [companyState, setCompanyState] = useState({ loading: true, error: '' })
  const [reloadKey, setReloadKey] = useState(0)
  const [companyPage, setCompanyPage] = useState(1)
  const candidateId = session?.user?.role === 'CANDIDATE' ? session.user.id : null
  const [savedState, setSavedState] = useState({ owner: null, ids: new Set(), ready: false })
  const [pendingSaves, setPendingSaves] = useState(new Set())
  const [saveFeedback, setSaveFeedback] = useState('')
  const saving = useRef(new Set())
  const saveOwner = useRef(null)

  useEffect(() => {
    let active = true
    readAllPages((page) => jobsApi.list({ page, limit: 50, sort: 'newest' }), () => active)
      .then((items) => { if (active) setJobs(items) })
      .catch((error) => { if (active) setJobState({ loading: false, error: error.message }) })
      .finally(() => { if (active) setJobState((state) => ({ ...state, loading: false })) })
    readAllPages((page) => jobsApi.list({ page, limit: 50, sort: 'newest', requiresCv: 'false' }), () => active)
      .then((items) => { if (active) setNoCvJobs(items.filter((job) => job.requiresCv === false)) })
      .catch((error) => { if (active) setNoCvJobState({ loading: false, error: error.message }) })
      .finally(() => { if (active) setNoCvJobState((state) => ({ ...state, loading: false })) })
    readAllPages((page) => companiesApi.list({ page, limit: 24 }), () => active)
      .then((items) => { if (active) setCompanies(items) })
      .catch((error) => { if (active) setCompanyState({ loading: false, error: error.message }) })
      .finally(() => { if (active) setCompanyState((state) => ({ ...state, loading: false })) })
    return () => { active = false }
  }, [reloadKey])

  useEffect(() => {
    saveOwner.current = candidateId
    if (candidateId == null) return undefined
    let active = true
    candidateApi.savedJobs().then((items) => {
      if (active) setSavedState({ owner: candidateId, ids: new Set(items.map((item) => item.jobId)), ready: true })
    }).catch(() => { if (active) setSaveFeedback('Không tải được danh sách đã lưu. Vui lòng tải lại trang.') })
    return () => { active = false; saveOwner.current = null }
  }, [candidateId])

  async function toggleSaved(job) {
    if (!session) {
      navigate(`/login?returnTo=${encodeURIComponent(`/jobs/${job.id}#continue-save`)}`)
      return
    }
    if (candidateId == null || savedState.owner !== candidateId || !savedState.ready || saving.current.has(job.id)) return
    const remove = savedState.ids.has(job.id)
    saving.current.add(job.id)
    setPendingSaves(new Set(saving.current))
    setSaveFeedback('')
    try {
      await (remove ? candidateApi.unsaveJob(job.id) : candidateApi.saveJob(job.id))
      if (saveOwner.current === candidateId) {
        setSavedState((current) => {
          if (current.owner !== candidateId) return current
          const ids = new Set(current.ids)
          if (remove) ids.delete(job.id)
          else ids.add(job.id)
          return { ...current, ids }
        })
        setSaveFeedback(remove ? 'Đã bỏ lưu việc làm.' : 'Đã lưu việc làm.')
      }
    } catch (error) {
      if (saveOwner.current === candidateId) setSaveFeedback(error.message || 'Không thể cập nhật việc làm đã lưu.')
    } finally {
      saving.current.delete(job.id)
      setPendingSaves(new Set(saving.current))
    }
  }

  const saveProps = {
    savedIds: savedState.owner === candidateId ? savedState.ids : undefined,
    savingIds: pendingSaves,
    onSave: !isLoading && (!session || (candidateId != null && savedState.owner === candidateId && savedState.ready)) ? toggleSaved : undefined
  }

  const featuredCompanies = companies.filter(({ id, name }) => id !== 1 || name !== 'Demo Technology')
  const companyById = useMemo(() => new Map(companies.map((company) => [company.id, company])), [companies])
  const homepageJobs = useMemo(() => jobs.map((job) => ({
    ...job,
    company: { ...job.company, industry: companyById.get(job.company?.id)?.industry || null }
  })), [companyById, jobs])
  const homepageNoCvJobs = useMemo(() => noCvJobs.map((job) => ({
    ...job,
    company: { ...job.company, industry: companyById.get(job.company?.id)?.industry || null }
  })), [companyById, noCvJobs])
  const popularSkills = useMemo(() => {
    const counts = new Map()
    homepageJobs.forEach((job) => job.skills?.forEach(({ skill }) => counts.set(skill.name, (counts.get(skill.name) || 0) + 1)))
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi')).slice(0, 8)
  }, [homepageJobs])

  function submitSearch(event) {
    event.preventDefault()
    const params = new URLSearchParams()
    if (search.keyword.trim()) params.set('search', search.keyword.trim())
    if (search.location.trim()) params.set('location', search.location.trim())
    navigate(`/jobs${params.size ? `?${params}` : ''}`)
  }

  function retryLoad() {
    setCompanyPage(1)
    setJobState({ loading: true, error: '' })
    setNoCvJobState({ loading: true, error: '' })
    setCompanyState({ loading: true, error: '' })
    setReloadKey((key) => key + 1)
  }

  return <AppShell user={session?.user} logout={logout}>
    <main className="home-page">
      <section className="home-hero" aria-labelledby="home-title">
        <img className="home-hero-media" src={heroBanner} alt="" aria-hidden="true" fetchPriority="high" />
        <div className="home-hero-content">
          <div className="home-hero-copy"><p className="eyebrow">NỀN TẢNG KẾT NỐI VIỆC LÀM</p><h1 id="home-title">Kết nối cơ hội <span className="home-nowrap">việc làm,</span> <span className="home-nowrap">kiến tạo tương lai</span></h1><p>Job Connect giúp người tìm việc khám phá cơ hội nghề nghiệp và hỗ trợ doanh nghiệp tìm hồ sơ phù hợp với nhu cầu tuyển dụng.</p></div>
          <form className="home-search" role="search" onSubmit={submitSearch}><label><span>Từ khóa</span><input value={search.keyword} onChange={(event) => setSearch({ ...search, keyword: event.target.value })} placeholder="Chức danh, kỹ năng..." /></label><label><span>Địa điểm</span><input value={search.location} onChange={(event) => setSearch({ ...search, location: event.target.value })} placeholder="Tỉnh, thành phố..." /></label><button className="primary-button">Tìm việc làm</button></form>
        </div>
      </section>

      <p className="home-save-feedback" role="status">{saveFeedback}</p>

      <HomeJobSection
        readFilteredJobs={readFilteredJobs} categories={categories}
        {...saveProps}
        id="featured-jobs"
        eyebrow="CƠ HỘI ĐANG TUYỂN"
        title="Việc làm nổi bật"
        jobs={homepageJobs}
        loading={jobState.loading}
        error={jobState.error}
        onRetry={retryLoad}
        emptyTitle="Chưa có việc làm đang tuyển"
        emptyDescription="Các cơ hội mới sẽ xuất hiện tại đây khi được doanh nghiệp đăng và duyệt."
      />

      <HomeJobSection
        readFilteredJobs={readFilteredJobs} categories={categories}
        {...saveProps}
        id="no-cv-jobs"
        eyebrow="ỨNG TUYỂN NHANH"
        title="Việc làm không cần CV"
        jobs={homepageNoCvJobs}
        loading={noCvJobState.loading}
        error={noCvJobState.error}
        onRetry={retryLoad}
        emptyTitle="Chưa có việc làm không yêu cầu CV"
        emptyDescription="Các cơ hội ứng tuyển không cần CV sẽ xuất hiện tại đây khi có tin phù hợp."
        browseTo="/jobs?requiresCv=false"
        browseLabel="Xem việc làm không cần CV"
      />

      <section className="home-section home-soft-section" aria-labelledby="popular-skills"><div className="section-title"><div><p className="eyebrow">NHU CẦU TUYỂN DỤNG</p><h2 id="popular-skills">Kỹ năng tuyển dụng nổi bật</h2></div></div>{jobState.loading ? <div className="skill-category-grid home-compact-content">{[1, 2, 3, 4].map((item) => <Skeleton key={item} height={84} />)}</div> : jobState.error ? <ErrorState title="Không tải được kỹ năng" description="Kỹ năng được tổng hợp từ danh sách việc làm. Vui lòng thử lại." onRetry={retryLoad} /> : popularSkills.length ? <div className="skill-category-grid home-compact-content">{popularSkills.map(([skill, count]) => <Link to={`/jobs?skill=${encodeURIComponent(skill)}`} key={skill}><strong>{skill}</strong><span>Có mặt trong {count} việc làm nổi bật</span></Link>)}</div> : <EmptyState title="Chưa có dữ liệu kỹ năng" description="Dữ liệu sẽ được tổng hợp từ các việc làm đang tuyển." />}</section>

      <section className="home-section home-company-section" aria-labelledby="featured-companies">
        <div className="section-title">
          <div><p className="eyebrow">DOANH NGHIỆP ĐANG TUYỂN</p><h2 id="featured-companies">Doanh nghiệp nổi bật</h2></div>
          <Link to="/companies">Khám phá doanh nghiệp →</Link>
        </div>
        {companyState.loading ? <div className="company-preview-grid home-compact-content">{[1, 2, 3].map((item) => <Skeleton key={item} height={128} />)}</div>
          : companyState.error ? <ErrorState title="Không tải được doanh nghiệp" description="Vui lòng thử lại để khám phá doanh nghiệp đang tuyển." onRetry={retryLoad} />
          : featuredCompanies.length ? <HomePages label="Doanh nghiệp nổi bật" items={featuredCompanies} page={companyPage} onPage={setCompanyPage} gridClass="company-preview-grid"
              renderItem={(company) => <Link className="company-preview-card" to={`/companies/${company.id}`} key={company.id}>
                <CompanyLogo company={company} className="public-logo" decorative />
                <strong>{company.name}</strong>
                <small>{company.activeJobCount} vị trí đang tuyển</small>
              </Link>}
            />
          : <EmptyState title="Chưa có doanh nghiệp đang tuyển" />}
      </section>

      <section className="home-section how-section" aria-labelledby="how-title"><div className="section-title"><div><p className="eyebrow">BẮT ĐẦU DỄ DÀNG</p><h2 id="how-title">Tìm việc qua ba bước</h2></div></div><div className="how-grid"><article><span>01</span><h3>Tìm kiếm</h3><p>Dùng từ khóa và bộ lọc để thu hẹp các cơ hội phù hợp.</p></article><article><span>02</span><h3>Khám phá</h3><p>Xem kỹ thông tin công việc, kỹ năng và hồ sơ doanh nghiệp.</p></article><article><span>03</span><h3>Ứng tuyển</h3><p>Đăng nhập, chọn CV và gửi hồ sơ trực tiếp trên Job Connect.</p></article></div></section>

      <section className="home-cta"><div><p className="eyebrow">BẠN ĐÃ SẴN SÀNG?</p><h2>Một nơi cho <span className="home-nowrap">người tìm việc</span> và <span className="home-nowrap">nhà tuyển dụng</span></h2><p>Tạo tài khoản để lưu việc làm, quản lý hồ sơ hoặc bắt đầu tuyển người phù hợp.</p></div><div><Link className="primary-button" to="/register">Tạo tài khoản người tìm việc</Link><Link className="secondary-button" to="/register?role=RECRUITER">Đăng tuyển dụng</Link></div></section>
    </main>
  </AppShell>
}
