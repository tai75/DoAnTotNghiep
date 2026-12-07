const indexable = description => ({ description, indexable: true })
const noindex = description => ({ description, indexable: false })
const metadata = {
  home: indexable(),
  jobs: indexable('Tìm kiếm và lọc các việc làm đang tuyển trên Job Connect.'),
  job: noindex('Xem thông tin tuyển dụng và yêu cầu công việc trên Job Connect.'),
  companies: indexable('Khám phá doanh nghiệp đang tuyển dụng và các vị trí công khai trên Job Connect.'),
  company: noindex('Khám phá hồ sơ doanh nghiệp và việc làm đang tuyển trên Job Connect.'),
  login: noindex('Đăng nhập Job Connect để quản lý hồ sơ và hoạt động tuyển dụng.'),
  register: noindex('Tạo tài khoản người tìm việc hoặc nhà tuyển dụng trên Job Connect.'),
  googleOnboarding: noindex('Thiết lập tài khoản Job Connect bằng Google.'),
  forgotPassword: noindex('Nhận hướng dẫn khôi phục tài khoản Job Connect.'),
  resetPassword: noindex('Tạo mật khẩu mới cho tài khoản Job Connect.'),
  profile: noindex('Quản lý hồ sơ tìm việc và CV trên Job Connect.'),
  cvBuilder: noindex('Tạo và quản lý CV trên Job Connect.'),
  myJobs: noindex('Quản lý việc làm đã lưu và hồ sơ đã gửi trên Job Connect.'),
  recommendations: noindex('Xem gợi ý việc làm phù hợp trên Job Connect.'),
  alerts: noindex('Quản lý thông báo việc làm trên Job Connect.'),
  invitations: noindex('Quản lý lời mời tuyển dụng trên Job Connect.'),
  interviews: noindex('Xem và quản lý lịch phỏng vấn trên Job Connect.'),
  messages: noindex('Xem tin nhắn tuyển dụng trên Job Connect.'),
  settings: noindex('Quản lý thông tin cá nhân và bảo mật tài khoản Job Connect.'),
  recruiter: noindex('Quản lý tin tuyển dụng và hồ sơ ứng tuyển trên Job Connect.'),
  recruiterTalent: noindex('Tìm kiếm hồ sơ phù hợp cho nhu cầu tuyển dụng trên Job Connect.'),
  recruiterInterviews: noindex('Quản lý lịch phỏng vấn tuyển dụng trên Job Connect.'),
  admin: noindex('Khu vực quản trị Job Connect.'),
  notFound: noindex('Trang bạn yêu cầu không tồn tại hoặc đã được di chuyển.'),
  error: noindex('Không thể tải trang Job Connect.'),
}

const reportableRoutes = new Set(['job', 'company', 'jobs', 'companies'])

export function resolveRouteMetadata(group, routeIndexable, renderError = false) {
  if (renderError) return metadata.error
  const route = Object.hasOwn(metadata, group) ? metadata[group] : metadata.notFound
  return reportableRoutes.has(group) && typeof routeIndexable === 'boolean'
    ? { ...route, indexable: routeIndexable }
    : route
}
