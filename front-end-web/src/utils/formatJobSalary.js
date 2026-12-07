import { toBusinessNumber } from './formatBusinessNumber.js'

const moneyFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })
const money = value => `${moneyFormat.format(value)} đ`

export default function formatSalary({ minSalary, maxSalary }, { showBounds = false, separator = ' - ' } = {}) {
  const min = toBusinessNumber(minSalary)
  const max = toBusinessNumber(maxSalary)
  if (min === null && max === null) return 'Thỏa thuận'
  if (min !== null && max !== null) return money(min) + separator + money(max)
  if (!showBounds) return money(min ?? max)
  return min === null ? 'Đến ' + money(max) : 'Từ ' + money(min)
}
