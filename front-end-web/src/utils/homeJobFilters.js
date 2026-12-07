import { jobExperienceOptions } from './jobExperience.js'

export const HOME_JOB_FILTER_TYPES = [
  { value: 'location', label: 'Địa điểm' },
  { value: 'salary', label: 'Mức lương' },
  { value: 'experience', label: 'Kinh nghiệm' },
  { value: 'category', label: 'Ngành nghề' }
]

export const HOME_JOB_FILTER_ALL = 'all'

const provinces = [
  'An Giang', 'Bắc Ninh', 'Cà Mau', 'Cần Thơ', 'Cao Bằng',
  'Đà Nẵng', 'Đắk Lắk', 'Điện Biên', 'Đồng Nai', 'Đồng Tháp',
  'Gia Lai', 'Hà Nội', 'Hà Tĩnh', 'Hải Phòng', 'Huế',
  'Hưng Yên', 'Khánh Hòa', 'Lai Châu', 'Lâm Đồng', 'Lạng Sơn',
  'Lào Cai', 'Nghệ An', 'Ninh Bình', 'Phú Thọ', 'Quảng Ngãi',
  'Quảng Ninh', 'Quảng Trị', 'Sơn La', 'Tây Ninh', 'Thái Nguyên',
  'Thanh Hóa', 'TP. Hồ Chí Minh', 'Tuyên Quang', 'Vĩnh Long',
]

function uniqueOptions(options) {
  const unique = new Map()
  options.forEach((option) => {
    if (option && !unique.has(option.value)) unique.set(option.value, option)
  })
  return [...unique.values()].sort((left, right) => left.label.localeCompare(right.label, 'vi'))
}

function compactMoney(value) {
  const amount = Number(value)
  if (Number.isFinite(amount) && amount % 1_000_000 === 0) return `${amount / 1_000_000} triệu`
  return `${amount.toLocaleString('vi-VN')} đ`
}

function salaryOption(job) {
  const minimum = job.minSalary ?? null
  const maximum = job.maxSalary ?? null
  if (minimum === null && maximum === null) {
    return { value: 'negotiable', label: 'Thỏa thuận' }
  }
  const value = `${minimum ?? ''}:${maximum ?? ''}`
  if (minimum !== null && maximum !== null) {
    return { value, label: `${compactMoney(minimum)} – ${compactMoney(maximum)}` }
  }
  if (minimum !== null) return { value, label: `Từ ${compactMoney(minimum)}` }
  return { value, label: `Đến ${compactMoney(maximum)}` }
}

export function buildHomeJobFilterOptions(jobs) {
  return {
    location: uniqueOptions(provinces.map((name) => ({ value: name, label: name }))),
    salary: uniqueOptions(jobs.map(salaryOption)),
    experience: jobExperienceOptions,
    industry: uniqueOptions(jobs.map((job) => {
      const industry = job.company?.industry?.trim()
      return industry ? { value: industry, label: industry } : null
    }))
  }
}

export function filterHomeJobs(jobs, type, value) {
  if (!value || value === HOME_JOB_FILTER_ALL) return jobs
  if (type === 'salary') return jobs.filter((job) => salaryOption(job).value === value)
  if (type === 'industry') return jobs.filter((job) => job.company?.industry?.trim() === value)
  return jobs
}
