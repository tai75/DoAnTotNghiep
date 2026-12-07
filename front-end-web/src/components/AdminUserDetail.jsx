import { useEffect, useRef } from 'react'
import { Avatar, Badge, Button, Modal } from './ui'
import { formatAdminTimestamp } from '../utils/adminAuditDisplay'
import './admin-user.css'

const roles = { ADMIN: 'Quản trị viên', CANDIDATE: 'Người tìm việc', RECRUITER: 'Nhà tuyển dụng' }
const statuses = {
  ACTIVE: ['Đang hoạt động', 'success'],
  INACTIVE: ['Chưa kích hoạt', 'default'],
  BANNED: ['Đã khóa', 'danger'],
}

function fieldText(value) {
  if (value === undefined) return 'Không có dữ liệu'
  return value === null || value === '' ? 'Chưa cập nhật' : String(value)
}

export function UserRoleBadge({ role }) {
  return <Badge tone={role === 'ADMIN' ? 'primary' : 'default'}>{roles[role] || 'Chưa cập nhật'}</Badge>
}

export function UserStatusBadge({ status }) {
  const [label, tone] = statuses[status] || ['Chưa cập nhật', 'default']
  return <Badge tone={tone}>{label}</Badge>
}

export function AdminUserDetail({ user, trigger, onClose }) {
  const name = user.fullName || `Tài khoản #${user.id}`
  const createdAt = user.createdAt == null ? user.createdAt : formatAdminTimestamp(user.createdAt)
  return <Modal open title={name} className="admin-user-detail" onClose={onClose}
    closeLabel="Đóng chi tiết tài khoản" returnFocusTo={trigger} cycleTab>
    <div className="admin-user-badges">
      <Avatar name={user.fullName || ''} aria-hidden="true" />
      <UserRoleBadge role={user.role} />
      <UserStatusBadge status={user.status} />
    </div>
    <dl className="admin-user-facts">
      <div><dt>Email</dt><dd>{fieldText(user.email)}</dd></div>
      <div><dt>Số điện thoại</dt><dd>{fieldText(user.phone)}</dd></div>
      <div><dt>ID tài khoản</dt><dd>{fieldText(user.id)}</dd></div>
      <div><dt>Ngày tạo</dt><dd>{fieldText(createdAt)}</dd></div>
    </dl>
    <div className="admin-modal-actions">
      <Button variant="outline" onClick={onClose}>Đóng</Button>
    </div>
  </Modal>
}

export function AdminUserStatusModal({ action, saving, error, onClose, onSubmit }) {
  const user = action.item
  const locking = action.targetStatus === 'BANNED'
  const title = locking ? 'Khóa tài khoản' : 'Mở khóa tài khoản'
  const cancelRef = useRef(null)

  useEffect(() => { cancelRef.current?.focus() }, [])

  return <Modal open title={title} className="admin-user-confirmation" onClose={onClose}
    closeLabel="Đóng xác nhận" dismissOnBackdrop={false} returnFocusTo={action.trigger} cycleTab>
    <form className="admin-action-form" onSubmit={onSubmit} aria-busy={saving}>
      <div className="admin-user-target">
        <strong>{user.fullName || `Tài khoản #${user.id}`}</strong>
        <span>{fieldText(user.email)}</span>
        <div><UserRoleBadge role={user.role} /><span>ID #{user.id}</span></div>
      </div>
      {locking
        ? <p className="admin-user-lock-notice">Tài khoản sẽ không thể đăng nhập. Các phiên đăng nhập hiện tại sẽ bị thu hồi.</p>
        : <p>Tài khoản có thể đăng nhập lại. Người dùng cần đăng nhập lại để tạo phiên mới.</p>}
      {error && <p className="admin-alert" role="alert">{error} Bạn có thể thử lại hoặc hủy.</p>}
      <div className="admin-modal-actions">
        <Button ref={cancelRef} variant="outline" onClick={onClose} disabled={saving}>Hủy</Button>
        <Button type="submit" variant={locking ? 'danger' : 'primary'} disabled={saving}>
          {saving ? 'Đang lưu...' : error ? 'Thử lại' : locking ? 'Xác nhận khóa' : 'Xác nhận mở khóa'}
        </Button>
      </div>
    </form>
  </Modal>
}
