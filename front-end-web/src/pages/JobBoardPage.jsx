import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { applicationsApi, candidateApi, captureSessionContext, isCurrentSession, jobsApi } from '../services/api'
import { useAuth } from '../context/auth'
import { useRouteIndexing } from '../hooks/useDocumentMeta'
import AppShell from '../components/AppShell'
import { AlertCreation, AlertCreationFeedback } from '../components/AlertCreation'
import CompanyLogo from '../components/CompanyLogo'
import SaveHeart from '../components/SaveHeart'
import ReportModal from '../components/ReportModal'
import ReapplyDialog, { ReapplyBlockedReason } from '../components/ReapplyDialog'
import { Badge, Button, EmptyState, ErrorState, Input, Modal, Skeleton } from '../components/ui'
import formatSalary from '../utils/formatJobSalary'
import { canReapply } from '../utils/applicationStatus'
import { formatMatchNumber, getMatchPresentation, matchCriteria, matchProfileBasis } from '../utils/matchPresentation'
import { formatJobExperience, jobExperienceLabels, jobExperienceOptions } from '../utils/jobExperience'
import { formatJobCategory, unclassifiedCategory, unclassifiedCategoryLabel, useJobCategories } from '../hooks/useJobCategories'
import '../board.css'
import '../public.css'
import './alerts.css'
const employmentTypes = [['', 'Tất cả hình thức'], ['FULL_TIME', 'Toàn thời gian'], ['PART_TIME', 'Bán thời gian'], ['INTERNSHIP', 'Thực tập'], ['CONTRACT', 'Hợp đồng'], ['REMOTE', 'Từ xa'], ['HYBRID', 'Kết hợp']]
const postedOptions = [['', 'Mọi thời điểm'], ['1', '24 giờ qua'], ['7', '7 ngày qua'], ['30', '30 ngày qua']]
const initialFilters = { search: '', location: '', minSalary: '', maxSalary: '', skill: '', employmentType: '', postedWithin: '', experience: '', category: '', sort: 'newest', page: '1' }
const filterLabels = { search: 'Từ khóa', location: 'Địa điểm', skill: 'Kỹ năng', employmentType: 'Hình thức', postedWithin: 'Đăng trong', minSalary: 'Lương từ', maxSalary: 'Lương đến', requiresCv: 'Yêu cầu CV', experience: 'Kinh nghiệm', category: 'Ngành nghề' }
const filterKeys = new Set([...Object.keys(filterLabels), 'company', 'maxApplicants'])
const jobQueryKeys = new Set([...filterKeys, 'sort', 'page', 'limit'])
const employmentLabels = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }
const emptyJobDetail = { loading: false, error: '', status: 0, job: null }
const loadingJobDetail = { ...emptyJobDetail, loading: true }

function canonicalJobQuery(query) {
  const params = new URLSearchParams(query)
  params.delete('includeDemo')
  const keys = [...params.keys()]
  const validators = {
    experience: value => Object.hasOwn(jobExperienceLabels, value),
    category: value => value.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/.test(value),
  }
  let invalidFilter = false
  for (const [field, valid] of Object.entries(validators)) {
    const values = params.getAll(field)
    if (values.length > 1 || (values.length === 1 && !valid(values[0])) ||
      keys.some(key => key.startsWith(`${field}[`) || key.startsWith(`${field}.`))) {
      params.delete(field)
      params.delete('page')
      invalidFilter = true
    }
  }
  for (const key of keys) if (!jobQueryKeys.has(key)) params.delete(key)
  if (params.get('page') === '1') params.delete('page')
  if (params.get('sort') === 'newest') params.delete('sort')
  return { query: params.toString(), invalidFilter }
}

function relativeDate(value) {
  const posted = value ? new Date(value).getTime() : NaN
  if (!Number.isFinite(posted)) return 'Chưa cập nhật ngày đăng'
  const days = Math.max(0, Math.floor((Date.now() - posted) / 86400000))
  return days === 0 ? 'Hôm nay' : `Đăng ${days} ngày trước`
}

function LoginAction({ returnTo, children }) {
  return <Link className="primary-button" to={`/login?returnTo=${encodeURIComponent(returnTo)}`}>{children}</Link>
}

function SearchAlertModal({ filters, context, entry, ownerId, onClose, onCreated }) {
  const [name, setName] = useState(filters.search || filters.location ? `Việc làm ${filters.search || filters.location}` : 'Tìm kiếm việc làm')
  const [frequency, setFrequency] = useState('DAILY')
  const formRef = useRef(null)
  function close(complete = onClose) {
    formRef.current?.closest('dialog')?.close()
    complete()
  }
  function submit(event, creation) {
    event.preventDefault()
    const selectedNames = (filters.skill || '').split(',').map(item => item.trim().toLocaleLowerCase()).filter(Boolean)
    void creation.submit({
      name,
      keyword: filters.search || null,
      location: filters.location || null,
      employmentType: filters.employmentType || null,
      minSalary: filters.minSalary,
      frequency,
      isActive: true
    }, selectedNames.length ? async () => {
      const availableSkills = await candidateApi.skills()
      const skillIds = availableSkills.filter(skill => selectedNames.includes(skill.name.toLocaleLowerCase())).map(skill => skill.id)
      return { skillIds: Object.freeze(skillIds) }
    } : undefined)
  }
  return <Modal open title="Tạo thông báo cho tìm kiếm này" onClose={() => close()}>
    <AlertCreation context={context} entry={entry} ownerId={ownerId} onCreated={() => close(onCreated)}>
      {creation => <form ref={formRef} className="alert-form" onSubmit={event => submit(event, creation)}><label>Tên thông báo<input required value={name} onChange={(event) => setName(event.target.value)} maxLength="150" /></label><label>Tần suất<select value={frequency} onChange={(event) => setFrequency(event.target.value)}><option value="INSTANT">Ngay lập tức</option><option value="DAILY">Hàng ngày</option><option value="WEEKLY">Hàng tuần</option></select></label><p className="alert-filter-summary">Bộ lọc: {filters.search || 'mọi từ khóa'} · {filters.location || 'mọi địa điểm'} · {employmentLabels[filters.employmentType] || 'mọi hình thức'}{filters.minSalary != null && filters.minSalary !== '' ? ` · từ ${filters.minSalary}` : ''}{filters.skill ? ` · kỹ năng ${filters.skill}` : ''}</p>
    {(filters.experience || filters.category) && <p className="alert-filter-summary job-alert-experience-note">Thông báo việc làm hiện chưa lọc theo kinh nghiệm và ngành nghề.</p>}
    {['true', 'false'].includes(filters.requiresCv) && <p className="alert-filter-summary">Thông báo việc làm hiện chưa lọc theo yêu cầu CV.</p>}
    <AlertCreationFeedback creation={creation} showRecent />
    <div className="alert-form-actions"><button type="button" className="ghost-button" onClick={() => close()}>{creation.busy ? 'Đóng' : 'Hủy'}</button><Button type="submit" disabled={!creation.canSubmit}>
      {creation.phase === 'creating' ? 'Đang tạo...' : creation.phase === 'reviewed' ? 'Tạo lại thông báo' : 'Tạo thông báo'}
    </Button></div></form>}
    </AlertCreation>
  </Modal>
}

