import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { Button, Modal, Toast } from '../components/ui'
import { useAuth } from '../context/auth'
import { isCurrentSession, recruiterApi } from '../services/api'
import './recruiter-talent.css'

const fieldLabels = {
  q: 'Từ khóa', desiredPosition: 'Vị trí mong muốn', location: 'Địa điểm', skillIds: 'Kỹ năng',
  minExperience: 'Kinh nghiệm từ', maxExperience: 'Kinh nghiệm đến',
  employmentType: 'Hình thức làm việc', minSalary: 'Lương từ', maxSalary: 'Lương đến',
  jobId: 'Tin tuyển dụng', filters: 'Bộ lọc'
}
const emptyFilters = Object.fromEntries(Object.keys(fieldLabels).filter((key) => key !== 'filters').map((key) => [key, '']))
const employment = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }
const invitationLabels = { PENDING: 'Đang chờ phản hồi', ACCEPTED: 'Đã chấp nhận lời mời', DECLINED: 'Đã từ chối lời mời' }
const inviteErrors = {
  ALREADY_APPLIED: 'Người tìm việc đã ứng tuyển tin này.',
  INVITATION_ALREADY_RESPONDED: 'Lời mời cho tin này đã được phản hồi.',
  TALENT_UNAVAILABLE: 'Hồ sơ không còn khả dụng.',
  JOB_NOT_FOUND: 'Tin tuyển dụng không còn khả dụng. Hãy chọn lại tin.',
  JOB_INELIGIBLE: 'Tin tuyển dụng đã đóng hoặc hết hạn. Hãy chọn lại tin.',
  COMPANY_VERIFICATION_REQUIRED: 'Doanh nghiệp cần được xác minh để gửi lời mời.',
  CONCURRENT_UPDATE: 'Trạng thái vừa thay đổi. Hãy kiểm tra lại trước khi gửi.'
}
const pageSize = 20
const validId = (value) => /^\d+$/.test(String(value ?? '')) && Number(value) > 0 && Number(value) <= 2147483647
const hasExpired = (deadline) => Boolean(deadline && Date.parse(deadline) <= Date.now())
const isOpenJob = (job) => job.status === 'PUBLISHED' && !hasExpired(job.deadline)
const isDenied = (error) => [401, 403].includes(error?.status)

function formFilters(source = {}) {
  return Object.fromEntries(Object.keys(emptyFilters).map((name) => [name, String(source[name] ?? '')]))
}

function normalizeTalentFilters(draft) {
  const filters = Object.fromEntries(Object.entries(formFilters(draft)).flatMap(([key, value]) => value.trim() ? [[key, value.trim()]] : []))
  const issues = {}
  for (const [key, max] of [['q', 120], ['desiredPosition', 180], ['location', 150]]) {
    if (Array.from(filters[key] || '').length > max) issues[key] = 'Tối đa ' + max + ' ký tự.'
  }
  if (filters.skillIds) {
    const selected = filters.skillIds.split(',').map((id) => id.trim())
    if (selected.length > 50 || filters.skillIds.length > 600 || !selected.every(validId)) issues.skillIds = 'Chọn tối đa 50 kỹ năng hợp lệ.'
    else filters.skillIds = [...new Set(selected.map(Number))].sort((a, b) => a - b).join(',')
  }
  for (const [min, max, format] of [
    ['minExperience', 'maxExperience', /^\d{1,2}(\.\d)?$/],
    ['minSalary', 'maxSalary', /^\d{1,13}(\.\d{1,2})?$/]
  ]) {
    for (const key of [min, max]) if (filters[key] && !format.test(filters[key])) issues[key] = 'Nhập giá trị thập phân hợp lệ.'
    if (!issues[min] && !issues[max] && min in filters && max in filters && Number(filters[min]) > Number(filters[max])) {
      issues[max] = 'Giá trị tối đa phải lớn hơn hoặc bằng giá trị tối thiểu.'
    }
  }
  if (filters.employmentType && !Object.hasOwn(employment, filters.employmentType)) issues.employmentType = 'Chọn hình thức làm việc hợp lệ.'
  if (filters.jobId && !validId(filters.jobId)) issues.jobId = 'Chọn tin tuyển dụng hợp lệ.'
  if (String(new URLSearchParams({ ...filters, page: 1, limit: pageSize })).length > 4096) issues.filters = 'Bộ lọc vượt giới hạn độ dài tìm kiếm.'
  return { filters, issues }
}

function useRead(key, load, sessionContext) {
  const [request, setRequest] = useState({ key, sequence: 0 })
  const [result, setResult] = useState(null)
  if (request.key !== key) setRequest({ key, sequence: request.sequence + 1 })
  useEffect(() => {
    if (!request.key || !isCurrentSession(sessionContext)) return undefined
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && isCurrentSession(sessionContext)
    load(request.key, controller.signal)
      .then((data) => { if (current()) setResult({ request, data }) })
      .catch((error) => { if (current() && error.code !== 'STALE_SESSION') setResult({ request, error }) })
    return () => controller.abort()
  }, [load, request, sessionContext])
  const current = result?.request === request && request.key === key ? result : null
  return { data: current?.data, error: current?.error, loading: Boolean(key && !current),
    reload: () => {
      if (isCurrentSession(sessionContext)) setRequest((previous) => ({ ...previous, sequence: previous.sequence + 1 }))
    } }
}

