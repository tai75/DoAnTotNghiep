import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { applicationsApi, isCurrentSession } from '../services/api'
import { canReapply, isReapplyHistoryEvent } from '../utils/applicationStatus'
import { Button, Modal } from './ui'

const blockedMessages = {
  JOB_NOT_AVAILABLE: 'Tin tuyển dụng không còn nhận hồ sơ.',
  CV_NOT_ACTIVE: 'Hãy khôi phục CV đã nộp trong Kho CV trước khi ứng tuyển lại.',
  CV_FILE_UNAVAILABLE: 'CV đã nộp không còn khả dụng.',
  RESUME_REQUIRED: 'Tin tuyển dụng hiện yêu cầu CV.',
  APPLICATION_SCREENING_REAPPLY_INVALID: 'Câu trả lời đã nộp không đáp ứng bộ câu hỏi hiện tại.'
}

export function ReapplyBlockedReason({ code }) {
  if (!code) return null
  return <p>{blockedMessages[code] || 'Hồ sơ này hiện chưa thể ứng tuyển lại.'}
    {code === 'CV_NOT_ACTIVE' && <> <Link to="/profile?tab=resumes">Mở Kho CV</Link></>}
  </p>
}

export default function ReapplyDialog({ target, onClose, onConfirmed, onRefresh }) {
  const { application, context, opener } = target
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const flight = useRef(null)
  useEffect(() => () => { flight.current?.abort(); flight.current = null }, [])

  async function run(checkOnly) {
    if (flight.current || !isCurrentSession(context)) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    flight.current = controller
    const current = () => flight.current === controller && isCurrentSession(context)
    const withdrawalEventId = application.reapply.withdrawalEventId
    const intent = { applicationId: application.id, jobId: application.jobId, withdrawalEventId }
    setPending(true)
    setFeedback(null)
    try {
      if (!checkOnly) {
        const receipt = await applicationsApi.reapply(intent, context, controller.signal)
        if (current()) onConfirmed({ ...receipt, reapply: null })
        return
      }
      const applications = await applicationsApi.list(controller.signal)
      if (!current()) return
      const item = applications.find(row => row.id === application.id && row.jobId === application.jobId)
      const history = [...(item?.history ?? [])].sort((a, b) => a.id - b.id)
      const withdrawalIndex = history.findIndex(event => event.id === withdrawalEventId && event.toStatus === 'WITHDRAWN')
      if (withdrawalIndex >= 0 && isReapplyHistoryEvent(history[withdrawalIndex + 1])) {
        onConfirmed(item)
      } else if (item && item.reapply?.withdrawalEventId === withdrawalEventId && canReapply(item)) {
        setFeedback({ message: 'Chưa tìm thấy lần ứng tuyển lại. Bạn có thể thử gửi lại hồ sơ này.', canCheck: true })
      } else {
        onRefresh(item)
        setFeedback({ message: 'Hồ sơ đã thay đổi. Hãy đóng hộp thoại và kiểm tra trạng thái hiện tại.', blocked: true })
      }
    } catch (error) {
      if (!current() || error.code === 'STALE_SESSION') return
      const canCheck = checkOnly || ['APPLICATION_REAPPLY_UNCONFIRMED', 'APPLICATION_STATUS_STALE'].includes(error.code)
      const blocked = !checkOnly && error.status >= 400 && error.status < 500 &&
        error.status !== 429 && error.code !== 'APPLICATION_REAPPLY_BUSY'
      if (blocked && !canCheck) onRefresh()
      setFeedback({ message: checkOnly ? 'Chưa kiểm tra được kết quả. Vui lòng thử lại.' : error.message,
        code: error.code, canCheck, blocked })
    } finally {
      clearTimeout(timer)
      if (current()) {
        flight.current = null
        setPending(false)
      }
    }
  }

  const close = () => { if (!flight.current) onClose() }
  return <Modal open title="Xác nhận ứng tuyển lại" onClose={close} returnFocusTo={opener} dismissOnBackdrop={false}>
    <div aria-busy={pending}>
      <p>Gửi lại hồ sơ đã nộp cho vị trí <strong>{application.job?.title}</strong>.</p>
      <p>{application.resume ? `CV đã nộp: ${application.resume.fileName}` : 'Không đính kèm CV'}</p>
      {feedback && <div className="my-jobs-action-error" role="alert">
        {blockedMessages[feedback.code] ? <ReapplyBlockedReason code={feedback.code} /> : feedback.message}
      </div>}
      <div className="ui-confirm-actions">
        <Button variant="secondary" onClick={close} disabled={pending}>Hủy</Button>
        {feedback?.canCheck && <Button variant="secondary" onClick={() => run(true)} disabled={pending}>Kiểm tra kết quả</Button>}
        <Button onClick={() => run(false)} disabled={pending || feedback?.blocked}>{pending ? 'Đang xử lý…' : 'Ứng tuyển lại'}</Button>
      </div>
    </div>
  </Modal>
}
