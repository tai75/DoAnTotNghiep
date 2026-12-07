import { parseJobExperienceInput } from './jobExperience.js'

const salaryPattern = /^\d+(?:\.\d{1,2})?$/
const maxSalary = 9_999_999_999_999.99

export function formatSalaryHint(value) {
  if (value === '' || value === null || value === undefined) return ''
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? `${amount.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} VNĐ` : ''
}

export function validateJobStepTwo(values, confirmedExperience) {
  const errors = {}
  for (const [key, label] of [['minSalary', 'Lương tối thiểu'], ['maxSalary', 'Lương tối đa']]) {
    const raw = String(values[key] ?? '')
    if (raw && (!salaryPattern.test(raw) || Number(raw) > maxSalary)) {
      errors[key] = `${label} phải là số không âm, tối đa 2 chữ số thập phân.`
    }
  }
  const years = values.requiredYearsExperience
  if (parseJobExperienceInput(years) === undefined && years !== confirmedExperience) {
    errors.requiredYearsExperience = 'Nhập từ 0 đến 999,9 năm, tối đa một chữ số thập phân.'
  }
  if (!errors.minSalary && !errors.maxSalary && values.minSalary !== '' && values.minSalary != null
    && values.maxSalary !== '' && values.maxSalary != null && Number(values.minSalary) > Number(values.maxSalary)) {
    errors.maxSalary = 'Lương tối đa phải lớn hơn hoặc bằng lương tối thiểu.'
  }
  return errors
}