const loadList = (key, signal) => recruiterApi.talent(Object.fromEntries(new URLSearchParams(key)), { signal })
const loadDetail = (key, signal) => {
  const [id, job] = key.split(':')
  return recruiterApi.talentDetail(id, job, { signal })
}
const loadSaved = (_key, signal) => recruiterApi.savedTalentSearches({ signal })
const loadFunnel = (job, signal) => recruiterApi.funnel(job, { signal })
const fetchJobs = () => recruiterApi.jobs()
const fetchSkills = () => recruiterApi.skills()

// The shared catalog is public. Hide invalid IDs and entries with recognizable
// private or non-plain-text names before offering them as Talent criteria.
function offeredSkill(skill) {
  if (!validId(skill.id) || skill.isPrivate || skill.isActive === false || typeof skill.name !== 'string') return false
  const name = skill.name.trim()
  return Boolean(name && /^[\p{L}\p{M}\d\p{Zs}.,()'’+&!?%_/–—-]+$/u.test(name) &&
    !/(?:www\.|(?:[\p{L}\d-]+\.)+(?!(?:js|jsx|ts|tsx|hcm)\b)\p{L}{2,}\b|(?:^|\s)(?:\/|uploads\/|storage\/|resumes\/)|%[\da-f]{2}|(?:\d[ ./()+–—-]*){7})/iu.test(name) &&
    !/(?:^|[^\p{L}\p{M}])(?:e-?mail|gmail|hotmail|sđt|sdt|điện thoại|dien thoai|phone|liên hệ|lien he|địa chỉ|dia chi|đường|duong|ngõ|ngo|hẻm|hem|số nhà|so nha|street|road|alley|ngày sinh|sinh ngày|date of birth|cccd|cmnd)(?=$|[^\p{L}\p{M}])/iu.test(name))
}

export default function RecruiterTalentPage() {
  const { session, logout } = useAuth()
  return <AppShell user={session.user} logout={logout}><TalentWorkspace key={session.context.generation}
    owner={session.user.id} sessionContext={session.context} /></AppShell>
}

function TalentWorkspace({ owner, sessionContext }) {
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const savedEntry = location.state?.talent?.owner === owner ? location.state.talent : null
  const applied = formFilters({ ...savedEntry?.filters, jobId: validId(params.get('jobId')) ? String(Number(params.get('jobId'))) : '' })
  const criteria = normalizeTalentFilters(applied).filters
  const appliedKey = JSON.stringify(criteria)
  const page = validId(params.get('page')) ? Number(params.get('page')) : 1
  const drawerId = validId(savedEntry?.drawerId) ? savedEntry.drawerId : null
  const query = String(new URLSearchParams({ ...criteria, page, limit: pageSize }))
  const [draftState, setDraftState] = useState(null)
  const draft = draftState?.key === appliedKey ? draftState.filters : applied
  const [fieldErrors, setFieldErrors] = useState({})
  const [reviewState, setReviewState] = useState(null)
  const reviewing = reviewState?.key === appliedKey ? reviewState.preset : null
  const [skillTerm, setSkillTerm] = useState('')
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const [funnelOpen, setFunnelOpen] = useState(false)
  const [funnelJobId, setFunnelJobId] = useState('')
  const [drawerTrigger, setDrawerTrigger] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const mutation = useRef(false)
  const results = useRead(query, loadList, sessionContext)
  const detail = useRead(drawerId ? drawerId + ':' + applied.jobId : '', loadDetail, sessionContext)
  const catalog = useRead('skills', fetchSkills, sessionContext)
  const jobs = useRead('jobs', fetchJobs, sessionContext)
  const saved = useRead('presets', loadSaved, sessionContext)
  const funnel = useRead(funnelOpen && funnelJobId, loadFunnel, sessionContext)
  const openJobs = (jobs.data || []).filter(isOpenJob)
  const skills = (catalog.data || []).filter(offeredSkill)
  const denied = [results.error, detail.error, jobs.error].find(isDenied)
  const data = denied ? null : results.data
  const profileData = denied ? null : detail.data
  const activeDialog = dialog?.entry === location.key && !denied ? dialog : null
  const currentEntry = useRef(location.key)
  const rowJob = String(data?.job?.id ?? '')
  const detailJob = String(profileData?.job?.id ?? '')
  const listContextReady = rowJob === applied.jobId && Boolean(data)
  const detailContextReady = Boolean(applied.jobId && detailJob === applied.jobId && profileData)
  const canOpenInvite = Boolean(applied.jobId && listContextReady)
  const activeInviteState = activeDialog?.source === 'drawer' ? profileData?.jobState
    : data?.items.find((person) => person.id === activeDialog?.candidateId)?.jobState
  const inviteReady = activeDialog?.kind === 'invite' && activeInviteState?.canInvite === true &&
    (activeDialog.source === 'drawer' ? detailContextReady : listContextReady)
  const errorText = fieldMessages(fieldErrors)

  if (dialog && (dialog.entry !== location.key || denied)) setDialog(null)
  useLayoutEffect(() => {
    currentEntry.current = location.key
    return () => { currentEntry.current = null }
  }, [location.key])

  useEffect(() => {
    if (!isCurrentSession(sessionContext) || !results.data?.pagination || results.error) return
    const last = Math.max(1, results.data.pagination.totalPages)
    if (page > last) {
      const next = new URLSearchParams(location.search)
      next.set('page', String(last))
      navigate({ pathname: location.pathname, search: '?' + next }, {
        replace: true, state: { talent: { owner, filters: JSON.parse(appliedKey), drawerId, drawerParent: null } }
      })
    }
  }, [appliedKey, drawerId, location.pathname, location.search, navigate, owner, page, results.data, results.error, sessionContext])

  function updateDraft(field, value) {
    setDraftState({ key: appliedKey, filters: { ...draft, [field]: value } })
    setFieldErrors((previous) => ({ ...previous, [field]: undefined }))
  }

  function move(next, targetPage, options = {}) {
    const search = new URLSearchParams({ page: targetPage })
    if (next.jobId) search.set('jobId', next.jobId)
    setDialog(null)
    navigate({ pathname: location.pathname, search: '?' + search }, {
      state: { talent: { owner, filters: next, drawerId: options.drawerId || null } }
    })
  }

  function apply(next = draft) {
    const { filters, issues } = normalizeTalentFilters(next)
    setFieldErrors(issues)
    if (Object.keys(issues).length) return
    setReviewState(null)
    setDraftState(null)
    setMobileFiltersOpen(false)
    if (JSON.stringify(filters) === appliedKey && page === 1) {
      setDialog(null)
      results.reload()
    } else move(filters, 1)
  }

  function changeJob(jobId) {
    const next = { ...criteria, jobId }
    if (!jobId) delete next.jobId
    setDraftState({ key: JSON.stringify(next), filters: { ...draft, jobId } })
    setFieldErrors({})
    setReviewState(null)
    setNotice(null)
    move(next, 1, { drawerId })
  }

  function openDrawer(id, trigger) {
    setDrawerTrigger(trigger)
    navigate({ pathname: location.pathname, search: location.search }, {
      state: { talent: { owner, filters: criteria, drawerId: id, drawerParent: location.search } },
      preventScrollReset: true
    })
  }

  function closeDrawer() {
    setDialog(null)
    if (isDenied(detail.error)) { results.reload(); jobs.reload() }
    if (savedEntry?.drawerParent === location.search) navigate(-1)
    else navigate({ pathname: location.pathname, search: location.search }, {
      replace: true, state: { talent: { owner, filters: criteria } }, preventScrollReset: true
    })
  }

  function openDialog(kind, trigger, extra = {}) {
    setDialogError('')
    setNotice(null)
    setDialog({ kind, trigger, entry: location.key, ...extra })
  }

  function startInvite(person, job, state, source, trigger) {
    if (denied || !applied.jobId || String(job?.id) !== applied.jobId || state?.canInvite !== true) return
    if (hasExpired(job.deadline)) { results.reload(); detail.reload(); return }
    setMessage('Nhà tuyển dụng mời bạn ứng tuyển vị trí ' + job.title + '.')
    openDialog('invite', trigger, { candidateId: person.id, candidateName: person.fullName, jobId: job.id, jobTitle: job.title, source })
  }

  function startSave(trigger) {
    const { filters, issues } = normalizeTalentFilters(draft)
    setFieldErrors(issues)
    if (Object.keys(issues).length) return
    setName(Object.keys(filters).length ? '' : 'Tất cả hồ sơ')
    openDialog('save', trigger, { filters })
  }

  function usePreset(preset) {
    if (preset.validation?.status === 'VALID') {
      apply(formFilters(preset.filters))
      return
    }
    if (preset.validation?.status === 'NEEDS_REVIEW') {
      setDraftState({ key: appliedKey, filters: formFilters(preset.validation.draftFilters) })
      setReviewState({ key: appliedKey, preset })
      setFieldErrors({})
      setMobileFiltersOpen(true)
      setDialog(null)
    }
  }

  async function submitDialog(event) {
    event.preventDefault()
    if (!isCurrentSession(sessionContext) || !activeDialog || mutation.current || (activeDialog.kind === 'invite' && !inviteReady)) return
    const snapshot = activeDialog
    const current = () => isCurrentSession(sessionContext) && currentEntry.current === snapshot.entry
    const liveJob = snapshot.source === 'drawer' ? profileData?.job : data?.job
    if (snapshot.kind === 'invite' && hasExpired(liveJob?.deadline)) {
      setDialogError('Tin tuyển dụng đã hết hạn. Hãy chọn lại tin.')
      results.reload()
      detail.reload()
      return
    }
    if (snapshot.kind === 'save' && (!name.trim() || name.trim().length > 150)) {
      setDialogError('Nhập tên bộ lọc từ 1 đến 150 ký tự.')
      return
    }
    if (snapshot.kind === 'invite' && message.length > 2000) return
    mutation.current = true
    setBusy(true)
    setDialogError('')
    setNotice(null)
    try {
      let success
      if (snapshot.kind === 'invite') {
        const sent = await recruiterApi.inviteCandidate(snapshot.candidateId, snapshot.jobId, message.trim() || undefined)
        if (!sent?.id || sent.status !== 'PENDING' || typeof sent.idempotent !== 'boolean') throw new Error('Không thể xác nhận kết quả gửi lời mời.')
        success = sent.idempotent ? 'Lời mời đã được gửi trước đó.' : 'Đã gửi lời mời ứng tuyển.'
      } else if (snapshot.kind === 'save') {
        await recruiterApi.saveTalentSearch(name.trim(), snapshot.filters)
        success = 'Đã lưu bộ lọc.'
      } else if (snapshot.kind === 'delete') {
        await recruiterApi.deleteTalentSearch(snapshot.preset.id)
        success = 'Đã xóa bộ lọc.'
      }
      if (!current()) return
      if (snapshot.kind === 'invite') { results.reload(); detail.reload() } else saved.reload()
      setDialog(snapshot.kind === 'delete' ? { kind: 'saved', entry: snapshot.entry, trigger: snapshot.parentTrigger } : null)
      setNotice({ type: 'success', message: success })
    } catch (error) {
      if (!current() || error.code === 'STALE_SESSION') return
      if (snapshot.kind === 'invite') {
        results.reload()
        detail.reload()
      }
      if (snapshot.kind === 'delete' && error.status === 404) {
        saved.reload()
        setDialog({ kind: 'saved', entry: snapshot.entry, trigger: snapshot.parentTrigger })
        setNotice({ type: 'error', message: 'Bộ lọc đã bị xóa hoặc không còn khả dụng.' })
      } else {
        const fieldDetails = fieldMessages(error.details?.fields)
        setDialogError([inviteErrors[error.code] || error.message, ...fieldDetails].join(' '))
      }
    } finally {
      if (isCurrentSession(sessionContext)) {
        mutation.current = false
        setBusy(false)
      }
    }
  }

  return <>
    <main className="talent-workspace">
      <header className="talent-workspace-heading"><h1>Tìm hồ sơ</h1><p>Tìm hồ sơ nghề nghiệp và gửi lời mời ứng tuyển cho người phù hợp.</p></header>
      {denied ? <Feedback error={denied} retry={() => { results.reload(); detail.reload(); jobs.reload() }} />
        : <>
          <section className="talent-panel talent-context" aria-label="Ngữ cảnh tin tuyển dụng">
            <div className="talent-context-row">
              <span className="talent-context-icon"><Icon name="briefcase" /></span>
              <JobSelect label="Tin tuyển dụng để mời" value={applied.jobId} jobs={openJobs} onChange={changeJob} />
              <div className="talent-context-hint" role="status">
                {applied.jobId && listContextReady ? <><strong>Đang tuyển</strong><br />Trạng thái ứng tuyển và lời mời theo tin này.</>
                  : applied.jobId && results.error ? 'Tin đã chọn không còn khả dụng. Hãy chọn lại tin.'
                    : applied.jobId ? 'Đang kiểm tra tin đã chọn…' : 'Chọn tin đang tuyển để xem độ phù hợp và gửi lời mời.'}
              </div>
              <Button variant="outline" aria-expanded={funnelOpen} aria-controls="talent-funnel" onClick={() => setFunnelOpen(!funnelOpen)}><Icon name="chart" /> Phễu tuyển dụng</Button>
            </div>
            {jobs.error && <p className="talent-inline-error" role="alert">{jobs.error.message} <button className="talent-link" onClick={jobs.reload}>Thử lại</button></p>}
            {funnelOpen && <div className="talent-funnel" id="talent-funnel">
              <JobSelect label="Tin để xem thống kê" value={funnelJobId} jobs={jobs.data || []} onChange={setFunnelJobId} />
              <div aria-live="polite">{funnel.loading ? 'Đang tải phễu…' : funnel.error ? <><span>{funnel.error.message}</span> <button className="talent-link" onClick={funnel.reload}>Thử lại</button></>
                : funnel.data?.funnel ? <dl>{funnel.data.funnel.map(({ stage, value }) => <div key={stage}><dt>{stage}</dt><dd>{value}</dd></div>)}</dl> : 'Chọn tin để xem số liệu tuyển dụng.'}</div>
            </div>}
          </section>
          <Button className="talent-mobile-toggle" variant="outline" aria-expanded={mobileFiltersOpen} aria-controls="talent-filter-panel"
            onClick={() => setMobileFiltersOpen(!mobileFiltersOpen)}>Bộ lọc hồ sơ</Button>
          <div className="talent-workspace-grid">
            <FiltersPanel draft={draft} update={updateDraft} skills={skills} skillTerm={skillTerm} setSkillTerm={setSkillTerm}
              skillError={catalog.error} retrySkills={catalog.reload} onApply={() => apply()} onReset={() => { setSkillTerm(''); apply({ jobId: applied.jobId }) }}
              reviewing={reviewing} jobs={openJobs} mobileOpen={mobileFiltersOpen} />
            <section className="talent-results" aria-label="Kết quả tìm hồ sơ" aria-busy={results.loading}>
              <form className="talent-panel talent-searchbar" onSubmit={(event) => { event.preventDefault(); apply() }}>
                <label>Từ khóa<span className="talent-search-input"><Icon name="search" /><input name="q" value={draft.q} onChange={(event) => updateDraft('q', event.target.value)}
                  placeholder="Họ tên, tiêu đề hồ sơ hoặc vị trí mong muốn" /></span></label>
                <Button type="submit">Tìm kiếm</Button>
                <div className="talent-saved-controls"><button type="button" className="talent-link" onClick={(event) => openDialog('saved', event.currentTarget)}><Icon name="bookmark" /> Bộ lọc đã lưu</button>
                  <button type="button" className="talent-link" onClick={(event) => startSave(event.currentTarget)}>+ Lưu bộ lọc</button></div>
              </form>
              {errorText.length > 0 && <ul className="talent-inline-error" role="alert">{errorText.map((line) => <li key={line}>{line}</li>)}</ul>}
              <div className="talent-results-title"><h2 aria-live="polite">{data ? data.pagination.total + ' hồ sơ phù hợp' : 'Kết quả tìm kiếm'}</h2><small>Mới cập nhật</small></div>
              <FilterSummary filters={criteria} skills={skills} jobs={jobs.data || []} />
              {results.loading ? <Loading />
                : results.error ? <Feedback error={results.error} retry={results.reload} />
                  : data?.items.length ? <div className="talent-cards">{data.items.map((person) =>
                    <CandidateCard key={person.id} person={person} location={applied.location} job={listContextReady ? data.job : null}
                      onView={(trigger) => openDrawer(person.id, trigger)}
                      onInvite={(trigger) => { if (canOpenInvite) startInvite(person, data.job, person.jobState, 'card', trigger) }} />)}</div>
                    : <Feedback clear={() => apply({ jobId: applied.jobId })} />}
              {data?.pagination.total > 0 && <Pagination pagination={data.pagination} onPage={(target) => move(criteria, target)} />}
            </section>
          </div>
        </>}
    </main>
    <Modal open={Boolean(drawerId)} title="Hồ sơ người tìm việc" onClose={closeDrawer} className="talent-drawer" returnFocusTo={drawerTrigger}>
      <div className="talent-drawer-body">
        {denied || detail.error ? <Feedback error={denied || detail.error} retry={() => {
          if (denied) { results.reload(); jobs.reload() }
          detail.reload()
        }} detail />
          : profileData ? <ProfileContent profile={profileData.profile} state={detailContextReady ? profileData.jobState : null} contact={detailContextReady ? profileData.contact : null} />
            : <Loading />}
      </div>
      {profileData && <div className="talent-drawer-footer">
        {!profileData.job && <small>Chọn tin tuyển dụng để mời.</small>}
        {detailContextReady && profileData.application && <Link className="ui-button ui-button-outline" to={'/recruiter?section=applications&applicationId=' + profileData.application.id}>
          {profileData.application.hasAttachedCv ? 'Xem CV qua hồ sơ ứng tuyển' : 'Mở hồ sơ ứng tuyển'}</Link>}
        <InviteControl job={detailContextReady ? profileData.job : null} state={detailContextReady ? profileData.jobState : null}
          onInvite={(trigger) => startInvite(profileData.profile, profileData.job, profileData.jobState, 'drawer', trigger)} />
      </div>}
    </Modal>
    <Modal open={Boolean(activeDialog)} className="talent-modal" title={dialogTitles[activeDialog?.kind] || 'Bộ lọc'}
      onClose={() => !busy && setDialog(null)} returnFocusTo={activeDialog?.trigger} closeLabel="Đóng hộp thoại">
      {activeDialog?.kind === 'saved' ? <SavedList saved={saved} skills={skills} jobs={jobs.data || []} onUse={usePreset}
        onDelete={(preset, trigger) => openDialog('delete', trigger, { preset, parentTrigger: activeDialog.trigger })} />
        : activeDialog && <form className="talent-modal-form" onSubmit={submitDialog}>
          {activeDialog.kind === 'invite' && <>
            <dl className="talent-modal-summary"><div><dt>Người tìm việc</dt><dd>{activeDialog.candidateName}</dd></div><div><dt>Tin tuyển dụng</dt><dd>{activeDialog.jobTitle}</dd></div></dl>
            <label>Lời nhắn <small>(không bắt buộc)</small><textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={5} maxLength={2000} /></label>
            <p className="talent-modal-note"><span>Người được mời tự quyết định có ứng tuyển hay không.</span><span>{message.length}/2000</span></p>
          </>}
          {activeDialog.kind === 'save' && <>
            <label>Tên bộ lọc<input required maxLength={150} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" /></label>
            <div className="talent-modal-summary"><strong>Tiêu chí sẽ lưu</strong><FilterSummary filters={activeDialog.filters} skills={skills} jobs={jobs.data || []} emptyLabel="Tất cả hồ sơ" /></div>
          </>}
          {activeDialog.kind === 'delete' && <p>Xóa bộ lọc <strong>{activeDialog.preset.name}</strong>?</p>}
          {dialogError && <p className="talent-inline-error" role="alert">{dialogError}</p>}
          <div className="talent-dialog-actions"><Button variant="outline" disabled={busy} onClick={() => setDialog(null)}>Hủy</Button>
            <Button type="submit" variant={activeDialog.kind === 'delete' ? 'danger' : 'primary'} disabled={busy || (activeDialog.kind === 'invite' && !inviteReady)}>
              {busy ? 'Đang xử lý…' : dialogActions[activeDialog.kind]}</Button></div>
        </form>}
    </Modal>
    <Toast type={notice?.type} message={notice?.message} onClose={() => setNotice(null)} />
  </>
}

const dialogTitles = { saved: 'Bộ lọc đã lưu', invite: 'Mời ứng tuyển', save: 'Lưu bộ lọc', delete: 'Xóa bộ lọc' }
const dialogActions = { invite: 'Gửi lời mời', save: 'Lưu bộ lọc', delete: 'Xóa bộ lọc' }

function fieldMessages(fields = {}) {
  return Object.entries(fields).flatMap(([key, value]) => value ? [(fieldLabels[key] || 'Bộ lọc') + ' · ' + value] : [])
}

function JobSelect({ label, value, jobs, onChange }) {
  const id = useId()
  return <div className="talent-job-picker"><label htmlFor={id}>{label}</label><select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">Chưa chọn tin tuyển dụng</option>
    {value && !jobs.some((job) => String(job.id) === String(value)) && <option value={value} disabled>Tin đã chọn không khả dụng</option>}
    {jobs.map((job) => <option key={job.id} value={job.id}>{job.title}</option>)}
  </select></div>
}

function FiltersPanel({ draft, update, skills, skillTerm, setSkillTerm, skillError, retrySkills, onApply, onReset, reviewing, jobs, mobileOpen }) {
  const selected = draft.skillIds.split(',').filter(validId)
  const filtered = skills.filter((skill) => skill.name.toLocaleLowerCase('vi').includes(skillTerm.trim().toLocaleLowerCase('vi')))
  const changeSkill = (id, checked) => update('skillIds', (checked ? [...selected, id] : selected.filter((current) => current !== id)).join(','))
  const text = (name, placeholder = '') => <label>{fieldLabels[name]}<input name={name} value={draft[name]} placeholder={placeholder}
    onChange={(event) => update(name, event.target.value)} /></label>
  const range = (min, max, title) => <fieldset className="talent-range"><legend>{title}</legend>
    <input aria-label={fieldLabels[min]} inputMode="decimal" placeholder="Từ" value={draft[min]} onChange={(event) => update(min, event.target.value)} />
    <span aria-hidden="true">–</span><input aria-label={fieldLabels[max]} inputMode="decimal" placeholder="Đến" value={draft[max]} onChange={(event) => update(max, event.target.value)} />
  </fieldset>
  return <form id="talent-filter-panel" className={'talent-panel talent-filters-panel' + (mobileOpen ? ' talent-filters-open' : '')}
    onSubmit={(event) => { event.preventDefault(); onApply() }}>
    <div className="talent-filter-heading"><h2><Icon name="filter" /> Bộ lọc</h2><button type="button" className="talent-link" onClick={onReset}>Đặt lại</button></div>
    <div className="talent-filter-body">
      {reviewing && <div className="talent-review" role="status"><strong>Cần điều chỉnh · {reviewing.name}</strong>
        <IssueList issues={reviewing.validation.issues} />
        <JobSelect label="Tin tuyển dụng trong bộ lọc" value={draft.jobId} jobs={jobs} onChange={(id) => update('jobId', id)} /></div>}
      {text('desiredPosition', 'Ví dụ Kỹ sư Backend')}
      <div>{text('location', 'Nhập tỉnh, thành phố')}<small>Hiện tại hoặc mong muốn</small></div>
      <fieldset className="talent-skill-picker"><legend>Kỹ năng</legend>
        <label className="talent-search-input"><Icon name="search" /><input aria-label="Tìm kỹ năng" placeholder="Tìm kỹ năng" value={skillTerm} onChange={(event) => setSkillTerm(event.target.value)} /></label>
        <div className="talent-skill-options">{filtered.map((skill) => <label key={skill.id}><input type="checkbox" checked={selected.includes(String(skill.id))}
          disabled={selected.length >= 50 && !selected.includes(String(skill.id))}
          onChange={(event) => changeSkill(String(skill.id), event.target.checked)} /> {skill.name}</label>)}
          {!filtered.length && !skillError && <small>{skillTerm ? 'Không tìm thấy kỹ năng.' : 'Chưa có kỹ năng để chọn.'}</small>}
        </div>
        {skillError && <p role="alert">{skillError.message} <button type="button" className="talent-link" onClick={retrySkills}>Thử lại</button></p>}
        {selected.length > 0 && <div className="talent-chips">{selected.map((id) => <button key={id} type="button" aria-label={'Bỏ kỹ năng ' + (skills.find((skill) => String(skill.id) === id)?.name || id)}
          onClick={() => changeSkill(id, false)}>{skills.find((skill) => String(skill.id) === id)?.name || 'Kỹ năng #' + id} ×</button>)}</div>}
        <small>Hồ sơ có đủ kỹ năng đã chọn.</small>
      </fieldset>
      {range('minExperience', 'maxExperience', 'Kinh nghiệm (năm)')}
      <label>Hình thức làm việc<select value={draft.employmentType} onChange={(event) => update('employmentType', event.target.value)}>
        <option value="">Tất cả hình thức</option>{Object.entries(employment).map(([key, caption]) => <option key={key} value={key}>{caption}</option>)}
      </select></label>
      <details open={draft.minSalary || draft.maxSalary ? true : undefined}><summary>Mức lương (đồng/tháng)</summary>{range('minSalary', 'maxSalary', 'Khoảng lương')}</details>
      <Button type="submit" variant="outline">Áp dụng bộ lọc</Button>
    </div>
  </form>
}

function FilterSummary({ filters, skills, jobs, emptyLabel }) {
  const entries = Object.entries(filters || {}).filter(([key, value]) => fieldLabels[key] && value !== '' && value != null)
  if (!entries.length) return emptyLabel ? <p>{emptyLabel}</p> : null
  return <div className="talent-chips talent-filter-summary">{entries.map(([key, value]) => {
    const caption = key === 'jobId' ? jobs.find((job) => String(job.id) === String(value))?.title || 'Tin đã lưu'
      : key === 'skillIds' ? String(value).split(',').filter(validId).map((id) => skills.find((skill) => String(skill.id) === id)?.name || '#' + id).join(', ')
        : key === 'employmentType' ? employment[value] : value
    return <span key={key}><strong>{fieldLabels[key]}</strong> · {caption}</span>
  })}</div>
}

function IssueList({ issues = [] }) {
  return <ul>{issues.map(({ field, code, message }, index) => <li key={[field, code, index].join('-')}>{fieldLabels[field] || 'Bộ lọc'} · {message}</li>)}</ul>
}

function SavedList({ saved, skills, jobs, onUse, onDelete }) {
  if (saved.loading) return <Loading />
  if (saved.error) return <Feedback error={saved.error} retry={saved.reload} />
  if (!saved.data?.length) return <p>Chưa có bộ lọc đã lưu.</p>
  return <div className="talent-saved-list">{saved.data.map((preset) => {
    const needsReview = preset.validation?.status === 'NEEDS_REVIEW'
    return <section key={preset.id} className="talent-saved-row">
      <div><h3>{preset.name}</h3>
        {preset.updatedAt && <small>Cập nhật {new Date(preset.updatedAt).toLocaleDateString('vi-VN')}</small>}
        {needsReview && <div className="talent-review"><strong>Cần điều chỉnh</strong><IssueList issues={preset.validation.issues} /></div>}
        <FilterSummary filters={needsReview ? preset.validation.draftFilters : preset.filters} jobs={jobs} skills={skills} emptyLabel="Tất cả hồ sơ" /></div>
      <div className="talent-saved-row-actions"><Button variant="outline" disabled={!['VALID', 'NEEDS_REVIEW'].includes(preset.validation?.status)}
        onClick={() => onUse(preset)}>{needsReview ? 'Điều chỉnh' : 'Áp dụng'}</Button>
        <Button variant="danger-soft" onClick={(event) => onDelete(preset, event.currentTarget)} aria-label={'Xóa ' + preset.name}>Xóa</Button></div>
    </section>
  })}</div>
}

function PersonAvatar({ name }) {
  const initials = String(name ?? '').trim().split(/\s+/).slice(-2).map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('vi')
  return <span className="talent-person-avatar" aria-hidden="true">{initials || 'ƯV'}</span>
}

function Locations({ current, desired, query }) {
  const fold = (text = '') => text.trim().toLocaleLowerCase('vi')
  if (current && desired && fold(current) !== fold(desired)) {
    const desiredOnly = query && fold(desired).includes(fold(query)) && !fold(current).includes(fold(query))
    return <><span>Hiện tại · {current}</span><span className={desiredOnly ? 'talent-location-match' : undefined}>Mong muốn · {desired}</span></>
  }
  return (current || desired) && <span>{!current && 'Mong muốn · '}{current || desired}</span>
}

function CandidateCard({ person, location, job, onView, onInvite }) {
  const state = job ? person.jobState : null
  return <article className="talent-panel talent-candidate">
    <div className="talent-person"><PersonAvatar name={person.fullName} /><div>
      <h3>{person.fullName}</h3>{person.headline && <p>{person.headline}</p>}
      {person.desiredPosition && person.desiredPosition !== person.headline && <small>Mong muốn · {person.desiredPosition}</small>}
      <div className="talent-person-meta">{(person.location || person.desiredLocation) && <Icon name="pin" />}
        <Locations current={person.location} desired={person.desiredLocation} query={location} />
        {person.yearsExperience != null && <span>{person.yearsExperience} năm kinh nghiệm</span>}</div>
      <Skills skills={person.skills} /><Score state={state} />
    </div></div>
    <div className="talent-card-actions"><Button variant="outline" onClick={(event) => onView(event.currentTarget)}>Xem hồ sơ <span aria-hidden="true">→</span></Button>
      <InviteControl job={job} state={state} onInvite={onInvite} /></div>
  </article>
}

function InviteControl({ job, state, onInvite }) {
  if (state?.appliedToJob) return <span className="talent-status">Đã ứng tuyển tin này</span>
  if (invitationLabels[state?.invitationStatus]) return <span className="talent-status">{invitationLabels[state.invitationStatus]}</span>
  const disabled = !job || state?.canInvite !== true
  return <Button disabled={disabled} title={disabled ? (!job ? 'Chọn tin tuyển dụng để mời' : 'Chưa đủ điều kiện gửi lời mời') : undefined}
    onClick={(event) => onInvite(event.currentTarget)}>Mời ứng tuyển</Button>
}

function Skills({ skills }) {
  return skills?.length ? <div className="talent-chips talent-skill-chips">{skills.map(({ id, name }) => <span key={id}>{name}</span>)}</div> : null
}

function Score({ state }) {
  return Number.isFinite(state?.ruleScore) ? <p className="talent-score">Độ phù hợp theo tin tuyển dụng <strong>{state.ruleScore}/100</strong></p> : null
}

function ProfileContent({ profile, state, contact }) {
  const contactCaption = { APPLICATION: 'Đã chia sẻ qua hồ sơ ứng tuyển.', ACCEPTED_INVITATION: 'Đã chia sẻ qua lời mời được chấp nhận.' }[contact?.via]
  const data = [
    ['Vị trí mong muốn', profile.desiredPosition], ['Kinh nghiệm', profile.yearsExperience != null ? profile.yearsExperience + ' năm' : null],
    ['Địa điểm hiện tại', profile.location], ['Địa điểm mong muốn', profile.desiredLocation],
    ['Hình thức làm việc', employment[profile.desiredEmploymentType]], ['Lương mong muốn', profile.desiredSalary != null ? Number(profile.desiredSalary).toLocaleString('vi-VN') + ' đ/tháng' : null]
  ]
  return <>
    <div className="talent-person talent-drawer-person"><PersonAvatar name={profile.fullName} /><div><h3>{profile.fullName}</h3>{profile.headline && <p>{profile.headline}</p>}<Score state={state} /></div></div>
    <dl className="talent-profile-summary">{data.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ?? 'Chưa cập nhật'}</dd></div>)}</dl>
    <section className={'talent-contact ' + (contactCaption ? 'talent-contact-shared' : '')}>
      <h4><Icon name={contactCaption ? 'mail' : 'lock'} /> Thông tin liên hệ</h4>
      {contactCaption ? <><strong>{contactCaption}</strong><dl><dt>Email</dt><dd>{contact.email ?? 'Chưa cập nhật'}</dd><dt>Điện thoại</dt><dd>{contact.phone ?? 'Chưa cập nhật'}</dd></dl></>
        : <><strong>Chưa chia sẻ</strong><p>Thông tin liên hệ chỉ hiện khi đủ điều kiện chia sẻ theo tin tuyển dụng.</p></>}
    </section>
    <ProfileSection title="Giới thiệu">{profile.bio && <p>{profile.bio}</p>}</ProfileSection>
    <ProfileSection title="Kỹ năng">{profile.skills?.length ? <Skills skills={profile.skills} /> : null}</ProfileSection>
    <ProfileSection title="Kinh nghiệm làm việc" items={profile.experiences} primary={(item) => item.title} secondary={(item) => item.company} />
    <ProfileSection title="Học vấn" items={profile.educations} primary={(item) => item.degree || item.major} secondary={(item) => item.school} />
    <ProfileSection title="Dự án" items={profile.projects} primary={(item) => item.name} secondary={(item) => item.technologies?.join(', ')} />
  </>
}

