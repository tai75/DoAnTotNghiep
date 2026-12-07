'use strict';

const problems = {
  INVALID_REQUEST: [400, 'Dữ liệu đầu vào không hợp lệ.'],
  OPERATION_KEY_INVALID: [400, 'Mã thao tác không hợp lệ.'],
  UNAUTHENTICATED: [401, 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'],
  ROLE_FORBIDDEN: [403, 'Bạn không có quyền thực hiện thao tác này.'],
  RESOURCE_NOT_FOUND: [404, 'Không tìm thấy dữ liệu.'],
  REVISION_CONFLICT: [409, 'Bản nháp vừa thay đổi. Vui lòng tải bản đã lưu.'],
  REVISION_LIMIT: [409, 'Bản nháp đã đạt giới hạn phiên bản. Bạn có thể tạo bản sao.'],
  DRAFT_QUOTA_EXCEEDED: [409, 'Bạn đã đạt giới hạn bản nháp.'],
  RESUME_QUOTA_EXCEEDED: [409, 'Bạn đã lưu tối đa 10 CV.'],
  OPERATION_CONFLICT: [409, 'Mã thao tác đã được dùng với dữ liệu khác.'],
  CONCURRENT_UPDATE: [409, 'Dữ liệu đang thay đổi. Vui lòng thử lại cùng mã thao tác.'],
  PROFILE_PREVIEW_STALE: [409, 'Hồ sơ đã thay đổi hoặc bản xem trước không hợp lệ. Vui lòng xem lại.'],
  OPERATION_EXPIRED: [410, 'Mã thao tác đã hết hạn.'],
  PROFILE_PREVIEW_EXPIRED: [410, 'Bản xem trước đã hết hạn. Vui lòng xem lại.'],
  RESUME_GONE: [410, 'CV đã được xóa khỏi kho.'],
  ARTIFACT_EXPIRED: [410, 'Tệp PDF đã hết hạn.'],
  ARTIFACT_CANCELLED: [410, 'Yêu cầu xuất PDF đã bị hủy.'],
  ARTIFACT_NOT_READY: [409, 'Tệp PDF chưa sẵn sàng.'],
  CANNOT_CANCEL: [409, 'Không thể hủy yêu cầu xuất PDF ở trạng thái hiện tại.'],
  DOCUMENT_TOO_LARGE: [413, 'Dữ liệu CV vượt giới hạn. Hãy giảm nội dung hoặc chọn ít nhóm hơn.'],
  PDF_TOO_LARGE: [413, 'Tệp PDF vượt giới hạn dung lượng.'],
  PDF_PAGE_LIMIT: [422, 'CV vượt giới hạn số trang PDF.'],
  DOCUMENT_INVALID: [422, 'Nội dung bản nháp không hợp lệ.'],
  EXPORT_INVALID: [422, 'CV chưa đủ điều kiện xuất.'],
  SCHEMA_VERSION_UNSUPPORTED: [422, 'Phiên bản tài liệu chưa được hỗ trợ.'],
  PRECONDITION_REQUIRED: [428, 'Cần gửi phiên bản bản nháp để xóa.'],
  RATE_LIMITED: [429, 'Bạn đã đạt giới hạn thao tác. Vui lòng thử lại sau.'],
  RESOURCE_QUEUE_FULL: [429, 'Hàng đợi xuất PDF đang đầy. Vui lòng thử lại sau.'],
  RENDERER_UNAVAILABLE: [503, 'Tạm thời không thể tạo PDF.'],
  STORAGE_UNAVAILABLE: [503, 'Tạm thời không thể truy cập kho PDF.'],
  ARTIFACT_MISSING: [503, 'Tệp PDF không còn sẵn có. Vui lòng xuất lại.'],
  ARTIFACT_INTEGRITY_FAILURE: [503, 'Không thể xác thực tệp PDF. Vui lòng xuất lại.'],
  RENDER_TIMEOUT: [504, 'Quá thời gian tạo PDF.'],
  MUTATION_OUTCOME_UNKNOWN: [503, 'Chưa thể xác nhận thao tác. Hãy thử lại với cùng mã thao tác.'],
  SERVICE_UNAVAILABLE: [503, 'Tạm thời không thể xử lý yêu cầu.']
};

class BuilderError extends Error {
  constructor(code, details, status, retryAfter) {
    super(problems[code][1]);
    this.code = code;
    this.details = details;
    this.status = status || problems[code][0];
    this.retryAfter = retryAfter;
  }
}

function errorResponse(error, req, res, next) {
  if (res.headersSent) return next(error);
  res.set('Cache-Control', 'private, no-store');
  const status = error.statusCode || error.status;
  const fromMiddleware = { 400: 'INVALID_REQUEST', 401: 'UNAUTHENTICATED', 403: 'ROLE_FORBIDDEN' };
  const safe = error instanceof BuilderError ? error : new BuilderError(fromMiddleware[status] || 'SERVICE_UNAVAILABLE');
  if (safe.retryAfter) res.set('Retry-After', String(safe.retryAfter));
  return res.status(safe.status).json({ success: false, message: safe.message, details: { code: safe.code, ...safe.details } });
}

module.exports = { BuilderError, errorResponse };