function MatchPanel({ job, session, returnTo }) {
  const [match, setMatch] = useState(undefined)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(null)
  const [added, setAdded] = useState(new Set())
  const requestScope = useRef(null)
  const context = session?.context

  useEffect(() => {
    if (session?.user?.role !== 'CANDIDATE' || !isCurrentSession(context)) return
    const scope = new AbortController()
    requestScope.current = scope
    const isCurrent = () => !scope.signal.aborted && isCurrentSession(context)
    jobsApi.match(job.id).then((result) => {
      if (isCurrent()) setMatch(result ?? null)
    }).catch((requestError) => {
      if (isCurrent()) setError(requestError.message)
    })
    return () => scope.abort()
  }, [job.id, context, session?.user?.role])

  async function addSkill(skill) {
    const signal = requestScope.current?.signal
    const isCurrent = () => signal && !signal.aborted && isCurrentSession(context)
    if (!skill.id || adding || !isCurrent()) return
    setAdding(skill.id)
    try {
      const profile = await candidateApi.profile()
      if (!isCurrent()) return
      const skillIds = (profile.skills || []).map((item) => item.skillId)
      await candidateApi.updateSkills([...new Set([...skillIds, skill.id])])
      if (!isCurrent()) return
      const updatedMatch = await jobsApi.match(job.id, { signal })
      if (isCurrent()) {
        setMatch(updatedMatch ?? null)
        setAdded((current) => new Set([...current, skill.id]))
      }
    } catch (requestError) {
      if (isCurrent()) setError(requestError.message)
    } finally {
      if (isCurrent()) setAdding(null)
    }
  }

  if (!session) return <section className="match-panel match-panel-login"><h2>Bạn phù hợp thế nào?</h2><p>Đăng nhập để xem mức độ phù hợp của hồ sơ với công việc này.</p><LoginAction returnTo={returnTo}>Đăng nhập để xem</LoginAction></section>
  if (session.user.role !== 'CANDIDATE') return null
  if (error) return <section className="match-panel"><h2>Bạn phù hợp thế nào?</h2><p className="board-message error" role="alert">{error}</p></section>
  if (match === undefined) return <section className="match-panel" aria-busy="true"><h2>Bạn phù hợp thế nào?</h2><Skeleton height={24} /><Skeleton height={16} /></section>
  if (!Number.isFinite(match?.score)) return <section className="match-panel"><h2>Bạn phù hợp thế nào?</h2><p role="status">Chưa có điểm phù hợp cho việc làm này.</p></section>

  const presentation = getMatchPresentation(match)
  const matchedSkills = match.matchedSkills ?? []
  const missingSkills = match.missingSkills ?? []
  return <section className="match-panel">
    <h2>Bạn phù hợp thế nào?</h2>
    <div className="match-summary">
      <strong>{presentation.title}</strong>
      {presentation.coverage && <p>{presentation.coverage}</p>}
      {presentation.note && <p>{presentation.note}</p>}
    </div>
    <p className="match-explanation">{matchProfileBasis}</p>
    <div className="match-components">{Object.entries(matchCriteria).map(([key, label]) => {
      const criterion = presentation.criteria?.[key]
      const value = match[`${key}Score`]
      const hasScore = Number.isFinite(value)
      const showScore = hasScore && criterion?.state !== 'UNKNOWN' && criterion?.state !== 'NOT_APPLICABLE' && criterion?.reasonCode !== 'SALARY_ABOVE_MAX'
      return <div className="match-component" key={key}>
        <div><span>{label}</span><strong>{criterion?.label || (hasScore ? `${formatMatchNumber(value)}/100` : 'Chưa có điểm')}</strong></div>
        {criterion && <p>{criterion.reason}</p>}
        {showScore && <>
          {criterion && <small>Điểm V1 · {formatMatchNumber(value)}/100</small>}
          <progress aria-label={`Điểm V1 · ${label}`} value={value} max={100} />
        </>}
      </div>
    })}</div>
    <div className="match-skills">
      {!presentation.skillNotice && <div><h3>Kỹ năng khớp</h3><div className="skill-chips match-skill-chips">
        {matchedSkills.length ? matchedSkills.map((skill) => <span className="match-skill matched" key={skill.id || skill.name}>{skill.name}</span>) : <small>Chưa có kỹ năng khớp trong kết quả V1.</small>}
      </div></div>}
      {(!presentation.skillNotice || missingSkills.length > 0) && <div><h3>Kỹ năng bắt buộc chưa thấy trong hồ sơ</h3><div className="skill-chips match-skill-chips">
        {missingSkills.length ? missingSkills.map((skill) => <span className="match-skill missing" key={skill.id || skill.name}>{skill.name}<button type="button" onClick={() => addSkill(skill)} disabled={adding !== null || added.has(skill.id)}>{added.has(skill.id) ? 'Đã thêm' : adding === skill.id ? 'Đang thêm...' : 'Thêm vào hồ sơ'}</button></span>) : <small>Kết quả V1 không liệt kê kỹ năng bắt buộc còn thiếu.</small>}
      </div></div>}
    </div>
  </section>
}

function FilterDrawerHeader({ closeRef, onClose }) {
  return <div className="public-filter-drawer-heading">
    <h2>Bộ lọc việc làm</h2>
    <button ref={closeRef} type="button" aria-label="Đóng bộ lọc việc làm" onClick={onClose}>×</button>
  </div>
}

function JobSelectionPrompt({ job, searchParams }) {
  return <div className="public-selection-prompt">
    <p className="eyebrow">CHI TIẾT VIỆC LÀM</p>
    <h2>Chọn vị trí bạn quan tâm</h2>
    <p>Nhấn vào tên việc làm ở danh sách để xem mô tả, yêu cầu và cách ứng tuyển.</p>
    <Link className="primary-button" to={`/jobs/${job.id}${searchParams.toString() ? `?${searchParams}` : ''}`}>Xem {job.title} <span aria-hidden="true">→</span></Link>
  </div>
}

function JobCard({ job, active, saved, application, saving, jobHref, onSave }) {
  return <article className={`public-job-card ${active ? 'active' : ''}`}>
    <CompanyLogo company={job.company} className="public-company-logo" decorative fallbackAs="div" />
    <div className="public-job-card-body">
      <h2><Link className="public-job-card-open" to={jobHref}>{job.title}</Link></h2>
      {(saved || application) && <div className="public-job-card-badges">
        {saved && <Badge tone="primary">Đã lưu</Badge>}
        {application && (application.status === 'WITHDRAWN' ? <Badge>Đã rút</Badge> : <Badge tone="success">Đã ứng tuyển</Badge>)}
      </div>}
      <Link className="public-company-link" to={`/companies/${job.company?.id}`}>{job.company?.name || 'Nhà tuyển dụng'}</Link>
      <p>{job.location?.trim() || 'Chưa cập nhật địa điểm'} · {employmentLabels[job.employmentType] || 'Linh hoạt'}</p>
      <p>Kinh nghiệm: {formatJobExperience(job.requiredYearsExperience)}</p>
      <strong>{formatSalary(job)}</strong>{job.skills?.length > 0 && <div className="public-job-skills">{job.skills.slice(0, 3).map(({ skill }) => <span key={skill.id || skill.name}>{skill.name}</span>)}</div>}{job.applicantCount != null && <small>{job.applicantCount} người đã ứng tuyển</small>}
    </div>
    <button type="button" className={`public-save-button ${saved ? 'saved' : ''}`} aria-label={saved ? `Bỏ lưu ${job.title}` : `Lưu việc làm ${job.title}`} aria-pressed={saved} disabled={saving} onClick={() => onSave(job)}>{saving ? '…' : <SaveHeart saved={saved} />}</button>
  </article>
}

function JobCardSkeleton() {
  return <div className="public-job-card-skeleton" aria-hidden="true">
    <Skeleton className="public-job-skeleton-compact" height={130} />
    <div className="public-job-card-skeleton-shape">
      <Skeleton className="public-job-skeleton-logo" width={48} height={48} />
      <div className="public-job-card-body public-job-skeleton-lines">
        <Skeleton width="82%" height={22} />
        <Skeleton width="56%" height={23} />
        <Skeleton width="74%" height={20} />
        <Skeleton width="48%" height={20} />
        <div className="public-job-skeleton-row"><Skeleton width={52} height={22} /><Skeleton width={64} height={22} /></div>
        <Skeleton width="30%" height={18} />
      </div>
    </div>
  </div>
}

function JobDetailSkeleton({ expanded = false }) {
  return <div className={`public-detail-loading public-job-loading${expanded ? ' is-expanded' : ''}`} aria-hidden="true">
    <Skeleton className="public-job-skeleton-compact" width={expanded ? '100%' : '70%'} height={expanded ? 80 : 28} />
    <Skeleton className="public-job-skeleton-compact" height={expanded ? 28 : 18} />
    {expanded && <Skeleton className="public-job-skeleton-compact" height={180} />}
    <div className="public-job-detail-skeleton-shape">
      <div className="public-job-skeleton-row public-job-skeleton-header">
        <Skeleton className="public-job-skeleton-logo" width={64} height={64} />
        <div className="public-job-skeleton-lines">
          <Skeleton width="28%" height={14} />
          <Skeleton width="78%" height={28} />
          <Skeleton width="50%" height={18} />
        </div>
      </div>
      <div className="public-job-skeleton-row public-job-skeleton-facts">
        <Skeleton width="25%" height={28} /><Skeleton width="21%" height={28} /><Skeleton width="30%" height={28} />
      </div>
      {expanded && <div className="public-job-skeleton-lines">
        <Skeleton width="37%" height={20} /><Skeleton height={16} /><Skeleton width="88%" height={16} /><Skeleton width="72%" height={16} />
      </div>}
    </div>
  </div>
}

