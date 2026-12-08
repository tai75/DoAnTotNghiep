import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { aiChatApi, captureSessionContext, chatSessionScope, isCurrentSession } from '../services/api'
import { clearChatMarker, clearMatchingChatOperation, createChatOperationId, legacyTurnPattern, readChatMarker, writeChatMarker } from '../utils/chatRecovery'

const topics = [
  { id: 'SEARCH', label: 'Tìm việc và doanh nghiệp', prompt: 'Tôi muốn tìm việc lập trình tại Đà Nẵng.' },
  { id: 'CV_PREP', label: 'Chuẩn bị hồ sơ/CV', prompt: 'Sinh viên nên viết CV thế nào?' },
  { id: 'INTERVIEW_PREP', label: 'Chuẩn bị phỏng vấn', prompt: 'Chuẩn bị gì trước buổi phỏng vấn?' }
]
const openTurnStates = new Set(['RESERVED', 'IN_FLIGHT', 'UNKNOWN'])
const terminalTurnStates = new Set(['COMPLETED_NO_REPLY', 'FAILED_CONFIRMED'])
const fenceableStates = new Set(['UNOBSERVED', 'RESERVED', 'EXPIRED_UNCLAIMED'])
const terminalRecoveryStates = new Set([...terminalTurnStates, 'FENCED'])
const noReserveCodes = new Set([
  'AI_CHAT_DISABLED', 'AI_CHAT_PROVIDER_UNAVAILABLE', 'AI_CHAT_INVALID_REQUEST', 'AI_CHAT_TURN_IN_PROGRESS',
  'AI_CHAT_AUTH_REQUIRED', 'AI_CHAT_ROLE_FORBIDDEN'
])
const confirmedDispatchCodes = new Set(['AI_CHAT_CONFIRMED_REJECTED', 'AI_CHAT_RESPONSE_INVALID', 'AI_CHAT_NO_DISPATCH'])
const admissionDenials = new Set([
  'AI_CHAT_UNKNOWN_CAP', 'AI_CHAT_RATE_LIMITED', 'AI_CHAT_CONSENT_REQUIRED',
  'AI_CHAT_CONSENT_EXPIRED', 'AI_CHAT_WITHDRAWAL_PENDING', 'AI_CHAT_AGE_REQUIRED'
])
const gates = {
  AI_CHAT_DISABLED: 'disabled', AI_CHAT_CONSENT_REQUIRED: 'consent', AI_CHAT_CONSENT_EXPIRED: 'expired',
  AI_CHAT_WITHDRAWAL_PENDING: 'withdrawal', AI_CHAT_PROVIDER_UNAVAILABLE: 'unavailable', AI_CHAT_QUEUE_BUSY: 'unavailable',
  AI_CHAT_RATE_LIMITED: 'rate', AI_CHAT_TURN_IN_PROGRESS: 'pending', AI_CHAT_OUTCOME_UNKNOWN: 'unknown',
  AI_CHAT_UNKNOWN_CAP: 'cap', AI_CHAT_AGE_REQUIRED: 'ageRequired',
  AI_CHAT_AUTH_REQUIRED: 'checkError', AI_CHAT_ROLE_FORBIDDEN: 'checkError', AI_CHAT_INVALID_REQUEST: 'inputError'
}
const notices = {
  guest: ['Trợ lý dành cho người tìm việc', 'Đăng nhập để kiểm tra quyền sử dụng trợ lý tìm việc.'],
  disabled: ['Trợ lý hiện chưa được bật', 'Bạn vẫn có thể tìm việc hoặc chuẩn bị hồ sơ trực tiếp trên Job Connect.'],
  ageRequired: ['Cần xác nhận đủ 18 tuổi', 'Xác nhận trong Cài đặt tài khoản để sử dụng trợ lý trên Local.'],
  consent: ['Cần đồng ý sử dụng trợ lý', 'Bạn quản lý quyền AI trong Cài đặt tài khoản.'],
  expired: ['Cần cập nhật đồng ý sử dụng AI', 'Lựa chọn trước đây đã hết hiệu lực. Xem chính sách hiện tại trong Cài đặt tài khoản.'],
  withdrawal: ['Đã ghi nhận yêu cầu rút quyền AI', 'Trợ lý đã dừng nhận câu hỏi mới. Để hoàn tất rút quyền, cần xác nhận kết quả các lượt gửi trước đó. Bạn có thể cần được hỗ trợ.'],
  checking: ['Đang kiểm tra quyền sử dụng trợ lý', 'Bạn có thể mở danh sách việc làm trong lúc chờ.'],
  checkError: ['Chưa kiểm tra được quyền sử dụng', 'Kiểm tra lại để xác nhận quyền trước khi gửi câu hỏi.'],
  rate: ['Đã đạt giới hạn sử dụng', 'Bạn có thể kiểm tra lại hạn mức hoặc tiếp tục tại trang Việc làm.'],
  unavailable: ['Trợ lý hiện chưa khả dụng', 'Bạn có thể kiểm tra lại tình trạng hoặc dùng các chức năng của Job Connect.'],
  pending: ['Lượt gửi đang được xử lý', 'Kiểm tra trạng thái của lượt này trước khi gửi câu hỏi mới.'],
  unknown: ['Chưa xác định được kết quả xử lý câu hỏi', 'Hãy kiểm tra trạng thái lượt gửi. Bạn vẫn có thể tìm việc trên website.'],
  cooldown: ['Chưa xác định được kết quả xử lý câu hỏi', 'Lượt trước vẫn tính vào giới hạn lượt hỏi. Bạn có thể kiểm tra lại sau thời gian chờ.'],
  newQuestion: ['Bạn có thể soạn câu hỏi mới', 'Kết quả câu hỏi trước vẫn chưa được xác nhận. Lượt trước vẫn tính vào giới hạn lượt hỏi.'],
  cap: ['Trợ lý tạm ngừng nhận câu hỏi mới', 'Còn lượt gửi chưa được xác nhận. Hãy kiểm tra lại sau hoặc tiếp tục tìm việc trên Job Connect.'],
  expiredReserve: ['Lượt giữ chỗ đã hết hạn', 'Bạn có thể xác nhận kết thúc lượt này trước khi gửi câu hỏi mới.'],
  resolved: ['Lượt gửi đã kết thúc', 'Trợ lý không hiển thị phản hồi của lượt này. Bạn có thể nhập một câu hỏi mới.'],
  failure: ['Lượt gửi thất bại đã được xác nhận', 'Bạn có thể chỉnh câu hỏi trước khi gửi lượt mới.'],
  inputError: ['Nội dung chưa hợp lệ', 'Bạn có thể chỉnh câu hỏi hoặc rút gọn từ khóa tìm việc.'],
  storageError: ['Chưa thể lưu trạng thái đối soát', 'Hãy kiểm tra lại quyền truy cập bộ nhớ của tab hoặc dùng trang Việc làm.'],
  busy: ['Đang xử lý câu hỏi…', 'Bạn có thể thu gọn trợ lý trong khi chờ.']
}
const receiptNotices = {
  UNOBSERVED: ['Chưa xác nhận được lượt giữ chỗ', 'Hãy kiểm tra trạng thái trước khi gửi câu hỏi mới.'],
  FENCED: ['Đã kết thúc lượt giữ chỗ', 'Lượt này đã được chặn trước khi gửi câu hỏi.'],
  FAILED_CONFIRMED: ['Lượt gửi thất bại đã được xác nhận', 'Bạn có thể nhập một câu hỏi mới.']
}
const retryDateFormat = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric',
  hourCycle: 'h23', timeZone: 'Asia/Ho_Chi_Minh'
})

