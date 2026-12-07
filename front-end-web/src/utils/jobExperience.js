export const jobExperienceOptions = [
  { value: 'none', label: 'Không yêu cầu kinh nghiệm' },
  { value: 'under_1', label: 'Dưới 1 năm' },
  { value: 'one_to_under_three', label: 'Từ 1 đến dưới 3 năm' },
  { value: 'three_to_under_five', label: 'Từ 3 đến dưới 5 năm' },
  { value: 'five_plus', label: 'Từ 5 năm trở lên' },
  { value: 'unspecified', label: 'Chưa khai báo' }
]

export const jobExperienceLabels = Object.fromEntries(jobExperienceOptions.map(({ value, label }) => [value, label]))

function validYears(value) {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= 999.9 && Math.round(value * 10) / 10 === value
}

const yearsFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 })

export function formatJobExperience(value) {
  if (value === null) return jobExperienceLabels.unspecified
  const years = typeof value === 'string' && /^\d{1,3}(?:\.\d)?$/.test(value) ? Number(value) : value
  if (!validYears(years)) return 'Chưa có thông tin'
  return years === 0 ? jobExperienceLabels.none : 'Tối thiểu ' + yearsFormat.format(years) + ' năm'
}

export function parseJobExperienceInput(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return validYears(value) ? value : undefined
  if (typeof value !== 'string') return undefined
  const input = value.trim()
  if (!input) return null
  return /^\d{1,3}(?:[.,]\d)?$/.test(input) ? Number(input.replace(',', '.')) : undefined
}