function ApplyWizard({ job, resumes: initialResumes, setResumes, onSubmit, onCheck, onClose }) {
  const wizardRef = useRef(null)
  const busy = useRef(false)
  const uploadBusy = useRef(false)
  const resumeSelect = useRef(null)
  const resumeRead = useRef(null)
  const mounted = useRef(false)
  const introductionId = useId()
  const [step, setStep] = useState(1)
  const [requiresCv, setRequiresCv] = useState(job.requiresCv !== false)
  const [resumeId, setResumeId] = useState(() => job.requiresCv !== false ? String(initialResumes.find(resume =>
    resume.isDefault && resume.availability !== 'UNAVAILABLE')?.id || '') : '')
  const [freshResumes, setFreshResumes] = useState(null)
  const [resumeReload, setResumeReload] = useState('')
  const [needsNewChoice, setNeedsNewChoice] = useState(false)
  const resumes = (freshResumes || initialResumes).filter(row => row.lifecycle !== 'ARCHIVED' && row.availability !== 'UNAVAILABLE')
  const [coverLetter, setCoverLetter] = useState('')
  const [questions, setQuestions] = useState([])
  const [answers, setAnswers] = useState({})
  const [loadingQuestions, setLoadingQuestions] = useState(true)
  const [questionError, setQuestionError] = useState('')
  const [questionRetryKey, setQuestionRetryKey] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [outcome, setOutcome] = useState('')
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; resumeRead.current?.abort() }
  }, [])

  useEffect(() => {
    if (needsNewChoice && step === 1 && resumeReload !== 'pending') resumeSelect.current?.focus()
  }, [needsNewChoice, resumeReload, step])

  async function reloadActiveResumes() {
    resumeRead.current?.abort()
    const controller = new AbortController()
    const context = captureSessionContext()
    resumeRead.current = controller
    const accepts = () => mounted.current && !controller.signal.aborted && isCurrentSession(context)
    setResumeReload('pending')
    try {
      const rows = await candidateApi.activeResumes(controller.signal)
      if (!Array.isArray(rows)) throw new Error('Danh sách CV không hợp lệ.')
      if (accepts()) {
        setFreshResumes(rows)
        setResumes(rows)
        setResumeReload('')
      }
    } catch {
      if (accepts()) setResumeReload('error')
    }
  }

  useEffect(() => {
    let active = true
    jobsApi.screeningQuestions(job.id, job.isDevDemo === true)
      .then((items) => {
        if (!active) return
        setQuestions(items)
        setQuestionError('')
      })
      .catch((requestError) => { if (active) { setQuestions([]); setQuestionError(requestError.message) } })
      .finally(() => { if (active) setLoadingQuestions(false) })
    return () => { active = false }
  }, [job.id, job.isDevDemo, questionRetryKey])

  function retryQuestions() {
    setLoadingQuestions(true)
    setQuestionError('')
    setQuestionRetryKey((current) => current + 1)
  }

  async function uploadResume(event) {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file || uploadBusy.current || resumeReload === 'pending') return
    const context = captureSessionContext()
    const accepts = () => mounted.current && isCurrentSession(context)
    uploadBusy.current = true
    setUploading(true)
    setError('')
    try {
      const uploaded = await candidateApi.uploadResume(file, false)
      if (!accepts()) return
      const rows = [uploaded, ...resumes.filter((resume) => resume.id !== uploaded.id)]
      setFreshResumes(rows)
      setResumes(rows)
      setResumeId(String(uploaded.id))
      setNeedsNewChoice(false)
      setResumeReload('')
    } catch (requestError) {
      if (accepts()) setError(requestError.message)
    } finally {
      uploadBusy.current = false
      if (accepts()) setUploading(false)
    }
  }

  function next() {
    if (step === 1 && (needsNewChoice || resumeReload === 'pending' || uploading)) {
      return setError('Vui lòng chọn lại CV hoặc xác nhận không đính kèm nếu việc làm cho phép.')
    }
    if (step === 1 && requiresCv && !resumeId) {
      resumeSelect.current?.focus()
      return setError('Vui lòng chọn CV để ứng tuyển.')
    }
    if (step === 2 && loadingQuestions) return setError('Đang tải câu hỏi sàng lọc. Vui lòng chờ trong giây lát.')
    if (step === 2 && questionError) return setError('Chưa tải được câu hỏi sàng lọc. Vui lòng thử tải lại trước khi tiếp tục.')
    if (step === 3 && questions.some((question) => question.isRequired && !String(answers[question.id] || '').trim())) return setError('Vui lòng trả lời đủ các câu hỏi bắt buộc.')
    setError('')
    setStep((current) => current + 1)
  }

  function answerControl(question) {
    const value = answers[question.id] || ''
    const onChange = (event) => { setAnswers((current) => ({ ...current, [question.id]: event.target.value })); setError('') }
    if (question.type === 'YES_NO') return <select value={value} onChange={onChange}><option value="">Chọn câu trả lời</option><option value="true">Có</option><option value="false">Không</option></select>
    if (question.type === 'SINGLE_CHOICE') return <select value={value} onChange={onChange}><option value="">Chọn câu trả lời</option>{(question.options || []).map((option) => <option value={option} key={option}>{option}</option>)}</select>
    return <input type={question.type === 'NUMBER' ? 'number' : 'text'} value={value} onChange={onChange} />
  }

  async function submitApplication() {
    if (busy.current || ['unknown', 'found'].includes(outcome)) return
    if (loadingQuestions || questionError) {
      setError('Chưa thể gửi hồ sơ khi câu hỏi sàng lọc chưa tải thành công.')
      return
    }
    busy.current = true
    setSubmitting(true)
    setOutcome('')
    setError('')
    try {
      await onSubmit({ ...(resumeId ? { resumeId: Number(resumeId) } : {}), coverLetter, answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId: Number(questionId), answer })) })
    } catch (requestError) {
      if (requestError.code === 'STALE_SESSION') return
      if (requestError.code === 'APPLICATION_OUTCOME_UNCONFIRMED') setOutcome('unknown')
      if (['CV_NOT_ACTIVE', 'CV_FILE_UNAVAILABLE'].includes(requestError.code)) {
        setResumeId('')
        setFreshResumes(resumes.filter(row => String(row.id) !== resumeId))
        setNeedsNewChoice(true)
        setStep(1)
        setError(requestError.code === 'CV_FILE_UNAVAILABLE'
          ? 'CV không còn khả dụng. Vui lòng chọn lại CV để tiếp tục.'
          : 'CV đã được lưu trữ. Vui lòng chọn lại CV để tiếp tục.')
        void reloadActiveResumes()
        return
      }
      if (requestError.code === 'RESUME_REQUIRED') {
        setRequiresCv(true)
        setStep(1)
        setError('Tin tuyển dụng hiện yêu cầu CV. Vui lòng chọn một CV để tiếp tục.')
        return
      }
      setError(requestError.message || 'Không thể gửi hồ sơ. Vui lòng thử lại.')
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  async function checkApplication() {
    if (busy.current) return
    busy.current = true
    setChecking(true)
    try {
      const exists = await onCheck()
      if (typeof exists !== 'boolean') return
      setError('')
      setOutcome(exists ? 'found' : 'absent')
    } catch (requestError) {
      if (requestError.code !== 'STALE_SESSION') setError('Chưa kiểm tra được đơn của bạn. Vui lòng thử lại.')
    } finally {
      busy.current = false
      setChecking(false)
    }
  }

  const hasQuestions = questions.length > 0
  const stepLabels = ['CV', 'Giới thiệu bản thân', ...(hasQuestions ? ['Câu hỏi'] : []), 'Xem lại']
  const reviewStep = stepLabels.length
  const waitingForQuestions = step === 2 && loadingQuestions

  function closeWizard() {
    if (busy.current) return
    // Close before unmounting so the browser can restore focus to the trigger.
    wizardRef.current?.closest('dialog')?.close()
    onClose()
  }

  return <Modal open title="Ứng tuyển nhanh" onClose={closeWizard}>
    <div className="apply-wizard" ref={wizardRef}>
      <ol className="apply-steps" role="list" aria-label="Tiến trình ứng tuyển">
        {stepLabels.map((label, index) => {
          const number = index + 1
          const completed = number < step
          return <li key={label} aria-current={number === step ? 'step' : undefined} className={completed ? 'apply-step-completed' : undefined}>
            <span>{number}. {label}</span>
            {completed && <><span className="apply-step-check" aria-hidden="true">✓</span><span className="apply-step-state">Đã hoàn thành</span></>}
          </li>
        })}
      </ol>
      {questionError && <p className="board-message error" role="alert">Không tải được câu hỏi sàng lọc: {questionError} <button type="button" className="ghost-button" onClick={retryQuestions}>Thử tải lại</button></p>}
      {error && <p className="board-message error" role="alert">{error}</p>}
      {step === 1 && <div className="apply-step">
        <h3>Chọn CV {!requiresCv && <small>(không bắt buộc)</small>}</h3>
        {!requiresCv && <p>Bạn có thể tiếp tục mà không đính kèm CV cho việc làm này.</p>}
        {resumeReload === 'pending' && <p role="status">Đang tải lại danh sách CV…</p>}
        {resumeReload === 'error' && <p role="alert">Không tải được danh sách CV. <Button variant="secondary" onClick={reloadActiveResumes}>Tải lại danh sách CV</Button></p>}
        <label>CV ứng tuyển<select ref={resumeSelect} value={needsNewChoice ? 'reselect' : resumeId}
          disabled={resumeReload === 'pending' || Boolean(resumeReload && requiresCv)}
          onChange={event => { setResumeId(event.target.value); setNeedsNewChoice(false); setError('') }}>
          {needsNewChoice && <option value="reselect" disabled>Chọn lại CV ứng tuyển</option>}
          <option value="" disabled={requiresCv && needsNewChoice}>{requiresCv ? 'Chọn CV' : 'Không đính kèm CV'}</option>
          {!resumeReload && resumes.map(resume => <option value={resume.id} key={resume.id}>{resume.fileName}{resume.isDefault ? ' (mặc định)' : ''}</option>)}
        </select></label>
        {!resumes.length && !resumeReload && <p>Chưa có CV đang dùng. <Link to="/profile?tab=resumes">Mở kho CV</Link></p>}
        <label className="upload-box"><span>Tải CV mới</span><span className="upload-action">Chọn tệp CV</span>
          <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={uploadResume} disabled={uploading || resumeReload === 'pending'} />
        </label>
        {uploading && <small role="status">Đang tải CV...</small>}
      </div>}
      {step === 2 && <div className="apply-step">
        <h3 className="apply-introduction-heading"><label htmlFor={introductionId}>Giới thiệu bản thân</label> <small id={`${introductionId}-hint`}>(không bắt buộc)</small></h3>
        <textarea id={introductionId} aria-describedby={`${introductionId}-hint`} value={coverLetter} onChange={(event) => setCoverLetter(event.target.value)} maxLength="5000" placeholder="Giới thiệu ngắn gọn về bản thân và lý do bạn phù hợp với vị trí này..." />
      </div>}
      {hasQuestions && step === 3 && <div className="apply-step"><h3>Câu hỏi sàng lọc</h3>{questions.map((question) => <label key={question.id}>{question.question}{question.isRequired && ' *'}{answerControl(question)}</label>)}</div>}
      {step === reviewStep && <div className="apply-step apply-review">
        <h3>Xem lại hồ sơ</h3>
        {(job.title || job.company?.name) && <div className="apply-review-job">
          {job.title && <p><strong>{job.title}</strong></p>}
          {job.company?.name && <p>{job.company.name}</p>}
        </div>}
        <dl className="apply-review-details">
          <div>
            <dt>CV</dt>
            <dd>{resumes.find((resume) => String(resume.id) === resumeId)?.fileName || 'Không đính kèm CV'}</dd>
          </div>
          <div>
            <dt>Giới thiệu bản thân</dt>
            <dd className="apply-review-letter">{coverLetter || 'Chưa có nội dung giới thiệu'}</dd>
          </div>
          {hasQuestions && <div>
            <dt>Câu hỏi sàng lọc</dt>
            <dd>{Object.keys(answers).length}/{questions.length} câu đã trả lời</dd>
          </div>}
        </dl>
      </div>}
      {outcome === 'found' && <p role="status">Bạn có đơn cho việc làm này. <Link to="/my-jobs?tab=applied">Xem đơn đã ứng tuyển</Link></p>}
      {outcome === 'absent' && <p role="status">Chưa tìm thấy đơn cho việc làm này trong lần kiểm tra vừa rồi.</p>}
      <div className="apply-wizard-actions">
        {outcome === 'unknown' && <Button type="button" variant="secondary" onClick={checkApplication} disabled={checking}>{checking ? 'Đang kiểm tra...' : 'Kiểm tra đơn của tôi'}</Button>}
        {step > 1 && <Button type="button" variant="ghost" disabled={submitting || checking}
          onClick={() => { setError(''); setStep((current) => current - 1) }}>Quay lại</Button>}
        {step < reviewStep
          ? <Button type="button" onClick={next} disabled={waitingForQuestions || Boolean(questionError) ||
            step === 1 && (uploading || needsNewChoice || resumeReload === 'pending')}>{waitingForQuestions ? 'Đang tải câu hỏi...' : 'Tiếp tục'}</Button>
          : <Button type="button" onClick={submitApplication} disabled={submitting || checking || ['unknown', 'found'].includes(outcome)}>{submitting ? 'Đang gửi...' : 'Gửi hồ sơ'}</Button>}
      </div>
    </div>
  </Modal>
}