function ProfileSection({ title, children, items, primary, secondary }) {
  return <section className="talent-profile-section"><h4>{title}</h4>{children ||
    (items?.length ? <ul>{items.map((item, index) => <li key={index}>
      {primary(item) && <strong>{primary(item)}</strong>}{secondary(item) && <p>{secondary(item)}</p>}
      {item.fromDate && <p>{item.fromDate}{item.toDate ? ' – ' + item.toDate : item.isCurrent ? ' – Hiện tại' : ''}</p>}
      {item.description && <p>{item.description}</p>}
    </li>)}</ul> : <p>Chưa cập nhật</p>)}</section>
}

function Pagination({ pagination, onPage }) {
  const { page, limit, total, totalPages } = pagination
  return <nav className="talent-pagination" aria-label="Phân trang kết quả tìm hồ sơ">
    <span>Hiển thị {(page - 1) * limit + 1}–{Math.min(page * limit, total)} trên {total}</span>
    <div><Button variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>Trang trước</Button>
      <span aria-current="page">Trang {page} / {totalPages}</span>
      <Button variant="outline" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Trang sau</Button></div>
  </nav>
}

function Loading() {
  return <div className="talent-loading" role="status" aria-label="Đang tải">{[1, 2, 3].map((id) => <div key={id} aria-hidden="true"><span /><span /><span /></div>)}</div>
}

