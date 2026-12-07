export function formatAccountDate(value) {
  if (typeof value !== 'string' || !value.trim()) return 'Chưa có thông tin'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Chưa có thông tin'
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(date)
}
