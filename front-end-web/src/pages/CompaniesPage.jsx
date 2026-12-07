import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import CompanyLogo from '../components/CompanyLogo'
import { Button, EmptyState, ErrorState, Input, Skeleton } from '../components/ui'
import { useAuth } from '../context/auth'
import { useRouteIndexing } from '../hooks/useDocumentMeta'
import { companiesApi } from '../services/api'
import '../public.css'

export default function CompaniesPage() {
  const { session, logout } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [draft, setDraft] = useState(() => ({ search: searchParams.get('search') || '', industry: searchParams.get('industry') || '' }))
  const [data, setData] = useState({ items: [], industries: [], pagination: null })
  const query = searchParams.toString()
  const [result, setResult] = useState(null)
  const state = result?.query === query ? result : { loading: true, error: '' }
  const requestRef = useRef(0)
  const currentPage = data.pagination?.page ?? 1
  const canGoBack = !state.loading && currentPage > 1
  const canGoForward = !state.loading && currentPage < data.pagination?.totalPages
  useRouteIndexing(!state.error)
  const load = useCallback(() => {
    const request = ++requestRef.current
    setResult({ query, loading: true, error: '' })
    const params = new URLSearchParams(query)
    params.delete('includeDemo')
    return companiesApi.list(Object.fromEntries(params)).then((data) => {
      if (request !== requestRef.current) return
      const lastPage = Math.max(1, data.pagination.totalPages)
      if (data.pagination.page > lastPage) {
        const next = new URLSearchParams(query)
        if (lastPage === 1) next.delete('page')
        else next.set('page', String(lastPage))
        setSearchParams(next, { replace: true })
        return
      }
      setData(data)
      setResult({ query, loading: false, error: '' })
    }).catch((error) => {
      if (request === requestRef.current) setResult({ query, loading: false, error: error.message })
    })
  }, [query, setSearchParams])
  useEffect(() => {
    load()
    return () => { requestRef.current += 1 }
  }, [load])
  useEffect(() => { const params = new URLSearchParams(query); setDraft({ search: params.get('search') || '', industry: params.get('industry') || '' }) }, [query])

  function apply(event) {
    event.preventDefault()
    setSearchParams(Object.fromEntries(Object.entries({ ...draft, page: '' }).filter(([, value]) => value)))
  }

  function changePage(page) {
    const next = new URLSearchParams(searchParams)
    if (page === 1) next.delete('page')
    else next.set('page', String(page))
    setSearchParams(next)
  }

  function resetFilters() {
    setDraft({ search: '', industry: '' })
    setSearchParams({})
  }

  return <AppShell user={session?.user} logout={logout}><main className="companies-page">
    <header className="directory-hero">
      <p className="eyebrow">NƠI LÀM VIỆC TIẾP THEO</p>
      <h1>Khám phá doanh nghiệp đang tuyển dụng</h1>
      <p>Tìm hiểu hồ sơ doanh nghiệp và xem các vị trí công khai còn nhận hồ sơ.</p>
      <form onSubmit={apply} role="search">
        <Input label="Tìm doanh nghiệp" name="search" value={draft.search} onChange={(event) => setDraft({ ...draft, search: event.target.value })} placeholder="Tên, ngành hoặc địa điểm..." />
        <Input as="select" label="Ngành" name="industry" value={draft.industry} onChange={(event) => setDraft({ ...draft, industry: event.target.value })}>
          <option value="">Tất cả ngành</option>
          {data.industries.map((industry) => <option key={industry}>{industry}</option>)}
        </Input>
        <Button type="submit">Tìm kiếm</Button>
        <Button variant="ghost" onClick={resetFilters}>Đặt lại</Button>
      </form>
    </header>
  <section className="directory-content" aria-labelledby="company-list-title"><div className="section-title"><div><p className="eyebrow">DANH SÁCH DOANH NGHIỆP</p><h2 id="company-list-title">{state.error || state.loading ? "Danh sách doanh nghiệp" : `${data.pagination?.total || 0} doanh nghiệp đang tuyển`}</h2></div></div>{state.error ? <ErrorState title="Chưa tải được danh sách doanh nghiệp" description={state.error} onRetry={load} /> : state.loading ? <div className="directory-grid" role="progressbar" aria-label="Đang tải danh sách doanh nghiệp">{[1, 2, 3, 4, 5, 6].map((item) => <Skeleton key={item} height={220} />)}</div> : data.items.length ? <div className="directory-grid">{data.items.map((company) => <article className="directory-card" key={company.id}><CompanyLogo company={company} className="public-logo large" /><div><h3><Link to={`/companies/${company.id}`}>{company.name}</Link></h3><p>{company.industry || 'Chưa cập nhật ngành'}{company.address ? ` · ${company.address}` : ''}</p></div><p>{company.description || 'Doanh nghiệp chưa cập nhật phần giới thiệu.'}</p><div className="directory-card-footer"><strong>{company.activeJobCount} việc làm đang tuyển</strong><Link to={`/companies/${company.id}`}>Xem doanh nghiệp →</Link></div></article>)}</div> : <EmptyState title="Không tìm thấy doanh nghiệp" description="Hãy thử từ khóa khác hoặc đặt lại bộ lọc." />}{!state.error && data.pagination?.totalPages > 1 && <nav className="home-job-pagination" aria-label="Phân trang doanh nghiệp">
      <button type="button" className="home-arrow" aria-label="Trang trước" aria-disabled={!canGoBack} onClick={() => { if (canGoBack) changePage(currentPage - 1) }}><span aria-hidden="true">‹</span></button>
      <span role="status">Trang {currentPage} / {data.pagination.totalPages}</span>
      <button type="button" className="home-arrow" aria-label="Trang sau" aria-disabled={!canGoForward} onClick={() => { if (canGoForward) changePage(currentPage + 1) }}><span aria-hidden="true">›</span></button>
    </nav>}</section></main></AppShell>
}
