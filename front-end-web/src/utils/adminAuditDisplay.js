const actions = new Map([
  ['USER_STATUS_UPDATED', 'Đổi trạng thái tài khoản'],
  ['JOB_MODERATION_UPDATED', 'Kiểm duyệt tin tuyển dụng'],
  ['COMPANY_STATUS_UPDATED', 'Đổi trạng thái doanh nghiệp'],
  ['REPORT_STATUS_UPDATED', 'Xử lý báo cáo'],
  ['COMPANY_REVIEW_MODERATION_UPDATED', 'Kiểm duyệt đánh giá'],
  ['COMPANY_VERIFICATION_SUBMITTED', 'Gửi yêu cầu xác minh doanh nghiệp'],
  ['COMPANY_VERIFICATION_APPROVED', 'Duyệt yêu cầu xác minh doanh nghiệp'],
  ['COMPANY_VERIFICATION_REJECTED', 'Từ chối yêu cầu xác minh doanh nghiệp'],
  ['APPLICATION_STATUS_UPDATED', 'Đổi trạng thái hồ sơ ứng tuyển'],
  ['AI_PERMIT_TIMED_OUT_UNCONFIRMED', 'Lượt gửi AI quá thời gian chờ xác nhận'],
  ['AI_PERMIT_ORPHANED_UNCONFIRMED', 'Lượt gửi AI mất theo dõi, chờ xác nhận'],
  ['AI_PERMIT_RECOVERED_CANCELLED', 'Hủy lượt gửi AI chưa bắt đầu khi khôi phục'],
  ['AI_PERMIT_ORPHANED', 'Lượt gửi AI mất theo dõi khi khôi phục'],
  ['AI_PERMIT_MANUAL_RECONCILIATION', 'Đối soát thủ công lượt gửi AI'],
])

const entities = new Map([
  ['User', 'Tài khoản'],
  ['Job', 'Tin tuyển dụng'],
  ['Company', 'Doanh nghiệp'],
  ['Report', 'Báo cáo'],
  ['CompanyReview', 'Đánh giá doanh nghiệp'],
  ['CompanyVerificationRequest', 'Yêu cầu xác minh doanh nghiệp'],
  ['Application', 'Hồ sơ ứng tuyển'],
  ['AiTransmissionPermit', 'Quyền gửi dữ liệu AI'],
])

const dayFormat = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit', month: '2-digit', year: 'numeric',
})
const timeFormat = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

export function formatAdminTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return `${dayFormat.format(date)} · ${timeFormat.format(date)}`
}

export function auditActionLabel(code) {
  return actions.get(code) ?? 'Mã sự kiện chưa được chuẩn hóa'
}

export function auditEntityLabel(code) {
  return entities.get(code) ?? (code || 'Chưa ghi nhận loại đối tượng')
}
