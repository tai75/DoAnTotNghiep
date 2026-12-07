import VerificationLicenseDownload from '../components/VerificationLicenseDownload'
import { Button, Modal } from '../components/ui'
import { adminApi } from '../services/api'
import { formatAdminTimestamp } from '../utils/adminAuditDisplay'
import './admin-verification.css'

function RequestDate({ value }) {
  const timestamp = formatAdminTimestamp(value)
  return timestamp ? <time dateTime={value}>{timestamp}</time> : null
}

function Facts({ fields }) {
  return <dl className="admin-verification-facts">
    {fields.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{(typeof value === 'string' ? value.trim() || null : value) ?? 'Chưa cung cấp'}</dd>
    </div>)}
  </dl>
}

export default function AdminVerificationDetail({ request, trigger, kindLabel, status, companyStatus, companyVerificationStatus, incomplete, onClose, onAction }) {
  const { company, submittedBy, reviewedBy, devDemo } = request
  const pendingInitial = request.status === 'PENDING' && (request.kind ?? 'INITIAL') === 'INITIAL'
  const hasReview = request.reviewedAt || reviewedBy || request.rejectionReason || request.reviewNote
  const currentFields = [
    ['Tên doanh nghiệp', company?.name],
    ['Mã số thuế', company?.taxCode],
    ['Địa chỉ', company?.address],
    ['Trạng thái hoạt động', companyStatus],
    ['Trạng thái xác minh', companyVerificationStatus],
  ]
  const submittedFields = [
    ['Tên doanh nghiệp', request.companyName],
    ['Mã số thuế', request.taxCode],
    ['Địa chỉ', request.address],
  ]
  const submittedTitle = ['SUPPLEMENT', 'NAME_CHANGE'].includes(request.kind) ? 'Nội dung đề nghị' : 'Thông tin lúc gửi yêu cầu'

  return <Modal open title="Chi tiết yêu cầu xác minh" className="admin-verification-detail"
    onClose={onClose} returnFocusTo={trigger} dismissOnBackdrop={false} closeLabel="Đóng chi tiết yêu cầu">
    <div className="admin-verification-body" role="region" aria-label="Nội dung yêu cầu xác minh" tabIndex={0}>
      <div className="admin-verification-summary">
        <div>
          <h3>{company?.name || request.companyName}</h3>
          <p>{kindLabel} · Yêu cầu #{request.id}</p>
          {devDemo && <p>Hồ sơ DEV local · Kết quả duyệt chỉ phục vụ kiểm thử.</p>}
        </div>
        {status}
      </div>

      <section>
        <h3>Thông tin doanh nghiệp</h3>
        <div className="admin-verification-columns">
          <div className="admin-verification-panel">
            <h4>Thông tin hiện tại</h4>
            <Facts fields={currentFields} />
          </div>
          <div className="admin-verification-panel">
            <h4>{submittedTitle}</h4>
            <Facts fields={submittedFields} />
          </div>
        </div>
      </section>

      <div className="admin-verification-columns">
        <section className="admin-verification-panel">
          <h3>Người gửi</h3>
          <Facts fields={[
            ['Họ và tên', submittedBy?.fullName], ['Email', submittedBy?.email],
          ]} />
        </section>
        <section className="admin-verification-panel">
          <h3>Hồ sơ pháp lý</h3>
          {request.licenseFileName ? <div className="admin-verification-license">
            <p>{request.licenseFileName}</p>
            <VerificationLicenseDownload request={request} onDownload={adminApi.downloadVerificationLicense} />
          </div> : <Facts fields={[[ 'Giấy phép kinh doanh (PDF)', null ]]} />}
          {pendingInitial && <p>{incomplete
            ? 'Hồ sơ còn thiếu. Nếu đã kiểm tra bằng căn cứ khác, ghi rõ căn cứ khi phê duyệt.'
            : 'Đối chiếu giấy phép kinh doanh với thông tin doanh nghiệp trước khi phê duyệt.'}</p>}
        </section>
      </div>

      {(request.website || request.industry || request.description) && <section className="admin-verification-panel">
        <h3>Thông tin bổ sung trong hồ sơ</h3>
        <Facts fields={[
          ['Trang web', request.website], ['Ngành', request.industry], ['Giới thiệu', request.description],
        ]} />
      </section>}

      {(request.submittedAt || hasReview) && <section className="admin-verification-panel">
        <h3>Lịch sử yêu cầu</h3>
        <Facts fields={[
          ['Ngày gửi', request.submittedAt && <RequestDate key="submitted" value={request.submittedAt} />],
          ...(hasReview ? [
            ['Ngày xử lý', request.reviewedAt && <RequestDate key="reviewed" value={request.reviewedAt} />],
            ['Người xử lý', reviewedBy?.fullName],
            ...(request.rejectionReason ? [['Lý do từ chối', request.rejectionReason]] : []),
            ...(request.reviewNote ? [['Ghi chú xét duyệt', request.reviewNote]] : []),
          ] : []),
        ]} />
      </section>}
    </div>

    <footer className="admin-verification-footer">
      <Button variant="outline" onClick={onClose}>Đóng</Button>
      {request.status === 'PENDING' && <>
        <Button variant="danger-soft" onClick={event => onAction('verification', request, 'REJECTED', event.currentTarget)}>Từ chối</Button>
        <Button onClick={event => onAction('verification', request, 'APPROVED', event.currentTarget)}>Phê duyệt</Button>
      </>}
    </footer>
  </Modal>
}