function JobDetail({ job, session, saved, application, saving, applicationLoading, applicationError, onRetryApplications, applyFeedback, continuation, onDismissContinuation, onSave, onApply, onCheckApplication, onReapplyConfirmed, onReapplyRefresh, returnTo, resumes, setResumes, onRetry, similarJobs = job?._similarJobs || [] }) {
  const [applyOpen, setApplyOpen] = useState(false)
  const applyButtonRef = useRef(null)
  const [reapplyTarget, setReapplyTarget] = useState(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportMessage, setReportMessage] = useState('')
  if (!job || job._loading) return <JobDetailSkeleton expanded />
  if (job._error) return <ErrorState title="Không tải được chi tiết việc làm" description="Vui lòng thử lại để xem thông tin tuyển dụng." onRetry={onRetry} />
  if (job._unavailable) return <EmptyState title="Việc làm không khả dụng" description="Tin tuyển dụng không tồn tại, đã đóng hoặc đã hết hạn." action={<Link className="secondary-button" to="/jobs">Quay lại danh sách</Link>} />
  const withdrawn = application?.status === 'WITHDRAWN'
  const canSendAgain = canReapply(application)
  const applicationBusy = applicationLoading || Boolean(applicationError)
  const acceptsApplications = !job.isDevDemo || job.demoApplicationEnabled === true
  function startApply(event, opener = event.currentTarget) {
    if (!session) return onApply(job)
    if (applicationBusy || !isCurrentSession(session.context)) return
    if (canSendAgain) {
      setReapplyTarget({ application: { ...application, job }, context: session.context, opener })
    } else if (!application) setApplyOpen(true)
  }
  return <article className="public-job-detail">
    <div className="public-detail-heading">
      <CompanyLogo company={job.company} className="public-company-logo large" fallbackAs="div" />
      <div><span className="job-age">{relativeDate(job.createdAt)}</span><h1>{job.title}</h1><Link className="public-company-link" to={`/companies/${job.company?.id}`}>{job.company?.name}</Link></div>
    </div>
    <div className="public-detail-actions">
      <button type="button" className={`public-save-button ${saved ? 'saved' : ''}`} aria-pressed={saved} disabled={saving} onClick={() => onSave(job)}>{saving ? 'Đang lưu...' : <><SaveHeart saved={saved} />{saved ? 'Đã lưu' : 'Lưu việc'}</>}</button>
      {acceptsApplications && session?.user?.role === 'CANDIDATE' && (application && !canSendAgain
        ? <Link className="primary-button" to="/my-jobs?tab=applied">{withdrawn ? 'Đã rút · Xem đơn' : 'Đã ứng tuyển · Xem đơn'}</Link>
        : <button ref={applyButtonRef} type="button" className="primary-button" onClick={startApply} disabled={applicationBusy}>{applicationLoading ? 'Đang kiểm tra đơn...' : canSendAgain ? 'Ứng tuyển lại' : job.isDevDemo ? 'Ứng tuyển ngay' : 'Ứng tuyển'}</button>)}
      {acceptsApplications && !session && <LoginAction returnTo={`${returnTo}#continue-apply`}>{job.isDevDemo ? 'Ứng tuyển ngay' : 'Đăng nhập để ứng tuyển'}</LoginAction>}
      {['CANDIDATE', 'RECRUITER'].includes(session?.user?.role) && <button type="button" className="ghost-button" onClick={() => setReportOpen(true)}>Báo cáo</button>}
    </div>
    {withdrawn && canSendAgain && <Badge>Đã rút</Badge>}
    {withdrawn && <ReapplyBlockedReason code={application.reapply?.blockedReason} />}
    {continuation && !(continuation === 'apply' && (!acceptsApplications || (application && !canSendAgain))) && !(continuation === 'save' && saved) &&
      <div className="board-message" role="status">
        <p>{continuation === 'save' ? 'Bạn đã quay lại tin này. Hãy xác nhận nếu muốn lưu việc làm.'
          : canSendAgain ? 'Bạn có thể gửi lại hồ sơ đã rút cho tin này.' : 'Bạn đã quay lại tin này. Hãy chọn CV và xác nhận nếu muốn ứng tuyển.'}</p>
        <button type="button" className="secondary-button" disabled={continuation === 'apply' && applicationBusy}
          onClick={event => { if (continuation === 'save') onSave(job); else startApply(event, applyButtonRef.current || event.currentTarget); onDismissContinuation() }}>
          {continuation === 'save' ? 'Tiếp tục lưu việc' : canSendAgain ? 'Tiếp tục ứng tuyển lại' : 'Tiếp tục ứng tuyển'}
        </button>
        <button type="button" className="ghost-button" onClick={onDismissContinuation}>Bỏ qua</button>
      </div>}
    {applicationError && <p className="board-message error" role="alert">{applicationError} <button type="button" className="ghost-button" onClick={onRetryApplications}>Thử lại</button></p>}
    {applyFeedback && <p className={`board-message${applyFeedback.confirmed ? ' ui-success-banner' : ''}`} role="status">{applyFeedback.text} <Link to="/my-jobs?tab=applied">Xem đơn đã ứng tuyển</Link></p>}
    {reportMessage && <p className="board-message" role="status">{reportMessage}</p>}
    <div className="public-detail-facts">
      <span><span className="public-fact-icon" aria-hidden="true">⌖</span>{job.location?.trim() || 'Chưa cập nhật địa điểm'}</span>
      <span><span className="public-fact-icon" aria-hidden="true">◷</span>{employmentLabels[job.employmentType] || 'Linh hoạt'}</span>
      <span><span className="public-fact-icon" aria-hidden="true">₫</span>{formatSalary(job)}</span>
      {job.applicantCount != null && <span><span className="public-fact-icon" aria-hidden="true">♙</span>{job.applicantCount} người đã ứng tuyển</span>}
      {job.deadline && <span><span className="public-fact-icon" aria-hidden="true">▣</span>Hạn nộp: {new Date(job.deadline).toLocaleDateString('vi-VN')}</span>}
      <span>Ngành nghề: {formatJobCategory(job.jobCategory)}</span>
      <span>Kinh nghiệm: {formatJobExperience(job.requiredYearsExperience)}</span>
    </div>
    {!job.isDevDemo && <MatchPanel key={`${job.id}:${session?.context?.generation}`} job={job} session={session} returnTo={returnTo} />}
    <div className="public-detail-copy">
      <h2>Mô tả công việc</h2><p>{job.description}</p>
      {job.isDevDemo && <p>{acceptsApplications
        ? 'Tin tuyển dụng này thuộc bộ dữ liệu mô phỏng của Job Connect.'
        : 'Vị trí mô phỏng không nhận hồ sơ ứng tuyển.'}</p>}
      <h2>Kỹ năng yêu cầu</h2>{job.skills?.length ? <div className="skill-chips">{job.skills.map((item) => <span key={item.skillId}>{item.skill.name}</span>)}</div> : <p>Nhà tuyển dụng chưa nêu kỹ năng cụ thể.</p>}
      {similarJobs.length > 0 && <section className="similar-jobs" aria-labelledby="similar-jobs-title"><h2 id="similar-jobs-title">Việc làm tương tự</h2>{similarJobs.map((item) => <Link key={item.id} to={`/jobs/${item.id}${returnTo.includes('?') ? returnTo.slice(returnTo.indexOf('?')) : ''}`}><strong>{item.title}</strong><span>{item.company?.name} · {item.location || 'Toàn quốc'}</span></Link>)}</section>}
      {session && applyOpen && <ApplyWizard job={job} resumes={resumes} setResumes={setResumes}
        onSubmit={async payload => { if (await onApply(job, payload)) setApplyOpen(false) }}
        onCheck={() => onCheckApplication(job)} onClose={() => setApplyOpen(false)} />}
      {reapplyTarget && reapplyTarget.context === session?.context &&
        <ReapplyDialog target={reapplyTarget} onClose={() => setReapplyTarget(null)} onRefresh={onReapplyRefresh}
          onConfirmed={updated => { onReapplyConfirmed(updated); setReapplyTarget(null) }} />}
      <ReportModal open={reportOpen} onClose={() => setReportOpen(false)} targetType="JOB" targetId={job.id} targetName={job.title} onSuccess={setReportMessage} />
    </div>
  </article>
}