function Feedback({ error, retry, clear, detail }) {
  const unavailable = detail && error?.status === 404 && !['JOB_NOT_FOUND', 'JOB_INELIGIBLE'].includes(error.code)
  const title = unavailable ? 'Hồ sơ không còn khả dụng' : error ? 'Không thể tải dữ liệu' : 'Không tìm thấy hồ sơ phù hợp'
  const fields = fieldMessages(error?.details?.fields)
  return <div className={'talent-panel talent-feedback ' + (error ? 'talent-feedback-error' : '')} role={error ? 'alert' : 'status'}>
    <span className="talent-feedback-icon"><Icon name={error ? 'error' : 'search'} /></span><h3>{title}</h3>
    <p>{unavailable ? 'Người tìm việc có thể đã thay đổi quyền tìm kiếm.' : error ? error.message : 'Thử đổi từ khóa hoặc giảm bớt điều kiện lọc.'}</p>
    {fields.length > 0 && <ul>{fields.map((line) => <li key={line}>{line}</li>)}</ul>}
    {error && !unavailable && retry ? <Button variant="outline" onClick={retry}>Thử lại</Button>
      : !error && clear ? <Button variant="outline" onClick={clear}>Xóa bộ lọc</Button> : null}
  </div>
}

const iconPaths = {
  search: 'M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm6-2 4 4',
  error: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-14v5m0 3h.01',
  briefcase: 'M3 7h18v13H3zM8 7V4h8v3M3 12l9 3 9-3m-9 1v3',
  chart: 'M3 3v18h18M8 16v-4m5 4V7m5 9v-7',
  filter: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h6m4 0h8M7 4v4m6 2v4m-4 2v4',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  pin: 'M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0zm-8 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  lock: 'M6 10h12v10H6zm2 0V7a4 4 0 1 1 8 0v3m-4 4v2',
  mail: 'M3 5h18v14H3zm0 1 9 7 9-7'
}

function Icon({ name }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={iconPaths[name]} /></svg>
}
