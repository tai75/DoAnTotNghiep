const decimal = /^\d+(?:\.\d+)?$/
const numberFormat = new Intl.NumberFormat('vi-VN')

export function toBusinessNumber(value) {
  if (typeof value === 'string' && decimal.test(value.trim())) value = Number(value)
  if (!Number.isFinite(value) || value < 0) return null
  return value === 0 ? 0 : value
}

export function formatCompanySize(value) {
  const count = toBusinessNumber(value)
  return Number.isInteger(count) ? `${numberFormat.format(count)} nhân sự` : 'Chưa cập nhật'
}
