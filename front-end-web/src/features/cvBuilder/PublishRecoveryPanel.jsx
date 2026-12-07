import { Link } from 'react-router-dom'
import { Button } from '../../components/ui'
import { publishedResumePath } from '../../utils/resumeLibrary'

export default function PublishRecoveryPanel({ recovery }) {
  const { pointer, receipt, busy, unconfirmed, unavailable, check, acknowledge } = recovery
  if (!pointer) return unavailable ? <p className="cv-notice" role="status">
    Chưa thể lưu vào kho CV trong phiên này. Bạn vẫn có thể tải PDF.
  </p> : null

  const committed = receipt?.status === 'COMMITTED'
  const failed = receipt?.status === 'FAILED' && receipt.terminal === true
  const terminal = committed || failed
  let message = 'Đang đối soát lần lưu PDF…'
  if (committed) message = receipt.resumeDeleted ? 'CV đã được lưu, sau đó đã bị xóa khỏi kho.' :
    receipt.resumeLifecycle === 'ARCHIVED' ? 'CV đã lưu nằm trong mục Đã lưu trữ.' : 'CV đã được lưu vào kho.'
  else if (failed) message = 'Lần lưu trước đã kết thúc. Bạn có thể bắt đầu lần lưu mới.'
  else if (receipt?.status === 'PENDING') message = 'Lần lưu đang được xử lý. Hãy kiểm tra lại để biết kết quả.'
  else if (receipt?.status === 'FAILED') message = 'Lần lưu chưa hoàn tất. Hãy xử lý lần lưu này trước khi bắt đầu lần mới.'
  else if (receipt?.status === 'UNKNOWN') message = unconfirmed ? 'Chưa thể kết nối để đối soát lần lưu. Hãy kiểm tra lại.' :
    'Chưa xác định được kết quả lần lưu trước.'

  return <div className={'cv-notice' + (committed ? ' cv-success' : '')} aria-busy={Boolean(busy)}>
    <span role="status">{unavailable ? 'Chưa thể cập nhật trạng thái lưu trên trình duyệt.' : message}</span>
    <div className="cv-actions">
      {committed && !receipt.resumeDeleted && <Link to={publishedResumePath(receipt)}>Mở CV đã lưu</Link>}
      {terminal ? <Button variant="secondary" onClick={acknowledge}>Tiếp tục</Button> :
        <Button variant="secondary" disabled={busy} onClick={() => check()}>Kiểm tra lại lần lưu</Button>}
      {!terminal && receipt?.canFence === true && <Button variant="secondary" disabled={busy}
        onClick={() => check(true)}>Kết thúc lần lưu trước</Button>}
    </div>
  </div>
}
