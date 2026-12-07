import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import CompanyLogo from './CompanyLogo'
import HomePages from './HomePages'
import SaveHeart from './SaveHeart'
import { EmptyState, ErrorState, Skeleton } from './ui'
import {
  buildHomeJobFilterOptions,
  filterHomeJobs,
  HOME_JOB_FILTER_ALL,
  HOME_JOB_FILTER_TYPES
} from '../utils/homeJobFilters'
import { formatJobExperience } from '../utils/jobExperience'
import formatSalary from '../utils/formatJobSalary'
import { unclassifiedCategory, unclassifiedCategoryLabel } from '../hooks/useJobCategories'

const employmentLabels = {
  FULL_TIME: 'Toàn thời gian',
  PART_TIME: 'Bán thời gian',
  INTERNSHIP: 'Thực tập',
  CONTRACT: 'Hợp đồng',
  REMOTE: 'Từ xa',
  HYBRID: 'Kết hợp'
}

function JobCard({ job, saved, saving, onSave, query = '' }) {
  const detailUrl = `/jobs/${job.id}${query}`
  return <article className="home-job-card">
    {onSave && <button type="button" className="home-save-job" aria-pressed={saved} disabled={saving}
      aria-label={`${saved ? 'Bỏ lưu' : 'Lưu'} việc làm: ${job.title}`} onClick={() => onSave(job)}>
      <SaveHeart saved={saved} />
    </button>}
    <div className="card-company">
      <CompanyLogo company={job.company} className="public-logo" />
      <div>
        <Link to={detailUrl}><h3>{job.title}</h3></Link>
        <Link to={`/companies/${job.company.id}`}>{job.company.name}</Link>
      </div>
    </div>
    <p>{[job.location?.trim() || 'Chưa cập nhật địa điểm', employmentLabels[job.employmentType]].filter(Boolean).join(' · ')}</p>
    <p>Kinh nghiệm: {formatJobExperience(job.requiredYearsExperience)}</p>
    <strong>{formatSalary(job, { showBounds: true, separator: ' – ' })}</strong>
    {job.skills?.length > 0 && <div className="home-job-skills">{job.skills.slice(0, 3).map(({ skill }) => <span key={skill.id || skill.name}>{skill.name}</span>)}</div>}
    <Link className="card-link" to={detailUrl}>Xem chi tiết <span aria-hidden="true">→</span></Link>
  </article>
}

function FilterChips({ id, label, options, selected, onSelect }) {
  const scrollRef = useRef(null)
  const [edges, setEdges] = useState({ start: true, end: true })

  function measure() {
    const row = scrollRef.current
    if (!row) return
    const start = row.scrollLeft <= 1
    const end = row.scrollWidth - row.clientWidth - row.scrollLeft <= 1
    setEdges((previous) => previous.start === start && previous.end === end ? previous : { start, end })
  }

  useEffect(() => {
    const row = scrollRef.current
    if (!row) return undefined
    row.scrollLeft = 0
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(row.firstElementChild)
    return () => observer.disconnect()
  }, [options])

  function move(direction) {
    const row = scrollRef.current
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollBy({ left: direction * row.clientWidth * .8, behavior: reduceMotion ? 'instant' : 'smooth' })
  }

  return <div className="home-chip-navigation">
    <button type="button" className="home-arrow" aria-label={`Cuộn lựa chọn ${label} sang trái`} aria-controls={id} disabled={edges.start} onClick={() => move(-1)}>‹</button>
    <div id={id} ref={scrollRef} className="home-filter-chips" role="group" aria-label={`Lọc theo ${label}`} onScroll={measure}>
      <div className="home-chip-track">
        <button type="button" aria-pressed={selected === HOME_JOB_FILTER_ALL} onClick={() => onSelect(HOME_JOB_FILTER_ALL)}>Tất cả</button>
        {options.map((option) => <button type="button" key={option.value} aria-pressed={selected === option.value} onClick={() => onSelect(option.value)}>{option.label}</button>)}
        {!options.length && <span className="home-filter-no-data">Các tin trong mục này chưa có thông tin {label}.</span>}
      </div>
    </div>
    <button type="button" className="home-arrow" aria-label={`Cuộn lựa chọn ${label} sang phải`} aria-controls={id} disabled={edges.end} onClick={() => move(1)}>›</button>
  </div>
}

