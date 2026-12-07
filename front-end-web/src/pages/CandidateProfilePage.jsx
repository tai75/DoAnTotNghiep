import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { candidateApi, captureSessionContext, isCurrentSession } from '../services/api'
import { useAuth } from '../context/auth'
import AppShell from '../components/AppShell'
import { Button, Input } from '../components/ui'
import CvBuilderEntry from '../features/cvBuilder/Entry'
import ResumeLibrary from '../components/ResumeLibrary'
import SkillInput from '../components/SkillInput'
import './profile.css'

const tabs = [
  ['general', 'Thông tin chung'],
  ['education', 'Học vấn'],
  ['experience', 'Kinh nghiệm'],
  ['skills', 'Kỹ năng'],
  ['projects', 'Dự án'],
  ['resumes', 'CV'],
  ['desired', 'Mong muốn công việc']
]

const emptyEducation = { school: '', major: '', degree: '', fromDate: '', toDate: '' }
const emptyExperience = { company: '', title: '', description: '', fromDate: '', toDate: '', isCurrent: false }
const emptyProject = { name: '', description: '', link: '', technologies: [] }
const employmentTypeLabels = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }

function validateForm(data, required = []) {
  const errors = {}
  required.forEach((field) => {
    if (!String(data[field] || '').trim()) errors[field] = 'Trường này là bắt buộc'
  })
  Object.entries(data).forEach(([field, value]) => {
    if (typeof value === 'string' && value.length > 10000) errors[field] = 'Không được vượt quá 10000 ký tự'
  })
  if (data.link && !/^https?:\/\/.+/.test(data.link)) errors.link = 'URL không hợp lệ'
  return errors
}

