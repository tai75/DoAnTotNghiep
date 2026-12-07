import { interviewTimeFormatter } from './interviewTime.js'

export const interviewStatusLabels = Object.freeze({ PENDING_RESPONSE: 'Chờ phản hồi', CONFIRMED: 'Đã xác nhận', RESCHEDULE_REQUESTED: 'Đã đề xuất đổi lịch', DECLINED: 'Đã từ chối', CANCELLED: 'Đã hủy', COMPLETED: 'Đã hoàn thành' })
export const finalInterviewStatuses = new Set(['DECLINED', 'CANCELLED', 'COMPLETED'])

export function displayInterviewTime(value, zone) {
  if (!interviewTimeFormatter(zone)) return 'Không xác định giờ địa phương'
  const date = new Date(value)
  const options = { timeZone: zone }
  const time = date.toLocaleTimeString('vi-VN', { ...options, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const day = date.toLocaleDateString('vi-VN', { ...options, day: '2-digit', month: '2-digit', year: 'numeric' })
  return `${time} · ${day}`
}

export function displayInterviewTimezone(zone) {
  if (!interviewTimeFormatter(zone)) return 'Không xác định'
  return ['Asia/Ho_Chi_Minh', 'Asia/Saigon'].includes(zone) ? 'Việt Nam (UTC+7)' : zone
}

export function isSafeMeetingUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}
