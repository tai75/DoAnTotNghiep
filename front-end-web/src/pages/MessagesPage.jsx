import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import AppShell from '../components/AppShell'
import { Avatar, Button, EmptyState, ErrorState, Input } from '../components/ui'
import { isCurrentSession, messagesApi } from '../services/api'
import { useAuth } from '../context/auth'
import './messages.css'

function createMessageId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function mergeMessages(current, incoming) {
  const messages = new Map(current.map(item => [item.id, item]))
  for (const item of incoming) {
    messages.set(item.id, { ...item, readAt: item.readAt ?? messages.get(item.id)?.readAt ?? null })
  }
  return [...messages.values()].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id - right.id)
}

export default function MessagesPage() {
  const { session, logout } = useAuth()
  const context = session.context
  const [searchParams, setSearchParams] = useSearchParams()
  const selected = searchParams.get('conversation')
  const [conversations, setConversations] = useState([])
  const [thread, setThread] = useState(null)
  const [drafts, setDrafts] = useState(() => new Map())
  const [pending, setPending] = useState(() => new Map())
  const [listError, setListError] = useState('')
  const [listDenied, setListDenied] = useState(false)
  const [threadError, setThreadError] = useState(null)
  const [sendFeedback, setSendFeedback] = useState(null)
  const [sendDenied, setSendDenied] = useState(() => new Map())
  const [loadingConversations, setLoadingConversations] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const listRequestRef = useRef(0)
  const messageRequestRef = useRef(0)
  const accessDeniedRef = useRef(false)

  const loadConversations = useCallback(async (showLoading = false) => {
    const requestId = ++listRequestRef.current
    if (showLoading) setLoadingConversations(true)
    try {
      const items = await messagesApi.list()
      if (requestId !== listRequestRef.current || !isCurrentSession(context)) return null
      setConversations(items)
      setListError('')
      setListDenied(false)
      return items
    } catch (requestError) {
      if (requestId !== listRequestRef.current || !isCurrentSession(context)) return null
      setListError(requestError.message)
      if ([401, 403].includes(requestError.status)) {
        accessDeniedRef.current = true
        setListDenied(true)
      }
      return null
    } finally {
      if (requestId === listRequestRef.current && isCurrentSession(context)) setLoadingConversations(false)
    }
  }, [context])

  const loadMessages = useCallback(async (id, retrySendAccess = false) => {
    const requestId = ++messageRequestRef.current
    setLoadingMessages(true)
    setThreadError(null)
    try {
      const items = await messagesApi.messages(id)
      if (requestId !== messageRequestRef.current || !isCurrentSession(context)) return
      setThread(current => ({ id, items: mergeMessages(current?.id === id ? current.items : [], items) }))
      if (items.some((item) => item.senderUserId !== session.user.id && !item.readAt)) {
        await messagesApi.markRead(id)
        if (requestId !== messageRequestRef.current || !isCurrentSession(context)) return
        setConversations((current) => current.map((item) => String(item.id) === String(id) ? { ...item, unreadCount: 0 } : item))
        window.dispatchEvent(new Event('messages-read'))
      }
      if (retrySendAccess) {
        setSendDenied(current => {
          const next = new Map(current)
          next.delete(id)
          return next
        })
      }
    } catch (requestError) {
      const accessDenied = [401, 403].includes(requestError.status)
      if (requestId === messageRequestRef.current && isCurrentSession(context)) {
        setThreadError({ id, message: requestError.message })
        if (accessDenied) {
          setThread(null)
          accessDeniedRef.current = true
        }
      }
    } finally {
      if (requestId === messageRequestRef.current) setLoadingMessages(false)
    }
  }, [context, session.user.id])

  useEffect(() => { loadConversations(true) }, [loadConversations])
  useEffect(() => {
    if (selected) loadMessages(selected)
    else { messageRequestRef.current += 1; setThread(null) }
  }, [selected, loadMessages])
  useEffect(() => {
    let active = true
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || accessDeniedRef.current) return
      const items = await loadConversations()
      if (active && selected && items?.some((item) => String(item.id) === selected)) await loadMessages(selected)
    }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [loadConversations, loadMessages, selected])

  const draft = drafts.get(selected)
  const content = draft?.content ?? ''
  const pendingHere = [...pending.values()].filter(intent => intent.context === context && intent.conversationId === selected)
  const draftIntent = pendingHere.find(intent => intent.draft === draft)

  function updateDraft(text) {
    setDrafts((current) => {
      const next = new Map(current)
      if (text) next.set(selected, { content: text })
      else next.delete(selected)
      return next
    })
  }

  function send(event) {
    event.preventDefault()
    const payload = content.trim()
    if (!payload || !selected || sendingRef.current) return
    try {
      void deliver(draftIntent ?? Object.freeze({
        conversationId: selected, draft, content: payload, clientMessageId: createMessageId(), context, role: session.user.role
      }))
    } catch {
      setSendFeedback({ id: selected, text: 'Không thể chuẩn bị tin nhắn. Vui lòng thử lại.', error: true })
    }
  }

  async function deliver(intent) {
    const { conversationId, context: owner, clientMessageId } = intent
    if (owner !== context || !isCurrentSession(owner) || conversationId !== selected || thread?.id !== conversationId ||
      sendingRef.current || listDenied || sendDenied.has(conversationId)) return
    sendingRef.current = true
    setSending(true)
    setSendFeedback(null)
    try {
      const message = await messagesApi.send(intent)
      if (!isCurrentSession(owner)) return
      setPending(current => {
        const next = new Map(current)
        next.delete(clientMessageId)
        return next
      })
      setThread(current => current?.id === conversationId ? { ...current, items: mergeMessages(current.items, [message]) } : current)
      setDrafts((current) => {
        // A new edit creates a new draft object even when it restores the same text.
        if (current.get(conversationId) !== intent.draft) return current
        const next = new Map(current)
        next.delete(conversationId)
        return next
      })
      setSendFeedback({ id: conversationId, text: 'Tin nhắn đã được gửi.' })
      void loadConversations()
    } catch (requestError) {
      if (!isCurrentSession(owner)) return
      if ([401, 403].includes(requestError.status)) {
        setSendDenied(current => new Map(current).set(conversationId, requestError.message || 'Bạn không có quyền gửi trong hội thoại này.'))
      } else {
        if (['MESSAGE_SEND_UNCONFIRMED', 'MESSAGE_SEND_BUSY'].includes(requestError.code) || requestError.status === 429) {
          setPending(current => new Map(current).set(clientMessageId, intent))
        } else if (requestError.code === 'MESSAGE_INTENT_CONFLICT' || requestError.status === 400) {
          setPending(current => {
            const next = new Map(current)
            next.delete(clientMessageId)
            return next
          })
        }
        setSendFeedback({ id: conversationId, text: requestError.message, error: true })
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const isCandidate = session.user.role === 'CANDIDATE'
  const selectedConversation = conversations.find((item) => String(item.id) === selected)
  const feedback = sendFeedback?.id === selected ? sendFeedback : null
  const sendPermissionError = sendDenied.get(selected)
  const selectedThread = thread?.id === selected && !listDenied && !sendPermissionError ? thread : null
  const selectedError = threadError?.id === selected ? threadError : null
  const title = (conversation) => (isCandidate ? conversation?.job?.title : conversation?.candidate?.fullName) || 'Hội thoại tuyển dụng'
  const subtitle = isCandidate
    ? selectedConversation?.job?.company?.name?.trim() || 'Chưa cập nhật doanh nghiệp'
    : selectedConversation?.job?.title?.trim() || 'Chưa cập nhật tin tuyển dụng'

  return <AppShell user={session.user} logout={logout}>
    {selected && <button type="button" className="messages-mobile-back" onClick={() => setSearchParams({})}>← Danh sách hội thoại</button>}
    <main className={`messages-page${isCandidate ? '' : ' recruiter-messages'}`}>
      <header>
        {!isCandidate && <p className="eyebrow recruiter-messages-eyebrow">TRUNG TÂM TUYỂN DỤNG</p>}
        <h1>Tin nhắn tuyển dụng</h1><p>Theo dõi trao đổi liên quan đến hồ sơ ứng tuyển.</p>
      </header>
      <section className={`messages-layout${selected && !listError ? ' has-selection' : ''}`} aria-label="Hội thoại tuyển dụng">
        <aside aria-label="Danh sách hội thoại">
          {loadingConversations && <p className="messages-list-state" role="status">Đang tải cuộc trò chuyện...</p>}
          {listError && <div className="messages-list-state">
            <ErrorState title="Không tải được danh sách hội thoại" description={listError} onRetry={() => loadConversations(true)} />
          </div>}
          {!listDenied && conversations.map((item) => {
            const id = String(item.id)
            const active = selected === id
            const name = title(item)
            return <button type="button" className={`message-thread${active ? ' active' : ''}`} aria-current={active ? 'true' : undefined} key={id} onClick={() => setSearchParams({ conversation: id })}>
              <Avatar name={name} size="sm" aria-hidden="true" />
              <span className="message-thread-copy">
                <strong>{name}</strong>
                {!isCandidate && item.job?.title && <span className="message-thread-job">{item.job.title}</span>}
                <small>{item.lastMessage?.content || 'Chưa có tin nhắn'}</small>
              </span>
              {item.unreadCount > 0 && <b>{item.unreadCount}<span className="message-unread-label"> tin nhắn chưa đọc</span></b>}
            </button>
          })}
          {!loadingConversations && !listError && !conversations.length && !selected && <div className="messages-list-state">
            <EmptyState title="Chưa có cuộc trò chuyện"
              description={isCandidate ? 'Khi nhà tuyển dụng bắt đầu trao đổi về đơn ứng tuyển, hội thoại sẽ xuất hiện tại đây.' : 'Mở hồ sơ ứng tuyển để bắt đầu trao đổi với người tìm việc.'}
              action={isCandidate && <Link to="/my-jobs?tab=applied">Xem đơn ứng tuyển</Link>} />
          </div>}
        </aside>
        <div className="message-panel">
          {!selected && !loadingConversations && conversations.length > 0 && <div className="messages-panel-empty">
            <EmptyState title="Chọn một hội thoại" description="Chọn hội thoại ở bên trái để đọc tin nhắn và tiếp tục trao đổi." />
          </div>}
          {selected && !selectedConversation && !loadingConversations && !listError && <div className="messages-panel-empty">
            <EmptyState title="Không tìm thấy hội thoại" description="Hội thoại này có thể đã thay đổi hoặc bạn không có quyền xem."
              action={<Button variant="secondary" onClick={() => setSearchParams({})}>Xem danh sách</Button>} />
          </div>}
          {selectedConversation && !listDenied && <>
            <header className="message-panel-heading">
              <h2>{title(selectedConversation)}</h2>
              <span>{subtitle}</span>
            </header>
            {selectedError && <div className="message-panel-feedback">
              <ErrorState title="Không tải được tin nhắn" description={selectedError.message} onRetry={() => loadMessages(selected)} />
            </div>}
            {sendPermissionError && !selectedError && !listDenied && <div className="message-panel-feedback">
              <ErrorState title="Không thể gửi tin nhắn" description={sendPermissionError} onRetry={() => loadMessages(selected, true)} />
            </div>}
            {!selectedThread && !listDenied && (!sendPermissionError || loadingMessages) && (!selectedError || loadingMessages) &&
              <p className="message-panel-feedback" role="status">Đang tải tin nhắn...</p>}
            {selectedThread && <>
              <div className="message-history" aria-label="Nội dung hội thoại">
                {selectedThread.items.map((item) => <article className={item.senderUserId === session.user.id ? 'message own' : 'message'} key={item.id}>
                  <span>{item.content}</span>
                  <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('vi-VN')}</time>
                </article>)}
                {!selectedThread.items.length && !selectedError && <EmptyState title="Chưa có tin nhắn" description="Bạn có thể bắt đầu trao đổi trong hội thoại này." />}
              </div>
              {feedback?.error && <p className="message-panel-feedback error" role="alert">{feedback.text}</p>}
              <p className="message-panel-feedback success" role="status" aria-atomic="true">{!feedback?.error && feedback?.text}</p>
              {pendingHere.filter(intent => intent !== draftIntent).map(intent => (
                <div className="message-panel-feedback" key={intent.clientMessageId}>
                  <p>Chưa xác nhận tin nhắn: {intent.content}</p>
                  <Button type="button" variant="secondary" disabled={sending} onClick={() => void deliver(intent)}>Thử gửi lại</Button>
                </div>
              ))}
              <form method="post" onSubmit={send} aria-busy={sending}>
                <Input as="textarea" className="message-compose-field" id="message-content" label="Nội dung tin nhắn"
                  name="content" value={content} maxLength={2000} onChange={(event) => updateDraft(event.target.value)} placeholder="Viết tin nhắn về vị trí này..." />
                <Button type="submit" disabled={sending || !content.trim()}>{sending ? 'Đang gửi...' : draftIntent ? 'Thử gửi lại' : 'Gửi tin nhắn'}</Button>
              </form>
            </>}
          </>}
        </div>
      </section>
    </main>
  </AppShell>
}