function formatRetryAt(value) {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return null
  const { hour, minute, day, month, year } = Object.fromEntries(
    retryDateFormat.formatToParts(timestamp).map(({ type, value }) => [type, value])
  )
  return hour + ':' + minute + ' ' + day + '/' + month + '/' + year
}
const reviewLabels = {
  withdrawal: 'Kiểm tra trạng thái quyền', checkError: 'Kiểm tra lại quyền', storageError: 'Kiểm tra lại quyền',
  rate: 'Kiểm tra lại giới hạn', unavailable: 'Kiểm tra tình trạng dịch vụ',
  pending: 'Kiểm tra trạng thái lượt gửi', unknown: 'Kiểm tra trạng thái lượt gửi', cooldown: 'Kiểm tra trạng thái lượt gửi',
  cap: 'Kiểm tra lại giới hạn', expiredReserve: 'Kiểm tra trạng thái lượt gửi'
}
const ctas = {
  JOBS: ['/jobs', 'Mở danh sách việc làm'],
  RESUME_LIBRARY: ['/profile?tab=resumes', 'Mở kho CV'],
  INTERVIEWS: ['/interviews', 'Mở Phỏng vấn'],
  SAVED_JOBS: ['/my-jobs?tab=saved', 'Mở việc làm đã lưu'],
  ACCOUNT_SETTINGS: ['/settings', 'Mở Cài đặt tài khoản']
}
const initialView = { kind: 'checking' }
const settled = turn => Boolean(turn && terminalTurnStates.has(turn.state))