export default function HomeJobSection({
  id,
  eyebrow,
  title,
  jobs,
  loading = false,
  error = '',
  onRetry,
  emptyTitle,
  emptyDescription,
  browseTo = '/jobs',
  browseLabel = 'Xem tất cả việc làm',
  unavailableReason = '',
  maxVisible = 6,
  readFilteredJobs,
  categories,
  savedIds,
  savingIds,
  onSave
}) {
  const [filterType, setFilterType] = useState('location')
  const [filterValue, setFilterValue] = useState(HOME_JOB_FILTER_ALL)
  const [page, setPage] = useState(1)
  const [filterResult, setFilterResult] = useState(null)
  const [filterRetry, setFilterRetry] = useState(0)
  const [invalidCategory, setInvalidCategory] = useState(false)
  const optionsByType = useMemo(() => buildHomeJobFilterOptions(jobs), [jobs])
  const options = useMemo(() => filterType === 'category' ? [
    { value: unclassifiedCategory, label: unclassifiedCategoryLabel },
    ...categories.items.map(item => ({ value: item.slug, label: item.name }))
  ] : optionsByType[filterType] || [], [categories.items, filterType, optionsByType])
  const effectiveValue = filterType === 'category' || options.some(option => option.value === filterValue) ? filterValue : HOME_JOB_FILTER_ALL
  const remoteFilter = ['category', 'experience', 'location'].includes(filterType) && effectiveValue !== HOME_JOB_FILTER_ALL
  const [browsePath, browseSearch] = browseTo.split('?')
  const filterQuery = useMemo(() => {
    if (!remoteFilter) return ''
    const params = new URLSearchParams(browseSearch)
    params.set(filterType, effectiveValue)
    return params.toString()
  }, [browseSearch, effectiveValue, filterType, remoteFilter])
  useEffect(() => {
    if (!filterQuery) return undefined
    let active = true
    readFilteredJobs(Object.fromEntries(new URLSearchParams(filterQuery)), () => active)
      .then((items) => { if (active) setFilterResult({ query: filterQuery, items }) })
      .catch(error => {
        if (!active) return
        if (filterType === 'category' && error.jobCategoryField === 'category') {
          setFilterValue(HOME_JOB_FILTER_ALL)
          setInvalidCategory(true)
        } else {
          setFilterResult({ query: filterQuery, error: true })
        }
      })
    return () => { active = false }
  }, [filterQuery, filterRetry, filterType, readFilteredJobs])
  const remote = filterQuery && filterResult?.query === filterQuery ? filterResult : null
  const filteredJobs = useMemo(
    () => filterQuery ? (remote?.items || []) : filterHomeJobs(jobs, filterType, effectiveValue),
    [effectiveValue, filterQuery, filterType, jobs, remote]
  )
  const currentFilterLabel = HOME_JOB_FILTER_TYPES.find(({ value }) => value === filterType)?.label || 'bộ lọc'

  function changeFilterType(event) {
    setFilterType(event.target.value)
    setFilterValue(HOME_JOB_FILTER_ALL)
    setFilterResult(null)
    setInvalidCategory(false)
    setPage(1)
  }

  function selectFilter(value) {
    if (value !== filterValue) setFilterResult(null)
    setInvalidCategory(false)
    setFilterValue(value)
    setPage(1)
  }

  function retryFilteredJobs() {
    setFilterResult(null)
    setFilterRetry(attempt => attempt + 1)
  }

  return <section className={`home-section home-job-section${unavailableReason ? ' home-no-cv-section' : ''}`} aria-labelledby={id}>
    <div className="section-title">
      <div><p className="eyebrow">{eyebrow}</p><h2 id={id}>{title}</h2></div>
      {!unavailableReason && <Link to={filterQuery ? `${browsePath}?${filterQuery}` : browseTo}>{browseLabel} <span aria-hidden="true">→</span></Link>}
    </div>
    {loading ? <div className="home-card-grid" role="progressbar" aria-label={`Đang tải ${title.toLocaleLowerCase('vi')}`}>{[1, 2, 3].map((item) => <Skeleton key={item} height={180} />)}</div>
      : error ? <ErrorState title="Không tải được việc làm" description="Vui lòng thử lại để xem các cơ hội đang tuyển." onRetry={onRetry} />
        : unavailableReason ? <EmptyState title={emptyTitle} description={unavailableReason} />
          : <>
            <div className="home-job-filter" role="group" aria-label={`Bộ lọc ${title}`}>
              <label className="home-filter-type" htmlFor={`${id}-filter-type`}>
                <span>Lọc theo</span>
                <select id={`${id}-filter-type`} value={filterType} onChange={changeFilterType}>
                  {HOME_JOB_FILTER_TYPES.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
                </select>
              </label>
              <FilterChips id={`${id}-chips`} label={currentFilterLabel.toLocaleLowerCase('vi')} options={options} selected={effectiveValue} onSelect={selectFilter} />
            </div>
            {filterType === 'category' && categories.loading && <p role="status">Đang tải danh mục…</p>}
            {filterType === 'category' && categories.error && <div className="ui-error-state" role="alert">
              <strong>Không tải được danh mục ngành nghề</strong>
              <button type="button" className="ghost-button" onClick={categories.retry}>Tải lại danh mục</button>
            </div>}
            {filterType === 'category' && !categories.loading && !categories.error && !categories.items.length && <p role="status">Danh mục ngành nghề đang trống.</p>}
            {invalidCategory && <p role="status">Đã bỏ bộ lọc không hợp lệ.</p>}
            {filterQuery && !remote ? <div className="home-card-grid" role="status" aria-label={`Đang tải việc làm theo ${currentFilterLabel.toLocaleLowerCase('vi')}`}>{[1, 2, 3].map((item) => <Skeleton key={item} height={180} />)}</div>
              : remote?.error ? <ErrorState title={`Không tải được việc làm theo ${currentFilterLabel.toLocaleLowerCase('vi')}`} onRetry={retryFilteredJobs} />
              : filteredJobs.length ? <HomePages key={`${filterType}:${effectiveValue}`} label={title} items={filteredJobs} page={page} pageSize={maxVisible} onPage={setPage} gridClass="home-card-grid"
              renderItem={(job) => <JobCard key={job.id} job={job}
                query={filterQuery ? `?${filterQuery}` : browseSearch ? `?${browseSearch}` : ''}
                saved={savedIds?.has(job.id) ?? false} saving={savingIds?.has(job.id)} onSave={onSave} />}
            /> : effectiveValue !== HOME_JOB_FILTER_ALL
              ? <EmptyState title="Chưa có việc làm phù hợp" description="Chọn “Tất cả” hoặc thử một giá trị lọc khác." />
              : <EmptyState title={emptyTitle} description={emptyDescription} />}
          </>}
  </section>
}