export default function CandidateProfilePage() {
  const { session, logout } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [profile, setProfile] = useState(null)
  const [completeness, setCompleteness] = useState(null)
  const [skills, setSkills] = useState([])
  const [activeTab, setActiveTab] = useState('general')
  const tab = searchParams.get('tab') === 'resumes' ? 'resumes' : activeTab
  const resumeTarget = searchParams.get('resumeId')
  const resumeState = searchParams.get('resumeState') === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE'
  function setTab(next) {
    setActiveTab(next)
    if (searchParams.has('tab') && next !== 'resumes') {
      const params = new URLSearchParams(searchParams)
      params.delete('tab')
      params.delete('resumeId')
      params.delete('resumeState')
      setSearchParams(params, { replace: true })
    }
  }
  const [message, setMessage] = useState(null)
  const [form, setForm] = useState({})
  const [resourceForm, setResourceForm] = useState(emptyEducation)
  const [editingResource, setEditingResource] = useState(null)
  const [savingResource, setSavingResource] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingSkills, setSavingSkills] = useState(false)
  const [skillDraft, setSkillDraft] = useState(null)
  const [errors, setErrors] = useState({})
  const [editingSection, setEditingSection] = useState(null)

  async function load() {
    const context = captureSessionContext()
    const [nextProfile, nextSkills, nextCompleteness] = await Promise.all([candidateApi.profile(), candidateApi.skills(), candidateApi.completeness()])
    if (!isCurrentSession(context)) return
    setProfile(nextProfile)
    setSkills(nextSkills)
    setForm(nextProfile)
    setCompleteness(nextCompleteness)
  }

  useEffect(() => { load().catch((error) => setMessage({ type: 'error', text: error.message })) }, [])

  if (!profile) return <AppShell user={session.user} logout={logout}><main className="profile-shell">{message?.type === 'error' ? <div className="profile-message error" role="alert"><p>{message.text}</p><Button type="button" variant="secondary" onClick={() => { setMessage(null); load().catch((error) => setMessage({ type: 'error', text: error.message })) }}>Thử lại</Button></div> : <p role="status">Đang tải hồ sơ...</p>}</main></AppShell>

  const selectedSkills = skillDraft ?? (profile.skills || []).map(({ skill }) => skill)

  async function saveSkills() {
    if (savingSkills || !skillDraft) return
    const context = captureSessionContext()
    setSavingSkills(true)
    setMessage(null)
    try {
      const updated = await candidateApi.updateSkills(
        skillDraft.filter((skill) => skill.id != null).map(({ id }) => id),
        skillDraft.filter((skill) => skill.id == null).map(({ name }) => name)
      )
      if (!isCurrentSession(context)) return
      setProfile((current) => ({ ...current, skills: updated.skills }))
      setSkills((current) => [...new Map([...current, ...updated.skills.map(({ skill }) => skill)].map((skill) => [skill.id, skill])).values()])
      setSkillDraft(null)
      setMessage({ type: 'success', text: 'Đã lưu kỹ năng.' })
      const nextCompleteness = await candidateApi.completeness()
      if (isCurrentSession(context)) setCompleteness(nextCompleteness)
    } catch (error) {
      if (isCurrentSession(context)) setMessage({ type: 'error', text: error.message })
    } finally {
      if (isCurrentSession(context)) setSavingSkills(false)
    }
  }

  function goToChecklist(item) {
    setTab(item.tab)
    if (['general', 'desired'].includes(item.tab)) setEditingSection(item.tab)
    window.setTimeout(() => document.querySelector(`[data-profile-field="${item.field}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
  }

  function startProfileEdit(section) {
    setForm(profile)
    setErrors({})
    setMessage(null)
    setEditingSection(section)
  }

  function cancelProfileEdit() {
    setForm(profile)
    setErrors({})
    setMessage(null)
    setEditingSection(null)
  }

  async function saveProfile(payload) {
    if (savingProfile) return
    const nextErrors = validateForm(payload)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return
    setSavingProfile(true)
    try {
      const updated = await candidateApi.updateProfile(payload)
      setProfile(updated)
      setForm(updated)
      setEditingSection(null)
      setMessage({ type: 'success', text: 'Đã lưu hồ sơ.' })
      candidateApi.completeness().then(setCompleteness).catch(() => {})
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
    } finally { setSavingProfile(false) }
  }

  async function saveResource(resource, required) {
    const nextErrors = validateForm(resourceForm, required)
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return
    setSavingResource(true)
    try {
      const payload = Object.fromEntries(Object.entries(resourceForm)
        .filter(([key]) => !['id', 'candidateId', 'createdAt', 'updatedAt'].includes(key))
        .map(([key, value]) => [key, ['fromDate', 'toDate'].includes(key) && value === '' ? null : value]))
      if (editingResource?.resource === resource) await candidateApi.update(resource, editingResource.id, payload)
      else await candidateApi.create(resource, payload)
      await load()
      setResourceForm(resource === 'educations' ? emptyEducation : resource === 'experiences' ? emptyExperience : emptyProject)
      setEditingResource(null)
      setMessage({ type: 'success', text: editingResource ? 'Đã cập nhật thông tin.' : 'Đã thêm thông tin.' })
    } catch (error) {
      setMessage({ type: 'error', text: error.message })
    } finally { setSavingResource(false) }
  }

  function editResource(resource, item) {
    setEditingResource({ resource, id: item.id })
    setResourceForm({ ...item, fromDate: item.fromDate ? String(item.fromDate).slice(0, 10) : '', toDate: item.toDate ? String(item.toDate).slice(0, 10) : '' })
    setErrors({})
  }

  function cancelResourceEdit(resource) {
    setEditingResource(null)
    setResourceForm(resource === 'educations' ? emptyEducation : resource === 'experiences' ? emptyExperience : emptyProject)
    setErrors({})
  }

  async function removeResource(resource, id) {
    try { await candidateApi.remove(resource, id); await load() } catch (error) { setMessage({ type: 'error', text: error.message }) }
  }

  return <AppShell user={session.user} logout={logout}><main className="profile-shell">
    <header className="profile-header"><div><p className="eyebrow">HỒ SƠ CỦA TÔI</p><h1>{profile.user?.fullName || 'Người tìm việc'}</h1><p>Quản lý thông tin nghề nghiệp và cho nhà tuyển dụng thấy thế mạnh của bạn.</p></div></header>
    {message && <div className={`profile-message ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</div>}
    <div className="profile-workspace">
      <aside className="profile-sidebar" aria-label="Tổng quan và mục hồ sơ">
        <div className="completion-card"><span>Độ hoàn thiện hồ sơ</span><strong>{completeness?.percentage || 0}%</strong><progress value={completeness?.percentage || 0} max="100" aria-label="Độ hoàn thiện hồ sơ" /><small>{completeness?.completed || 0}/{completeness?.total || 0} mục đã hoàn thành</small></div>
        <nav className="profile-tabs" aria-label="Các mục hồ sơ">{tabs.map(([id, label]) => <button type="button" key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>)}</nav>
      </aside>
      <div className="profile-content">
        {completeness?.missing?.length > 0 && <section className="profile-completeness-card"><div><p className="eyebrow">HOÀN THIỆN HỒ SƠ</p><h2>Thông tin nên bổ sung</h2></div><ul>{completeness.missing.map((item) => <li key={item.id}><span>{item.label}</span><button type="button" onClick={() => goToChecklist(item)}>Cập nhật →</button></li>)}</ul></section>}
        <section className="profile-panel">
      {tab === 'general' && <><div className="profile-section-heading"><div><p className="eyebrow">THÔNG TIN CƠ BẢN</p><h2>Thông tin chung</h2><p>Giới thiệu ngắn gọn về kinh nghiệm và định hướng của bạn.</p></div>{editingSection !== 'general' && <Button type="button" variant="secondary" onClick={() => startProfileEdit('general')}>Chỉnh sửa thông tin chung</Button>}</div>
        {editingSection === 'general' ? <form className="profile-form" aria-label="Chỉnh sửa thông tin chung" onSubmit={(event) => { event.preventDefault(); saveProfile({ headline: form.headline || null, bio: form.bio || null, location: form.location || null, education: form.education || null }) }}>
          <Field data-profile-field="headline" label="Tiêu đề nghề nghiệp" name="headline" value={form.headline || ''} onChange={setForm} maxLength={180} error={errors.headline} />
          <Field label="Địa điểm" name="location" value={form.location || ''} onChange={setForm} maxLength={150} error={errors.location} />
          <Field className="profile-form-wide" data-profile-field="bio" label="Giới thiệu" name="bio" value={form.bio || ''} onChange={setForm} maxLength={10000} as="textarea" error={errors.bio} />
          <Field label="Học vấn tổng quan" name="education" value={form.education || ''} onChange={setForm} maxLength={255} error={errors.education} />
          <div className="profile-form-actions"><Button type="button" variant="outline" disabled={savingProfile} onClick={cancelProfileEdit}>Hủy</Button><Button type="submit"  disabled={savingProfile}>{savingProfile ? 'Đang lưu...' : 'Lưu thay đổi'}</Button></div>
        </form> : <dl className="profile-summary">
          <SummaryValue label="Tiêu đề nghề nghiệp" value={profile.headline} />
          <SummaryValue label="Địa điểm" value={profile.location} />
          <SummaryValue label="Giới thiệu" value={profile.bio} wide />
          <SummaryValue label="Học vấn tổng quan" value={profile.education} />
        </dl>}
      </>}
      {tab === 'desired' && <><div className="profile-section-heading"><div><p className="eyebrow">ĐỊNH HƯỚNG CÔNG VIỆC</p><h2>Mong muốn công việc</h2><p>Thông tin này giúp kết nối bạn với vị trí phù hợp.</p></div>{editingSection !== 'desired' && <Button type="button" variant="secondary" onClick={() => startProfileEdit('desired')}>Chỉnh sửa mong muốn</Button>}</div>
        {editingSection === 'desired' ? <form className="profile-form" aria-label="Chỉnh sửa mong muốn công việc" onSubmit={(event) => {
          event.preventDefault()
          const salary = form.desiredSalary ?? ''
          saveProfile({
            desiredPosition: form.desiredPosition || null,
            desiredLocation: form.desiredLocation || null,
            desiredSalary: salary === '' ? null : Number(salary),
            desiredEmploymentType: form.desiredEmploymentType || null,
            isSearchable: Boolean(form.isSearchable)
          })
        }}>
          <Field data-profile-field="desiredPosition" label="Vị trí mong muốn" name="desiredPosition" value={form.desiredPosition || ''} onChange={setForm} maxLength={180} />
          <Field data-profile-field="desiredLocation" label="Địa điểm mong muốn" name="desiredLocation" value={form.desiredLocation || ''} onChange={setForm} maxLength={150} />
          <Field data-profile-field="desiredSalary" label="Mức lương mong muốn (đồng/tháng)" name="desiredSalary" type="number" min="0" value={form.desiredSalary ?? ''} onChange={setForm} />
          <Field as="select" label="Loại hình" name="desiredEmploymentType" value={form.desiredEmploymentType || ''} onChange={setForm}>
            <option value="">Chưa chọn</option>
            {Object.entries(employmentTypeLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </Field>
          <section className="job-search-card profile-form-wide">
            <div>
              <h3 id="profile-visibility-label">Cho phép nhà tuyển dụng tìm thấy hồ sơ</h3>
              <div id="profile-visibility-hint">
                <p>Khi bật, nhà tuyển dụng đủ điều kiện có thể tìm và xem thông tin nghề nghiệp trong hồ sơ của bạn. Thông tin liên hệ và CV chỉ được chia sẻ khi đáp ứng điều kiện tương ứng.</p>
                <p>Bạn có thể tắt quyền tìm kiếm bất cứ lúc nào. Thay đổi có hiệu lực sau khi lưu.</p>
                <p>Tránh nhập số điện thoại, email hoặc địa chỉ nhà vào phần giới thiệu và mô tả kinh nghiệm.</p>
              </div>
            </div>
            <label className="profile-checkbox">
              <input name="isSearchable" type="checkbox" aria-labelledby="profile-visibility-label" aria-describedby="profile-visibility-hint" checked={Boolean(form.isSearchable)} onChange={(event) => setForm({ ...form, isSearchable: event.target.checked })} />
              <span aria-hidden="true">{form.isSearchable ? 'Đang bật' : 'Đang tắt'}</span>
            </label>
          </section>
          <div className="profile-form-actions"><Button type="button" variant="outline" disabled={savingProfile} onClick={cancelProfileEdit}>Hủy</Button><Button type="submit"  disabled={savingProfile}>{savingProfile ? 'Đang lưu...' : 'Lưu thay đổi'}</Button></div>
        </form> : <dl className="profile-summary">
          <SummaryValue label="Vị trí mong muốn" value={profile.desiredPosition} />
          <SummaryValue label="Địa điểm mong muốn" value={profile.desiredLocation} />
          <SummaryValue label="Mức lương mong muốn" value={profile.desiredSalary != null && profile.desiredSalary !== '' ? `${Number(profile.desiredSalary).toLocaleString('vi-VN')} đồng/tháng` : null} />
          <SummaryValue label="Loại hình" value={employmentTypeLabels[profile.desiredEmploymentType]} />
          <SummaryValue label="Hiển thị với nhà tuyển dụng" value={profile.isSearchable ? 'Đang bật' : 'Đang tắt'} wide />
        </dl>}
      </>}
      {['education', 'experience', 'projects'].includes(tab) && <div data-profile-field={tab}><ResourceSection tab={tab} profile={profile} form={resourceForm} setForm={setResourceForm} save={saveResource} remove={removeResource} edit={editResource} editing={editingResource} cancelEdit={cancelResourceEdit} saving={savingResource} errors={errors} /></div>}
      {tab === 'skills' && <form data-profile-field="skills" aria-labelledby="profile-skills-heading" onSubmit={(event) => { event.preventDefault(); void saveSkills() }}>
        <div className="profile-section-heading">
          <div><h2 id="profile-skills-heading">Kỹ năng</h2><p id="profile-skills-hint">Thêm kỹ năng nổi bật. Lưu ít nhất một kỹ năng để hoàn thành mục này.</p></div>
          <div className="profile-skill-count" role="status">Đã chọn {selectedSkills.length} kỹ năng</div>
        </div>
        <SkillInput id="profile-skill-search" catalog={skills} selected={selectedSkills} disabled={savingSkills}
          onAdd={(skill) => setSkillDraft([...selectedSkills, skill])} />
        {selectedSkills.length > 0 && <ul className="profile-skill-tags" aria-label="Kỹ năng đã chọn">
          {selectedSkills.map((skill) => <li className="profile-skill-tag" key={skill.id ?? skill.name}>
            <span>{skill.name}</span>
            <Button type="button" variant="secondary" aria-label={`Xóa kỹ năng ${skill.name}`} disabled={savingSkills}
              onClick={() => setSkillDraft(selectedSkills.filter((item) => item !== skill))}>×</Button>
          </li>)}
        </ul>}
        <div className="form-actions">
          <Button type="submit" disabled={!skillDraft || savingSkills}>
            {savingSkills ? 'Đang lưu…' : 'Lưu kỹ năng'}
          </Button>
          {skillDraft && <Button type="button" variant="outline" disabled={savingSkills} onClick={() => setSkillDraft(null)}>Hủy thay đổi</Button>}
        </div>
      </form>}
      {tab === 'resumes' && <div data-profile-field="resumes"><CvBuilderEntry />
        <ResumeLibrary key={session.context.generation} state={resumeState} resumeTarget={resumeTarget}
          onStateChange={state => {
            const params = new URLSearchParams(searchParams)
            params.set('tab', 'resumes')
            params.delete('resumeId')
            if (state === 'ARCHIVED') params.set('resumeState', state)
            else params.delete('resumeState')
            setSearchParams(params, { replace: true })
          }} onMutation={load} />
      </div>}
        </section>
      </div>
    </div>
  </main></AppShell>
}

function SummaryValue({ label, value, wide }) {
  const missing = value == null || value === ''
  return <div className={wide ? 'profile-summary-wide' : undefined}>
    <dt>{label}</dt>
    <dd className={missing ? 'profile-value-missing' : undefined}>{missing ? 'Chưa cập nhật' : value}</dd>
  </div>
}

function Field({ name, onChange, ...props }) {
  return <Input {...props} name={name} onChange={(event) => {
    const { value } = event.target
    onChange((current) => ({ ...current, [name]: value }))
  }} />
}

function ResourceSection({ tab, profile, form, setForm, save, remove, edit, editing, cancelEdit, saving, errors }) {
  const resource = tab === 'projects' ? 'projects' : `${tab}s`
  const items = profile[resource] || []
  const labels = { education: ['Trường học', 'school'], experience: ['Công ty', 'company'], projects: ['Tên dự án', 'name'] }
  const [label, field] = labels[tab]
  const isEditing = editing?.resource === resource
  return <div>
    <div className="profile-section-heading"><h2>{tabs.find(([id]) => id === tab)[1]}</h2></div>
    {items.map((item) => <article className="resource-item" key={item.id}>
      <strong>{item[field]}</strong>
      <p>{item.major || item.title || item.description}</p>
      <div className="resource-actions">
        <Button variant="secondary" className="ui-button-compact" onClick={() => edit(resource, item)}>Sửa</Button>
        <Button variant="danger-soft" className="ui-button-compact" onClick={() => remove(resource, item.id)}>Xóa</Button>
      </div>
    </article>)}
    <div className="resource-form">
      <h3 className="profile-form-wide">{isEditing ? 'Chỉnh sửa thông tin' : 'Thêm thông tin mới'}</h3>
      <Field label={label} name={field} value={form[field] || ''} onChange={setForm} error={errors[field]} maxLength={255} />
      {tab === 'experience' && <>
        <Field label="Chức danh" name="title" value={form.title || ''} onChange={setForm} error={errors.title} maxLength={180} />
        <Field className="profile-form-wide" as="textarea" label="Mô tả công việc" name="description" value={form.description || ''} onChange={setForm} maxLength={10000} />
      </>}
      {tab === 'education' && <>
        <Field label="Chuyên ngành" name="major" value={form.major || ''} onChange={setForm} maxLength={180} />
        <Field label="Bằng cấp" name="degree" value={form.degree || ''} onChange={setForm} maxLength={100} />
      </>}
      {tab === 'projects' && <>
        <Field label="Liên kết dự án" name="link" type="url" value={form.link || ''} onChange={setForm} error={errors.link} maxLength={500} />
        <Field className="profile-form-wide" as="textarea" label="Mô tả" name="description" value={form.description || ''} onChange={setForm} maxLength={10000} />
      </>}
      <div className="profile-form-actions profile-form-wide">
        {isEditing && <Button type="button" variant="outline" onClick={() => cancelEdit(resource)}>Hủy chỉnh sửa</Button>}
        <Button type="button" disabled={saving} onClick={() => save(resource, tab === 'experience' ? [field, 'title'] : [field])}>
          {saving ? 'Đang lưu...' : isEditing ? 'Lưu thay đổi' : 'Thêm mới'}
        </Button>
      </div>
    </div>
  </div>
}