function validCapability(value) {
  return value && [value.enabled, value.providerConfigured, value.canSend, value.canSearchJobs].every(item => typeof item === 'boolean') &&
    (value.previousUnknown === undefined || value.previousUnknown === true) &&
    (value.turn === null || legacyTurnPattern.test(value.turn?.turnId ?? '') &&
      (openTurnStates.has(value.turn.state) || terminalTurnStates.has(value.turn.state)))
}

function answerResult(data, search, operationId) {
  if (!data || typeof data.message !== 'string' || !Array.isArray(data.ctas) ||
    (search ? data.kind !== 'JOB_RESULTS' || !Array.isArray(data.jobs) : data.kind !== 'GUIDANCE' || data.operationId !== operationId)) {
    throw new Error('Kết quả chưa được xác nhận.')
  }
  const jobs = search ? data.jobs.filter(job => Number.isSafeInteger(job?.id) && job.id > 0 && typeof job.title === 'string').slice(0, 5) : []
  const links = []
  for (const item of data.ctas.slice(0, 2)) {
    if (Object.hasOwn(ctas, item?.kind) && (!search || item.kind === 'JOBS')) {
      const [to, label] = ctas[item.kind]
      links.push({ to, label, primary: !search })
    }
  }
  return { text: data.message, jobs, links, showCompanies: search && data.showCompanies === true }
}

function getCapabilityView(capability, seenTurn, failed = false) {
  const { reasonCode, retryAt, turn, canSend } = capability
  if (!canSend || !capability.enabled || !capability.providerConfigured || capability.consentStatus !== 'ACTIVE') {
    return { kind: reasonCode === 'AI_CHAT_OUTCOME_UNKNOWN' && retryAt ? 'cooldown' : gates[reasonCode] ?? 'checkError', retryAt }
  }
  if (settled(turn) && turn.turnId !== seenTurn) return { kind: failed ? 'failure' : 'resolved', capability, receiptState: turn.state }
  if (capability.previousUnknown) return { kind: 'newQuestion', capability }
  return { kind: 'ready', capability }
}

function validRecovery(receipt, id) {
  if (receipt?.operationId !== id || typeof receipt.canFence !== 'boolean') return false
  const { state, canFence } = receipt
  if (receipt.canStartNew !== undefined && (receipt.canStartNew !== true || state !== 'UNKNOWN')) return false
  if (!fenceableStates.has(state) && !terminalRecoveryStates.has(state) && state !== 'UNKNOWN' && state !== 'IN_FLIGHT') return false
  if (canFence && !fenceableStates.has(state)) return false
  return state !== 'RESERVED' || typeof receipt.expiresAt === 'string' && Number.isFinite(Date.parse(receipt.expiresAt))
}

function revealInBody(target, scroller, alignStart = false) {
  const rect = target.getBoundingClientRect()
  const viewport = scroller.getBoundingClientRect()
  const inset = 8
  if (alignStart || rect.top < viewport.top + inset || rect.height > scroller.clientHeight - 2 * inset) {
    scroller.scrollTop += rect.top - viewport.top - inset
  } else if (rect.bottom > viewport.bottom - inset) {
    scroller.scrollTop += rect.bottom - viewport.bottom + inset
  }
}

function PrivacyDisclosure({ search }) {
  return <details className="chat-privacy" onToggle={event => {
    const details = event.currentTarget
    const scroller = details.closest('.chat-content')
    if (details.open && scroller) revealInBody(details, scroller)
  }}>
    <summary>Dữ liệu và quyền riêng tư</summary>
    <p>{search ? 'Tìm việc chạy trong Job Connect. Từ khóa và kết quả công khai chỉ được xử lý tại đây.' :
      'Với chủ đề tư vấn, Job Connect gửi câu hỏi đã lọc theo mẫu và hướng dẫn hệ thống đến Google Gemini. Kết quả AI có thể sai.'}</p>
    <p>{search ? 'Khi chuyển sang tư vấn, Job Connect sẽ dùng Google Gemini. Hãy tránh nhập thông tin cá nhân.' :
      'Tên, địa chỉ và cách viết khác vẫn có thể sót. Hãy tránh nhập thông tin liên hệ, thông tin định danh hoặc nội dung CV cá nhân.'}</p>
  </details>
}