export default function JobBoardPage() {
  const { session, logout } = useAuth()
  const location = useLocation()
  const { id } = useParams()
  const navigate = useNavigate()
  const rawQuery = location.search.slice(1)
  const { query: appliedQuery, invalidFilter } = useMemo(() => canonicalJobQuery(rawQuery), [rawQuery])
  const searchParams = useMemo(() => new URLSearchParams(appliedQuery), [appliedQuery])
  const appliedFilters = useMemo(() => Object.fromEntries(searchParams), [searchParams])
  const [draft, setDraft] = useState(null)
  const filters = draft?.locationKey === location.key ? draft.filters : { ...initialFilters, ...appliedFilters }
  const categories = useJobCategories()
  const [resolvedCategory, setResolvedCategory] = useState(null)
  const appliedCategory = resolvedCategory?.slug === appliedFilters.category ? resolvedCategory
    : categories.items.find(item => item.slug === appliedFilters.category)
  const categoryLabel = appliedFilters.category === unclassifiedCategory ? unclassifiedCategoryLabel
    : formatJobCategory(appliedCategory, appliedFilters.category)
  const selectedCategoryIsMissing = filters.category && filters.category !== unclassifiedCategory &&
    !categories.items.some(item => item.slug === filters.category)
  const [jobs, setJobs] = useState([])
  const [pagination, setPagination] = useState(null)
  const [detailResult, setDetailResult] = useState(null)
  const [detailRetryKey, setDetailRetryKey] = useState(0)
  const detailState = detailResult?.id === id && detailResult?.retryKey === detailRetryKey
    ? detailResult
    : id ? loadingJobDetail : emptyJobDetail
  const selectedJobData = detailState.job
  const [savedIds, setSavedIds] = useState(new Set())
  const [savingId, setSavingId] = useState(null)
  const saveInFlight = useRef(false)
  const [saveFeedback, setSaveFeedback] = useState('')
  const [applicationIndex, setApplicationIndex] = useState(null)
  const applicationRevision = useRef(0)
  const [applicationLoading, setApplicationLoading] = useState(Boolean(session?.user?.role === 'CANDIDATE'))
  const [applicationError, setApplicationError] = useState('')
  const [applicationRetryKey, setApplicationRetryKey] = useState(0)
  const [applyFeedback, setApplyFeedback] = useState(null)
  const [status, setStatus] = useState({ loading: true, error: '', listError: false })
  const [emptyReason, setEmptyReason] = useState('none')
  const [pageChanged, setPageChanged] = useState(false)
  const [resumes, setResumes] = useState([])
  const [alertOpen, setAlertOpen] = useState(null)
  const [alertFeedback, setAlertFeedback] = useState(null)
  const [candidateId, setCandidateId] = useState(undefined)
  const alertEntry = useMemo(() => ({ key: location.key }), [location.key])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const jobsRequestRef = useRef(0)
  const pageCorrectionRef = useRef(null)
  const jobDetailRequestRef = useRef(0)
  const applyEntry = useRef(null)
  const filterToggleRef = useRef(null)
  const filterCloseRef = useRef(null)
  const searchButtonRef = useRef(null)
  const sessionContext = session?.context
  const applicationsByJob = applicationIndex?.context === sessionContext ? applicationIndex?.items : null
  useLayoutEffect(() => {
    applyEntry.current = { id, context: sessionContext, submitting: false }
    return () => { applyEntry.current = null }
  }, [id, sessionContext])
  const jobIsPublic = !detailState.loading && !detailState.error && Number(id) === selectedJobData?.id
  useRouteIndexing(id ? jobIsPublic : !status.listError)

  const returnTo = `${location.pathname}${location.search}`
  const continuation = session?.user?.role === 'CANDIDATE' && id && ['#continue-save', '#continue-apply'].includes(location.hash) ? location.hash.slice(10) : null
  function dismissContinuation() { navigate(`${location.pathname}${location.search}`, { replace: true }) }
  const hasAppliedFilters = Object.entries(appliedFilters).some(([key, value]) => filterKeys.has(key) && value)
  const hasActiveFilters = hasAppliedFilters || Object.entries(filters).some(([key, value]) => filterKeys.has(key) && value)
  const activeFilterEntries = Object.entries(appliedFilters).filter(([key, value]) => (
    Object.hasOwn(filterLabels, key) && value && (key !== 'requiresCv' || value === 'true' || value === 'false')
  ))
  const showDetailPanel = Boolean(id || status.loading || (!status.listError && jobs.length))
  const currentPage = Number(appliedFilters.page || 1)
  const canGoBack = !status.loading && currentPage > 1
  const canGoForward = !status.loading && currentPage < pagination?.totalPages
  const similarJobs = useMemo(() => {
    if (!selectedJobData) return []
    const selectedSkills = new Set(selectedJobData.skills?.map(({ skill }) => skill.name) || [])
    return jobs.filter((job) => job.id !== selectedJobData.id && (job.companyId === selectedJobData.companyId || job.skills?.some(({ skill }) => selectedSkills.has(skill.name)))).slice(0, 3)
  }, [jobs, selectedJobData])
  const selectedJob = useMemo(() => detailState.loading ? { _loading: true } : detailState.error ? { [detailState.status === 404 || detailState.status === 410 ? '_unavailable' : '_error']: true } : selectedJobData ? { ...selectedJobData, _similarJobs: similarJobs } : null, [detailState, selectedJobData, similarJobs])
  const writeQuery = useCallback((query, replace = false, state) => {
    navigate({ pathname: location.pathname, search: query, hash: location.hash }, { replace, state })
  }, [location.hash, location.pathname, navigate])
  useEffect(() => {
    if (rawQuery !== appliedQuery) {
      writeQuery(appliedQuery, true, { ...location.state, invalidJobFilter: invalidFilter })
    }
  }, [appliedQuery, invalidFilter, location.state, rawQuery, writeQuery])
  const loadJobs = useCallback(async () => {
    const requestId = ++jobsRequestRef.current
    const previousCorrection = pageCorrectionRef.current?.query === appliedQuery ? pageCorrectionRef.current : null
    if (!previousCorrection) pageCorrectionRef.current = null
    setStatus({ loading: true, error: '', listError: false })
    setPageChanged(false)
    try {
      const data = previousCorrection?.data ?? await jobsApi.list(appliedFilters)
      if (requestId !== jobsRequestRef.current) return
      setResolvedCategory(data.appliedCategory ?? null)
      const page = data.pagination?.page
      const lastPage = Math.max(1, data.pagination?.totalPages ?? 1)
      if (page > lastPage) {
        if (!previousCorrection) {
          const next = new URLSearchParams(appliedQuery)
          if (lastPage === 1) next.delete('page')
          else next.set('page', String(lastPage))
          const query = next.toString()
          pageCorrectionRef.current = {
            query,
            data: data.pagination.total === 0 ? { ...data, pagination: { ...data.pagination, page: 1 } } : null
          }
          writeQuery(query, true)
          return
        }
        setPageChanged(true)
      }
      setJobs(data.items)
      setPagination(data.pagination)
      setEmptyReason(data.items.length ? 'none' : hasAppliedFilters ? 'filtered' : 'no-jobs')
    } catch (error) {
      if (requestId === jobsRequestRef.current) {
        pageCorrectionRef.current = null
        if (appliedFilters.category && error.jobCategoryField === 'category') {
          const next = new URLSearchParams(appliedQuery)
          next.delete('category')
          next.delete('page')
          writeQuery(next.toString(), true, { invalidJobFilter: true })
          return
        }
        setJobs([])
        setPagination(null)
        setEmptyReason('none')
        setStatus({ loading: false, error: error.message, listError: true })
      }
      return
    }
    if (requestId !== jobsRequestRef.current) return
    pageCorrectionRef.current = null
    setStatus({ loading: false, error: '', listError: false })
  }, [appliedFilters, appliedQuery, hasAppliedFilters, writeQuery])
  useEffect(() => {
    loadJobs()
    return () => { jobsRequestRef.current += 1 }
  }, [loadJobs])
  useEffect(() => {
    if (!filtersOpen) return undefined
    const previousOverflow = document.body.style.overflow
    const filterToggle = filterToggleRef.current
    const background = [...document.querySelectorAll('.app-header, .app-mobile-nav, .public-filter-toggle, .public-detail-back, .public-jobs-hero, .public-jobs-layout, .public-jobs-page + footer')]
    const previousInert = background.map((element) => element.inert)
    background.forEach((element) => { element.inert = true })
    document.body.style.overflow = 'hidden'
    const frame = window.requestAnimationFrame(() => filterCloseRef.current?.focus())
    const desktop = window.matchMedia('(min-width: 801px)')
    const closeOnDesktop = () => { if (desktop.matches) setFiltersOpen(false) }
    desktop.addEventListener('change', closeOnDesktop)
    closeOnDesktop()
    const handleFilterKeys = (event) => {
      if (event.key === 'Escape') { setFiltersOpen(false); return }
      if (event.key !== 'Tab') return
      const focusable = [filterCloseRef.current, ...document.querySelectorAll('.public-filter-bar input, .public-filter-bar select, .public-filter-bar button, .public-filter-bar summary')].filter((element) => element && !element.disabled && element.getClientRects().length)
      const first = focusable[0]
      const last = focusable.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', handleFilterKeys)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleFilterKeys)
      desktop.removeEventListener('change', closeOnDesktop)
      document.body.style.overflow = previousOverflow
      background.forEach((element, index) => { element.inert = previousInert[index] })
      filterToggle?.focus()
    }
  }, [filtersOpen])
  useEffect(() => {
    if (session?.user?.role !== 'CANDIDATE') return undefined
    let active = true
    const revision = applicationRevision.current
    setApplicationLoading(true)
    setApplicationError('')
    if (session.user.role === 'CANDIDATE') {
      candidateApi.savedJobs().then((items) => { if (active) setSavedIds(new Set(items.map((item) => item.jobId))) }).catch(() => {})
      candidateApi.profile().then((profile) => {
        if (active) {
          setResumes(profile.resumes || [])
          setCandidateId(profile.id)
        }
      }).catch(() => {})
      applicationsApi.list().then((applications) => {
        if (active && revision === applicationRevision.current) {
          setApplicationIndex({ context: session.context, items: new Map(applications.map(item => [item.jobId, item])) })
          setApplicationError('')
        }
      }).catch((error) => {
        if (active) setApplicationError(`Không thể kiểm tra đơn đã ứng tuyển: ${error.message}`)
      }).finally(() => { if (active) setApplicationLoading(false) })
    }
    return () => { active = false }
  }, [session, applicationRetryKey])
  useEffect(() => {
    setDetailResult(null)
    if (!id) return
    const requestId = ++jobDetailRequestRef.current
    jobsApi.get(id).then((job) => {
      if (requestId === jobDetailRequestRef.current) {
        setDetailResult({ id, retryKey: detailRetryKey, loading: false, error: '', status: 0, job })
      }
    }).catch((error) => {
      if (requestId === jobDetailRequestRef.current) {
        setDetailResult({ id, retryKey: detailRetryKey, loading: false, error: error.message, status: error.status || 0, job: null })
      }
    })
    return () => { jobDetailRequestRef.current += 1 }
  }, [id, detailRetryKey])
  function changeQuery(params) {
    const { query } = canonicalJobQuery(params)
    setDraft(null)
    if (query !== appliedQuery) {
      pageCorrectionRef.current = null
      writeQuery(query)
    } else if (location.state?.invalidJobFilter) {
      writeQuery(query, true)
    }
  }
  function applyFilters(event) {
    event.preventDefault()
    changeQuery(Object.fromEntries(Object.entries({ ...filters, page: '1' }).filter(([, value]) => value)))
    setFiltersOpen(false)
  }
  function clearFilters() { changeQuery(''); setFiltersOpen(false) }
  function removeFilter(name) {
    const next = new URLSearchParams(searchParams)
    next.delete(name)
    next.delete('page')
    changeQuery(next)
    searchButtonRef.current?.focus()
  }
  function changePage(page) {
    const next = new URLSearchParams(searchParams)
    next.set('page', String(page))
    changeQuery(next)
  }
  function changeSort(sort) {
    const next = new URLSearchParams(searchParams)
    next.set('sort', sort)
    next.delete('page')
    changeQuery(next)
  }
  function updateFilter(name, value) { setDraft({ locationKey: location.key, filters: { ...filters, [name]: value } }) }
  async function saveJob(job) {
    if (!session) return
    if (session.user.role !== 'CANDIDATE') return
    if (saveInFlight.current) return
    saveInFlight.current = true
    setSavingId(job.id)
    setSaveFeedback('')
    try { if (savedIds.has(job.id)) { await candidateApi.unsaveJob(job.id); setSavedIds((current) => new Set([...current].filter((value) => value !== job.id))); setSaveFeedback('Đã bỏ lưu việc làm.') } else { await candidateApi.saveJob(job.id); setSavedIds((current) => new Set([...current, job.id])); setSaveFeedback('Đã lưu việc làm.') } } catch (error) { setStatus((current) => ({ ...current, error: error.message })) }
    finally { saveInFlight.current = false; setSavingId(null) }
  }
  function handleSave(job) {
    if (!session) { navigate(`/login?returnTo=${encodeURIComponent(`/jobs/${job.id}${location.search}#continue-save`)}`); return }
    saveJob(job)
  }
  async function handleApply(job, payload = {}) {
    if (!session) { navigate(`/login?returnTo=${encodeURIComponent(`/jobs/${job.id}${location.search}#continue-apply`)}`); return }
    const entry = applyEntry.current
    const current = () => isCurrentApply(job, entry)
    if (!current() || entry.submitting) return false
    if (job.requiresCv !== false && !payload.resumeId) { setStatus((current) => ({ ...current, error: 'Vui lòng chọn CV trước khi ứng tuyển.' })); return Promise.reject(new Error('Vui lòng chọn CV trước khi ứng tuyển.')) }
    entry.submitting = true
    try {
      const receipt = await jobsApi.apply(job.id, payload.coverLetter, payload.resumeId, payload.answers)
      if (!current()) return false
      updateApplicationIndex(job.id, receipt)
      setSaveFeedback('')
      setApplyFeedback({ jobId: job.id, context: sessionContext, confirmed: true, text: 'Đã gửi hồ sơ ứng tuyển thành công.' })
      return true
    } catch (error) {
      if (!current()) return false
      if (['CV_NOT_ACTIVE', 'CV_FILE_UNAVAILABLE'].includes(error.code)) throw error
      if (error.status === 409) {
        try {
          if (await checkApplication(job, entry) && current()) {
            setApplyFeedback({ jobId: job.id, context: sessionContext, confirmed: false, text: 'Bạn đã có đơn cho việc làm này.' })
            return true
          }
        } catch { /* Keep the original conflict message when the list cannot be refreshed. */ }
      }
      if (current()) throw error
      return false
    } finally {
      entry.submitting = false
    }
  }

  function isCurrentApply(job, entry) {
    return Boolean(entry && entry === applyEntry.current && Number(entry.id) === job.id &&
      session?.user?.role === 'CANDIDATE' && entry.context === sessionContext && isCurrentSession(sessionContext))
  }

  async function checkApplication(job, entry = applyEntry.current) {
    if (!isCurrentApply(job, entry)) return undefined
    const applications = await applicationsApi.list()
    if (!isCurrentApply(job, entry)) return undefined
    if (!Array.isArray(applications) || !applications.every(item => Number.isSafeInteger(item?.id) && item.id > 0 &&
      Number.isSafeInteger(item.jobId) && item.jobId > 0)) throw new Error('Không thể xác nhận danh sách đơn.')
    const application = applications.find(item => item.jobId === job.id)
    updateApplicationIndex(job.id, application)
    return Boolean(application)
  }

  function updateApplicationIndex(jobId, application) {
    applicationRevision.current += 1
    setApplicationIndex(previous => {
      const items = new Map(previous?.context === sessionContext ? previous.items : [])
      if (application) items.set(jobId, { ...items.get(jobId), ...application })
      else items.delete(jobId)
      return { context: sessionContext, items }
    })
  }

  function refreshReapply(application) {
    if (application) updateApplicationIndex(application.jobId, application)
    setApplicationRetryKey(key => key + 1)
  }

  function confirmReapply(application) {
    refreshReapply(application)
    setApplyFeedback({ jobId: application.jobId, context: sessionContext, confirmed: true, text: 'Đã ứng tuyển lại thành công.' })
  }
  return <AppShell user={session?.user} logout={logout}>
    <button ref={filterToggleRef} type="button" className="public-filter-toggle" aria-label="Mở bộ lọc việc làm" aria-expanded={filtersOpen} aria-controls="public-job-filters" onClick={() => setFiltersOpen(true)}>☷ Bộ lọc</button>
    {filtersOpen && <><button type="button" className="public-filter-overlay" aria-label="Đóng bộ lọc việc làm" onClick={() => setFiltersOpen(false)} /></>}
    {id && <button type="button" className="public-detail-back" onClick={() => navigate(`/jobs${searchParams.toString() ? `?${searchParams}` : ''}`)}>← Danh sách việc làm</button>}
    <main className="public-jobs-page">
      <section className="public-jobs-hero"><p className="eyebrow">CƠ HỘI TIẾP THEO CỦA BẠN</p>{id ? <p className="public-jobs-title">Tìm công việc phù hợp hơn.</p> : <h1>Tìm công việc phù hợp hơn.</h1>}<p>Khám phá các cơ hội việc làm đang tuyển dụng.</p></section>
      <form id="public-job-filters" role={filtersOpen ? "dialog" : "search"} aria-modal={filtersOpen ? "true" : undefined} className="public-filter-bar" onSubmit={applyFilters} aria-label="Bộ lọc việc làm">
        {filtersOpen && <FilterDrawerHeader closeRef={filterCloseRef} onClose={() => setFiltersOpen(false)} />}
        <label>⌕<input aria-label="Từ khóa" value={filters.search} onChange={(event) => updateFilter('search', event.target.value)} placeholder="Chức danh, từ khóa..." /></label>
        <label>⌖<input aria-label="Địa điểm" value={filters.location} onChange={(event) => updateFilter('location', event.target.value)} placeholder="Địa điểm" /></label>
        <details className="public-advanced-filters">
          <summary>Bộ lọc nâng cao</summary>
          <div className="public-advanced-fields">
            <Input label="Nhóm kỹ năng" value={filters.skill} onChange={(event) => updateFilter('skill', event.target.value)} placeholder="Ví dụ: React, SQL" />
            <Input as="select" label="Thời gian đăng" value={filters.postedWithin} onChange={(event) => updateFilter('postedWithin', event.target.value)}>
              {postedOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </Input>
            <Input as="select" label="Hình thức làm việc" value={filters.employmentType} onChange={(event) => updateFilter('employmentType', event.target.value)}>
              {employmentTypes.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </Input>
            <Input label="Mức lương tối thiểu" type="number" min={0} value={filters.minSalary} onChange={(event) => updateFilter('minSalary', event.target.value)} />
            <Input label="Mức lương tối đa" type="number" min={0} value={filters.maxSalary} onChange={(event) => updateFilter('maxSalary', event.target.value)} />
            <Input as="select" className="public-experience-field" label="Kinh nghiệm" value={filters.experience} onChange={(event) => updateFilter('experience', event.target.value)}>
              <option value="">Tất cả mức kinh nghiệm</option>
              {jobExperienceOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Input>
            <div className="public-category-field">
              <Input as="select" label="Ngành nghề" value={filters.category} onChange={(event) => updateFilter('category', event.target.value)}>
                <option value="">Tất cả ngành nghề</option>
                <option value={unclassifiedCategory}>{unclassifiedCategoryLabel}</option>
                {selectedCategoryIsMissing && <option value={filters.category} disabled>{filters.category === appliedFilters.category ? categoryLabel : filters.category}</option>}
                {categories.items.map(item => <option key={item.id} value={item.slug}>{item.name}</option>)}
              </Input>
              {categories.loading && <small role="status">Đang tải danh mục…</small>}
              {categories.error && <button type="button" className="ghost-button public-category-retry" onClick={categories.retry}>Tải lại danh mục</button>}
              {!categories.loading && !categories.error && !categories.items.length && <small role="status">Danh mục ngành nghề đang trống.</small>}
            </div>
          </div>
        </details>
        <button ref={searchButtonRef} type="submit" className="primary-button">Tìm việc</button>
        {session?.user?.role === 'CANDIDATE' && <button type="button" className="ghost-button" onClick={() => { setAlertFeedback(null); setAlertOpen(alertEntry) }}>Tạo thông báo tìm kiếm</button>}
        {hasActiveFilters && <button type="button" className="ghost-button" onClick={clearFilters}>Đặt lại bộ lọc</button>}
      </form>
      {(invalidFilter || location.state?.invalidJobFilter) && <p className="board-message" role="status">Đã bỏ bộ lọc không hợp lệ.</p>}
      {activeFilterEntries.length > 0 && <div className="public-active-filters" role="group" aria-label="Bộ lọc đang áp dụng">
        <strong>Đang lọc:</strong>
        {activeFilterEntries.map(([key, value]) => {
          const label = key === 'requiresCv' ? (value === 'false' ? 'Không cần CV' : 'Cần CV')
            : `${filterLabels[key]}: ${key === 'category' ? categoryLabel : key === 'experience' ? jobExperienceLabels[value] : key === 'employmentType' ? employmentLabels[value] || value : key === 'postedWithin' ? `${value} ngày` : value}`
          return <button type="button" key={key} onClick={() => removeFilter(key)} aria-label={`Bỏ lọc ${label}`}>
            <span>{label}</span><span aria-hidden="true"> ×</span>
          </button>
        })}
      </div>}
      {saveFeedback && <p className="board-message ui-success-banner" role="status">{saveFeedback} <Link to="/my-jobs?tab=saved">Việc đã lưu</Link></p>}
      {alertFeedback === alertEntry && <p className="board-message ui-success-banner" role="status">Đã tạo thông báo việc làm. <Link to="/alerts">Xem thông báo việc làm</Link></p>}
      {status.error && !status.listError && <div className="board-message error" role="alert">{status.error} <button type="button" className="ghost-button" onClick={loadJobs}>Thử lại</button></div>}
      <section className={`public-jobs-layout ${showDetailPanel ? '' : 'is-list-only'}`}>
        <div className={`public-job-list ${id ? 'has-detail' : ''}`} role="region" aria-label="Danh sách việc làm" aria-busy={status.loading || undefined}>
          <div className="public-list-heading">
            <div><p className="eyebrow">VIỆC LÀM ĐANG TUYỂN</p><h2 aria-live="polite" aria-atomic="true">{status.listError ? "Danh sách việc làm" : status.loading ? "Đang tải việc làm" : `${pagination?.total || 0} việc làm`}</h2></div>
            <select aria-label="Sắp xếp việc làm" value={appliedFilters.sort ?? 'newest'} onChange={(event) => changeSort(event.target.value)}>
              <option value="newest">Mới nhất</option>
              <option value="salary_high">Lương cao nhất</option>
              <option value="salary_low">Lương thấp nhất</option>
            </select>
          </div>
          {status.loading ? [1, 2, 3].map((item) => <JobCardSkeleton key={item} />) : status.listError ? <ErrorState title="Không tải được danh sách việc làm" description="Vui lòng thử lại để tìm kiếm việc làm." onRetry={loadJobs} />
            : pageChanged ? <EmptyState title="Danh sách việc làm vừa thay đổi" description="Về trang đầu để xem danh sách mới nhất." action={<button type="button" className="secondary-button" onClick={() => changePage(1)}>Về trang đầu</button>} />
            : jobs.length ? jobs.map((job) => <JobCard key={job.id} job={job} active={String(job.id) === id} saved={savedIds.has(job.id)} application={applicationsByJob?.get(job.id)} saving={savingId === job.id} jobHref={`/jobs/${job.id}${searchParams.toString() ? `?${searchParams}` : ''}`} onSave={handleSave} />)
              : !status.error && <EmptyState title={emptyReason === "filtered" ? "Không tìm thấy việc làm phù hợp" : "Hiện chưa có việc làm"} description={emptyReason === "filtered" ? "Thử thay đổi từ khóa hoặc bộ lọc." : "Các tin tuyển dụng mới sẽ xuất hiện tại đây."} action={emptyReason === "filtered" && hasActiveFilters ? <button type="button" className="secondary-button" onClick={clearFilters}>Đặt lại bộ lọc</button> : null} />}
          {pagination?.totalPages > 1 && <nav className="home-job-pagination" aria-label="Phân trang việc làm">
            <button type="button" className="home-arrow" aria-label="Trang trước" aria-disabled={!canGoBack} onClick={() => { if (canGoBack) changePage(currentPage - 1) }}><span aria-hidden="true">‹</span></button>
            <span role="status">Trang {currentPage} / {pagination.totalPages}</span>
            <button type="button" className="home-arrow" aria-label="Trang sau" aria-disabled={!canGoForward} onClick={() => { if (canGoForward) changePage(currentPage + 1) }}><span aria-hidden="true">›</span></button>
          </nav>}
        </div>
        {showDetailPanel && <div className={`public-job-detail-column ${id && selectedJob ? '' : 'is-empty'}`} role="region" aria-label="Chi tiết việc làm"
          aria-busy={(id ? !selectedJob || detailState.loading : status.loading) || undefined}>
                    {id && selectedJob ? <JobDetail key={id} job={selectedJob} session={session} saved={savedIds.has(selectedJob.id)} application={applicationsByJob?.get(selectedJob.id)} saving={savingId === selectedJob.id} applicationLoading={applicationLoading || Boolean(session?.user?.role === 'CANDIDATE' && !applicationsByJob && !applicationError)} applicationError={applicationError} onRetryApplications={() => setApplicationRetryKey((key) => key + 1)} applyFeedback={applyFeedback?.jobId === selectedJob.id && applyFeedback?.context === sessionContext ? applyFeedback : null} continuation={continuation} onDismissContinuation={dismissContinuation} onSave={handleSave} onApply={handleApply} onCheckApplication={checkApplication} onReapplyConfirmed={confirmReapply} onReapplyRefresh={refreshReapply} returnTo={returnTo} resumes={resumes} setResumes={setResumes} onRetry={() => setDetailRetryKey((key) => key + 1)} />
            : status.loading || id ? <JobDetailSkeleton />
              : <JobSelectionPrompt job={jobs[0]} searchParams={searchParams} />}
        </div>}
      </section>
    </main>

    {alertOpen === alertEntry && session?.user?.role === 'CANDIDATE' && <SearchAlertModal filters={appliedFilters}
      context={sessionContext} entry={alertEntry} ownerId={candidateId} onClose={() => setAlertOpen(null)}
      onCreated={() => { setAlertFeedback(alertEntry); setAlertOpen(null) }} />}
  </AppShell>
}
