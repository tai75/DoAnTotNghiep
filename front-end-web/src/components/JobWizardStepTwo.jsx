import SkillInput from './SkillInput'
import { Button, Input } from './ui'
import { formatSalaryHint } from '../utils/jobWizardFields'
import { formatJobExperience, parseJobExperienceInput } from '../utils/jobExperience'
import { formatJobCategory } from '../hooks/useJobCategories'

const numberFields = [
  { key: 'minSalary', label: 'Lương tối thiểu', unit: 'VNĐ', max: '9999999999999.99', step: '0.01' },
  { key: 'maxSalary', label: 'Lương tối đa', unit: 'VNĐ', max: '9999999999999.99', step: '0.01' }
]

export default function JobWizardStepTwo({ form, skills, selected, skillsBusy, errors, onChange, onBlur, onSkillChange, catalog, selectedCategory, canClearCategory }) {
  const years = parseJobExperienceInput(form.requiredYearsExperience)

  return <div className="wizard-panel">
    <div className="form-grid">
      {numberFields.map(({ key, label, unit, max, step }) => <div className="job-number-field" key={key}>
        <label htmlFor={`job-${key}`}>{label} ({unit})</label>
        <input id={`job-${key}`} name={key} type="number" inputMode="decimal" min="0" max={max} step={step} value={form[key]} onChange={(event) => onChange(key, event.target.value)} onBlur={onBlur} aria-invalid={Boolean(errors[key])} aria-describedby={`job-${key}-hint${errors[key] ? ` job-${key}-error` : ''}`} />
        <small id={`job-${key}-hint`}>{formatSalaryHint(form[key]) || 'Nhập số tiền bằng VNĐ.'}</small>
        {errors[key] && <small id={`job-${key}-error`} className="job-field-error">{errors[key]}</small>}
      </div>)}
      <div className="job-number-field">
        <label htmlFor="job-requiredYearsExperience">Kinh nghiệm yêu cầu (năm)</label>
        <input id="job-requiredYearsExperience" name="requiredYearsExperience" type="text" inputMode="decimal"
          value={form.requiredYearsExperience} onChange={(event) => onChange('requiredYearsExperience', event.target.value)} onBlur={onBlur}
          aria-invalid={Boolean(errors.requiredYearsExperience)}
          aria-describedby={errors.requiredYearsExperience ? 'job-experience-hint job-experience-error' : 'job-experience-hint'} />
        <small id="job-experience-hint">Nhập 0 nếu không yêu cầu kinh nghiệm. Để trống nếu chưa khai báo.</small>
        {years === undefined && !errors.requiredYearsExperience && <small>{formatJobExperience(years)}. Có thể nhập lại hoặc xóa để cập nhật.</small>}
        {errors.requiredYearsExperience && <small id="job-experience-error" className="job-field-error">{errors.requiredYearsExperience}</small>}
      </div>
      <div className="job-number-field">
        <Input as="select" id="job-category" name="jobCategoryId" label="Ngành nghề" error={errors.jobCategoryId}
          value={form.jobCategoryId ?? ''} onChange={event => onChange('jobCategoryId', event.target.value ? Number(event.target.value) : null)}
          hint="Chọn theo công việc chính của vị trí. Cần chọn trước khi gửi duyệt.">
          <option value="" disabled={!canClearCategory}>Chọn ngành nghề</option>
          {form.jobCategoryId != null && !catalog.items.some(item => item.id === form.jobCategoryId) &&
            <option value={form.jobCategoryId} disabled>{formatJobCategory(selectedCategory, 'Ngành nghề đã lưu')}</option>}
          {catalog.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Input>
        {catalog.loading && <small role="status">Đang tải danh mục…</small>}
        {catalog.error && <Button type="button" variant="outline" onClick={catalog.retry}>Tải lại danh mục</Button>}
        {!catalog.loading && !catalog.error && !catalog.items.length && <small role="status">Danh mục ngành nghề đang trống.</small>}
      </div>
    </div>
    <fieldset className="job-skill-fieldset">
      <legend>Hồ sơ ứng tuyển</legend>
      <label htmlFor="job-requires-cv">
        <input id="job-requires-cv" name="requiresCv" type="checkbox" checked={form.requiresCv !== false} aria-describedby="job-requires-cv-help" onChange={(event) => onChange('requiresCv', event.target.checked)} />
        {' '}Yêu cầu nộp CV
      </label>
      <small id="job-requires-cv-help">Bỏ chọn nếu có thể ứng tuyển mà không cần đính kèm CV.</small>
    </fieldset>
    <fieldset className="job-skill-fieldset">
      <legend>Kỹ năng</legend>
      <SkillInput id="job-skill-search" catalog={skills} selected={selected} disabled={skillsBusy} suggestionText={form.title}
        onAdd={(skill) => onSkillChange(skill.id ?? skill.name, 'required')} />
      <small>Kỹ năng mới được thêm vào danh mục khi bạn lưu tin hoặc gửi duyệt.</small>
      {selected.length > 0 && <div className="job-selected-skills" aria-label="Kỹ năng đã chọn">{selected.map((skill) => {
        const key = skill.id ?? skill.name
        return <div className="job-selected-skill" key={key}>
          <strong>{skill.name}</strong>
          <select aria-label={`Mức độ yêu cầu của ${skill.name}`} disabled={skillsBusy}
            value={form.requiredSkillIds.includes(key) ? 'required' : 'preferred'}
            onChange={(event) => onSkillChange(key, event.target.value)}>
            <option value="required">Bắt buộc</option><option value="preferred">Bổ sung</option>
          </select>
          <Button type="button" variant="secondary" aria-label={`Xóa kỹ năng ${skill.name}`} disabled={skillsBusy}
            onClick={() => onSkillChange(key, 'remove')}>Xóa</Button>
        </div>
      })}</div>}
    </fieldset>
  </div>
}