export default function ChatWidget({ userId, returnTo, mark }) {
  const [open, setOpen] = useState(true)
  const [view, setView] = useState(initialView)
  const [topic, setTopic] = useState('SEARCH')
  const [draft, setDraft] = useState('')
  const [exchange, setExchange] = useState(null)
  const [lastInput, setLastInput] = useState(null)
  const [focusInput, setFocusInput] = useState(0)
  const active = useRef(null)
  const seenTurn = useRef(null)
  const toggle = useRef(null)
  const panel = useRef(null)
  const closeButton = useRef(null)
  const input = useRef(null)
  const content = useRef(null)
  const answerStart = useRef(null)
  const panelId = useId()
  const guest = !userId
  const search = topic === 'SEARCH'
  const [needsRephrase, setNeedsRephrase] = useState(false)
  const kind = guest ? 'guest' : view.kind
  const showComposer = kind === 'busy' || (kind === 'ready' && view.capability?.canSend === true)
  const notice = kind === 'failure' ? notices.failure : receiptNotices[view.receiptState] ?? notices[kind]
  const review = reviewLabels[kind] ?? (view.operationId ? 'Kiểm tra trạng thái lượt gửi' : null)
  const retryTime = formatRetryAt(view.retryAt)
  const normalized = draft.normalize('NFC').trim()
  const size = Array.from(normalized).length
  const overLimit = size > (search ? 120 : 1000)
  const draftValid = size >= (search ? 2 : 1) && !overLimit
  const allowed = search ? view.capability?.canSearchJobs : view.capability?.canSend

  const stop = useCallback(() => {
    const request = active.current
    active.current = null
    request?.abort()
  }, [])

  const current = controller => active.current === controller && !controller.signal.aborted

  const identityFor = useCallback(async () => {
    const context = captureSessionContext()
    const scope = await chatSessionScope(userId)
    if (!scope || !isCurrentSession(context)) throw new Error('Thiếu phiên xác nhận.')
    return { userId, scope, context }
  }, [userId])

  const reconcile = useCallback(async (identity, controller, { failed = false, fence = false, startNew = false, denial } = {}) => {
    const marker = readChatMarker(identity.scope)
    const stillCurrent = () => active.current === controller && !controller.signal.aborted && isCurrentSession(identity.context)
    if (denial && marker?.operationId !== denial.operationId) {
      if (stillCurrent()) setView({ kind: 'unknown' })
      return
    }
    const openNewDraft = capability => {
      setDraft('')
      setLastInput(null)
      setExchange(null)
      setFocusInput(value => value + 1)
      setView({ kind: 'ready', capability })
    }
    try {
      let terminal
      let ambiguous
      if (marker?.operationId) {
        const operationId = marker.operationId
        const receipt = fence ? await aiChatApi.submit(identity, controller.signal, { action: 'fence', operationId }) :
          await aiChatApi.recovery(identity, controller.signal, operationId)
        if (!stillCurrent()) return
        if (readChatMarker(identity.scope)?.operationId !== operationId || !validRecovery(receipt, operationId)) {
          throw new Error('Chưa xác nhận được lượt gửi.')
        }
        if (receipt.state === 'UNKNOWN') {
          ambiguous = receipt
        } else if (!terminalRecoveryStates.has(receipt.state)) {
          const kind = receipt.state === 'EXPIRED_UNCLAIMED' ? 'expiredReserve' :
            ['RESERVED', 'IN_FLIGHT'].includes(receipt.state) ? 'pending' : 'unknown'
          const next = denial && fenceableStates.has(receipt.state) ? denial : { kind, receiptState: receipt.state }
          setView({ ...next, canFence: receipt.canFence, operationId })
          return
        } else {
          terminal = receipt.state
        }
      } else if (marker && !marker.turnId) {
        setView({ kind: 'unknown' })
        return
      }
      const capability = await aiChatApi.capability(identity, controller.signal, marker?.turnId)
      if (!stillCurrent()) return
      if (!validCapability(capability)) throw new Error('Thiếu dữ liệu quyền trợ lý.')
      const { turn } = capability
      if (ambiguous) {
        if (readChatMarker(identity.scope)?.operationId !== ambiguous.operationId) throw new Error('Lượt gửi không khớp.')
        const next = getCapabilityView(capability, seenTurn.current)
        if (next.kind === 'newQuestion' && ambiguous.canStartNew) {
          if (!startNew) { setView(next); return }
          if (!clearMatchingChatOperation(identity.scope, ambiguous.operationId)) throw new Error('Chưa thể chuyển sang câu hỏi mới.')
          openNewDraft(capability)
        } else {
          setView(['ready', 'newQuestion'].includes(next.kind) ? { kind: 'unknown' } : next)
        }
        return
      }
      if (marker?.turnId) {
        if (turn?.turnId !== marker.turnId || readChatMarker(identity.scope)?.turnId !== marker.turnId) throw new Error('Lượt gửi không khớp.')
        if (!settled(turn)) {
          setView({ kind: ['RESERVED', 'IN_FLIGHT'].includes(turn.state) ? 'pending' : 'unknown',
            withdrawal: capability.consentStatus === 'WITHDRAWAL_PENDING' })
          return
        }
        terminal = turn.state
      }
      if (terminal) {
        const stored = readChatMarker(identity.scope)
        if (!stored || stored.operationId !== marker?.operationId || stored.turnId !== marker?.turnId ||
          !clearChatMarker(identity.scope, marker.operationId ? 'v2' : 'v1') || readChatMarker(identity.scope)) {
          throw new Error('Chưa thể đóng trạng thái đối soát.')
        }
        const next = getCapabilityView(capability, seenTurn.current)
        setView(next.kind === 'ready' || next.kind === 'resolved' ?
          denial ?? { kind: failed && terminal === 'FAILED_CONFIRMED' ? 'failure' : 'resolved', capability, receiptState: terminal } : next)
      } else {
        const next = getCapabilityView(capability, seenTurn.current)
        if (startNew && next.kind === 'newQuestion') {
          if (readChatMarker(identity.scope)) throw new Error('Lượt gửi không khớp.')
          openNewDraft(capability)
        } else setView(next)
      }
    } catch (error) {
      if (!stillCurrent()) return
      if (denial && readChatMarker(identity.scope)?.operationId === denial.operationId) setView(denial)
      else if (error.code === 'AI_CHAT_RATE_LIMITED') setView({ kind: 'rate', retryAt: error.retryAt })
      else setView({ kind: marker ? 'unknown' : 'checkError' })
    }
  }, [])

  const check = useCallback(async (operationToFence, startNew = false) => {
    if (!userId || active.current) return
    const request = new AbortController()
    active.current = request
    setView(initialView)
    try {
      const identity = await identityFor()
      if (active.current !== request) return
      if (operationToFence && readChatMarker(identity.scope)?.operationId !== operationToFence) {
        setView({ kind: 'unknown' })
        return
      }
      await reconcile(identity, request, { fence: Boolean(operationToFence), startNew })
    } catch {
      if (active.current === request) setView({ kind: 'checkError' })
    } finally {
      if (active.current === request) active.current = null
    }
  }, [identityFor, reconcile, userId])

  useEffect(() => {
    if (!open || guest) return
    const frame = requestAnimationFrame(() => { void check() })
    const onVisibility = () => { if (!document.hidden) void check() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [open, guest, check, stop])

  useLayoutEffect(() => {
    if (!open || !panel.current) return
    const dialog = panel.current
    dialog.show()
    closeButton.current?.focus()
    return () => dialog.close()
  }, [open])

  useEffect(() => {
    if (!open || !panel.current) return
    const widget = panel.current.parentElement
    const updateViewport = () => {
      const viewport = window.visualViewport
      if (!viewport) return
      const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      widget.style.setProperty('--chat-keyboard-offset', offset + 'px')
      widget.style.setProperty('--chat-visible-height', viewport.height + 'px')
      widget.style.setProperty('--chat-mobile-clearance', offset > 100 ? '12px' : '78px')
    }
    updateViewport()
    window.visualViewport?.addEventListener('resize', updateViewport)
    window.visualViewport?.addEventListener('scroll', updateViewport)
    return () => {
      window.visualViewport?.removeEventListener('resize', updateViewport)
      window.visualViewport?.removeEventListener('scroll', updateViewport)
    }
  }, [open])

  useEffect(() => { if (focusInput) input.current?.focus() }, [focusInput])
  useLayoutEffect(() => {
    if (!content.current) return
    if (answerStart.current) revealInBody(answerStart.current, content.current, true)
    else content.current.scrollTop = 0
  }, [kind, exchange])
  useEffect(() => {
    if (!open || !content.current) return
    const scroller = content.current
    const body = scroller.parentElement
    const update = () => {
      body.toggleAttribute('data-scroll-before', scroller.scrollTop > 1)
      body.toggleAttribute('data-scroll-more', scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1)
    }
    const observer = new ResizeObserver(update)
    observer.observe(scroller)
    observer.observe(scroller.firstElementChild)
    scroller.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', update)
    }
  }, [open])

  function close() {
    stop()
    setOpen(false)
    setView(initialView)
    toggle.current?.focus()
  }

  function suggest(item) {
    setTopic(item.id)
    setDraft(item.prompt)
    input.current?.focus()
  }

  function edit() {
    if (!view.capability?.canSend && kind !== 'inputError') return
    seenTurn.current = view.capability?.turn?.turnId ?? seenTurn.current
    setDraft(kind === 'resolved' ? '' : lastInput?.message ?? '')
    if (kind !== 'resolved' && lastInput?.topic) setTopic(lastInput.topic)
    setExchange(null)
    setFocusInput(value => value + 1)
    if (view.capability) setView({ kind: 'ready', capability: view.capability })
    else void check()
  }

  async function send(event) {
    event.preventDefault()
    if (kind !== 'ready' || !draftValid || !allowed || needsRephrase || active.current) return
    const composer = event.currentTarget
    const controller = new AbortController()
    active.current = controller
    const priorCapability = view.capability
    const draftSent = { topic, message: normalized }
    let identity
    let phase
    let operationId

    try {
      identity = await identityFor()
      if (!current(controller)) return
      if (readChatMarker(identity.scope)) { setView({ kind: 'unknown' }); return }
      setNeedsRephrase(false)
      if (composer.contains(document.activeElement)) content.current?.focus({ preventScroll: true })
      setLastInput(draftSent)
      setExchange({ question: normalized })
      setDraft('')
      setView({ kind: 'busy' })
      let prepared
      if (priorCapability?.localNaturalQuestions) {
        phase = 'prepare'
        prepared = await aiChatApi.submit(identity, controller.signal, { action: 'prepare', ...draftSent })
        if (!current(controller)) return
        if (prepared?.kind === 'ADVICE_READY' && topics.some(item => item.id !== 'SEARCH' && item.id === prepared.topic)) {
          draftSent.topic = prepared.topic
        } else if (prepared?.kind !== 'JOB_RESULTS') {
          throw new Error('Kết quả chưa được xác nhận.')
        }
      }
      if (prepared?.kind === 'JOB_RESULTS' || search && !prepared) {
        phase = 'search'
        const data = prepared ?? await aiChatApi.submit(identity, controller.signal, { action: 'search', keyword: normalized })
        if (!current(controller)) return
        setExchange({ question: normalized, answer: answerResult(data, true) })
      } else {
        operationId = createChatOperationId()
        if (!writeChatMarker(identity.scope, operationId)) { setView({ kind: 'storageError' }); return }
        phase = 'reserve'
        const reserved = await aiChatApi.submit(identity, controller.signal, { action: 'reserve', operationId, ...draftSent })
        if (!current(controller)) return
        if (reserved?.operationId !== operationId || reserved.state !== 'RESERVED' ||
          typeof reserved.expiresAt !== 'string' || !(Date.parse(reserved.expiresAt) > Date.now()) ||
          readChatMarker(identity.scope)?.operationId !== operationId) {
          throw new Error('Chưa xác nhận được lượt gửi.')
        }
        phase = 'dispatch'
        const data = await aiChatApi.submit(identity, controller.signal, { action: 'dispatch', operationId, ...draftSent })
        if (!current(controller)) return
        const answer = answerResult(data, false, operationId)
        if (!isCurrentSession(identity.context) || !clearMatchingChatOperation(identity.scope, operationId)) {
          setView({ kind: 'unknown' })
          return
        }
        setExchange({ question: normalized, answer })
        await reconcile(identity, controller)
        return
      }
      setView({ kind: 'ready', capability: priorCapability })
    } catch (error) {
      if (!current(controller)) return
      if (phase === 'prepare' && error.code === 'AI_CHAT_REPHRASE') {
        setDraft(normalized)
        setExchange(null)
        setNeedsRephrase(true)
        setView({ kind: 'ready', capability: priorCapability })
        window.requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
      } else if ((phase === 'reserve' || phase === 'dispatch') && admissionDenials.has(error.code)) {
        if (!isCurrentSession(identity.context)) return
        await reconcile(identity, controller, { denial: { kind: gates[error.code], retryAt: error.retryAt, operationId } })
      } else if (phase === 'reserve' && noReserveCodes.has(error.code)) {
        if (error.status === 401) setView({ kind: 'checkError' })
        else await reconcile(identity, controller)
      } else if (phase === 'dispatch' && confirmedDispatchCodes.has(error.code)) {
        await reconcile(identity, controller, { failed: true })
      } else if (phase === 'dispatch' || phase === 'reserve') {
        setView({ kind: 'unknown' })
      } else {
        setView({ kind: gates[error.code] ?? (phase === 'search' ? 'unavailable' : 'checkError'),
          capability: error.code === 'AI_CHAT_INVALID_REQUEST' ? priorCapability : undefined, retryAt: error.retryAt })
      }
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return <div className="chat-widget">
    <button ref={toggle} className="chat-toggle" type="button" onClick={() => open ? close() : setOpen(true)}
      aria-label={open ? 'Thu gọn trợ lý AI Job Connect' : 'Mở trợ lý AI Job Connect'} aria-expanded={open} aria-controls={open ? panelId : undefined}>
      {mark}<span className="chat-toggle-label" aria-hidden="true">Trợ lý tìm việc</span>
    </button>
    {open && <dialog ref={panel} id={panelId} className={showComposer ? 'chat-panel' : 'chat-panel chat-panel-compact'} aria-labelledby={panelId + '-title'}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
      <header className="chat-panel-header">
        <span className="chat-panel-mark">{mark}</span>
        <div><h2 id={panelId + '-title'}>Trợ lý tìm việc</h2><p>Job Connect</p></div>
        <button ref={closeButton} className="chat-close" type="button" aria-label="Đóng trợ lý AI Job Connect" onClick={close}>×</button>
      </header>
      <div className="chat-body">
        <div className="chat-content" ref={content} tabIndex={0} aria-label="Nội dung trợ lý">
          <div className="chat-content-inner">
            <p className="chat-announcement" role="status" aria-atomic="true">{(kind === 'newQuestion' && exchange?.answer?.text) ||
              notice?.[0] || exchange?.answer?.text || 'Có thể gửi câu hỏi.'}</p>
            {kind === 'ready' && !exchange && <div className="chat-welcome">
              <h3>Bạn muốn được hỗ trợ gì?</h3>
              <p>Mỗi câu hỏi độc lập. Chọn một gợi ý để điền nháp, rồi bấm Gửi.</p>
              <div className="chat-suggestions">{topics.map(item => <button type="button" key={item.id} onClick={() => suggest(item)}>
                <strong>{item.label}</strong><span>{item.prompt}</span>
              </button>)}</div>
            </div>}
            {exchange && (showComposer || exchange.answer && ['newQuestion', 'cap', 'rate'].includes(kind)) && <div className="chat-conversation">
              <p className="chat-bubble chat-question">{exchange.question}</p>
              {exchange.answer && <>
                <div ref={answerStart} className="chat-bubble chat-answer"><strong>Trợ lý tìm việc</strong><p>{exchange.answer.text}</p></div>
                {exchange.answer.jobs.map(job => <div className="chat-job" key={job.id}>
                  <strong>{job.title}</strong><p>{[job.company?.name, job.location].filter(value => typeof value === 'string' && value).join(' · ')}</p>
                  <div className="chat-actions"><Link className="chat-action chat-primary" to={'/jobs/' + job.id}
                    aria-label={'Xem tin: ' + job.title} onClick={close}>Xem tin</Link>
                    {exchange.answer.showCompanies && Number.isSafeInteger(job.company?.id) && job.company.id > 0 &&
                      <Link className="chat-action" to={'/companies/' + job.company.id} onClick={close}>Xem doanh nghiệp</Link>}
                  </div>
                </div>)}
                <div className="chat-actions">{exchange.answer.links.map(link => <Link key={link.to} to={link.to} onClick={close}
                  className={link.primary ? 'chat-action chat-primary' : 'chat-action'}>{link.label}</Link>)}</div>
              </>}
            </div>}
            {notice && <div className="chat-state" data-kind={kind}>
              <h3>{notice[0]}</h3><p>{notice[1]}</p>
              {view.withdrawal && <p>{notices.withdrawal.join('. ')}</p>}
              {retryTime && <p>Kiểm tra lại từ <time dateTime={view.retryAt}>{retryTime}</time> (giờ Việt Nam).</p>}
              <div className="chat-actions">
                {review && <button type="button" className="chat-action chat-primary" onClick={() => check()}>{review}</button>}
                {view.canFence && <button type="button" className="chat-action" onClick={() => check(view.operationId)}>Kết thúc lượt gửi</button>}
                {kind === 'newQuestion' && <button type="button" className="chat-action chat-primary" onClick={() => check(undefined, true)}>Soạn câu hỏi mới</button>}
                {kind === 'guest' && <Link className="chat-action chat-primary" to={'/login?' + new URLSearchParams({ returnTo })}>Đăng nhập</Link>}
                {['consent', 'expired', 'withdrawal', 'ageRequired'].includes(kind) && <Link className={kind === 'withdrawal' ? 'chat-action' : 'chat-action chat-primary'}
                  to="/settings" onClick={close}>Mở Cài đặt tài khoản</Link>}
                {['resolved', 'failure', 'inputError'].includes(kind) && <button type="button" className="chat-action chat-primary" onClick={edit}>
                  {kind === 'resolved' || !lastInput ? 'Nhập câu hỏi mới' : 'Chỉnh câu hỏi'}
                </button>}
                {kind !== 'busy' && <Link className="chat-action" to="/jobs" onClick={close}>Mở Việc làm</Link>}
                {['disabled', 'unavailable'].includes(kind) && <Link className="chat-action" to="/profile?tab=resumes" onClick={close}>Mở kho CV</Link>}
              </div>
            </div>}
            {!guest && <PrivacyDisclosure search={search} />}
          </div>
        </div>
      </div>
      {showComposer && <form className="chat-composer" onSubmit={send}>
        <div className="chat-topic"><label htmlFor={panelId + '-topic'}>Chủ đề</label>
          <select id={panelId + '-topic'} value={topic} disabled={kind === 'busy'} onChange={event => { setTopic(event.target.value); setDraft(''); setNeedsRephrase(false) }}>
            {topics.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </div>
        <div className="chat-compose-line">
          <input ref={input} aria-label={search ? 'Câu hỏi tìm việc hoặc doanh nghiệp' : 'Câu hỏi tư vấn'} value={draft} disabled={kind === 'busy'}
            placeholder={search ? 'Bạn muốn tìm việc gì?' : 'Nhập câu hỏi tư vấn…'} maxLength={search ? 240 : 2000}
            aria-describedby={panelId + '-channel' + (overLimit ? ' ' + panelId + '-limit' : '') +
              (needsRephrase ? ' ' + panelId + '-rephrase' : '')}
            aria-invalid={overLimit || needsRephrase || undefined} onChange={event => { setDraft(event.target.value); setNeedsRephrase(false) }} />
          <button type="submit" className="chat-action chat-primary" disabled={!draftValid || !allowed || needsRephrase || kind === 'busy'}>Gửi</button>
        </div>
        <p className="chat-channel" id={panelId + '-channel'}>{search ?
          'Tìm việc trên Job Connect. Dữ liệu tìm việc không gửi đến Gemini.' :
          <><strong>Không nhập thông tin cá nhân.</strong><br />Job Connect xử lý câu hỏi trước khi gửi yêu cầu tư vấn đến Google Gemini. AI có thể trả lời sai.</>}</p>
        {overLimit && <p className="chat-channel chat-input-error" id={panelId + '-limit'}>Nội dung vượt giới hạn ký tự.</p>}
        {needsRephrase && <p className="chat-channel chat-input-error" id={panelId + '-rephrase'}>
          Hãy hỏi rõ hơn về việc làm, doanh nghiệp, CV hoặc phỏng vấn. Bỏ các chi tiết cá nhân và thử lại.
        </p>}
      </form>}
    </dialog>}
  </div>
}
