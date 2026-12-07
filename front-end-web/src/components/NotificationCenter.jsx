import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/auth'
import { useNotifications } from '../context/notifications'
import { isCurrentSession } from '../services/api'
import { resolveNotificationDestination } from '../utils/notificationLinks'

function notificationContent(item) {
  if (item.type !== 'APPLICATION_STATUS_CHANGED') return item.content
  return item.content?.replace(/(chuyển sang trạng thái )REVIEWING(?=\s*[.!]?$)/, '$1Đang xem xét')
}

function BellIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
    <path d="M10 21h4" />
  </svg>
}

function relativeTime(value) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000))
  if (seconds < 60) return 'Vừa xong'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} phút trước`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} giờ trước`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} ngày trước`
  return new Date(value).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
}

export default function NotificationCenter({ user }) {
  const navigate = useNavigate()
  const { key: routeKey } = useLocation()
  const { session } = useAuth()
  const context = session?.context
  const { items, unreadCount, loading, error, refresh, markRead, markAllRead } = useNotifications()
  const [open, setOpen] = useState(false)
  const [actionError, setActionError] = useState('')
  const bellRef = useRef(null)
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const intent = useRef(null)
  const entry = useRef(null)
  const homeDestination = resolveNotificationDestination(null, user.role)

  useLayoutEffect(() => {
    entry.current = { routeKey, context }
    return () => {
      entry.current = null
      intent.current = null
    }
  }, [routeKey, context])

  const closeCenter = useCallback(() => {
    intent.current = null
    setOpen(false)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const previousOverflow = document.body.style.overflow
    const bell = bellRef.current
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeCenter(); return }
      if (event.key !== 'Tab') return
      const focusable = [...panelRef.current.querySelectorAll('button:not(:disabled), a[href]')]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKeyDown)
      bell?.focus()
    }
  }, [open, closeCenter])

  async function openCenter() {
    setActionError('')
    setOpen(true)
    if (error) await refresh()
  }

  async function readAndNavigate(item) {
    if (!context || !isCurrentSession(context) || !entry.current || intent.current?.id === item.id) return
    const target = { id: item.id, entry: entry.current }
    intent.current = target
    const current = () => intent.current === target && entry.current === target.entry && isCurrentSession(context)
    setActionError('')
    try {
      await markRead(item.id)
      if (!current()) return
      closeCenter()
      navigate(resolveNotificationDestination(item, user.role))
    } catch (requestError) {
      if (current()) setActionError(requestError.message || 'Không thể đánh dấu thông báo đã đọc.')
    } finally {
      if (intent.current === target) intent.current = null
    }
  }

  async function readAll() {
    if (!context || !isCurrentSession(context) || !entry.current) return
    const origin = entry.current
    setActionError('')
    try { await markAllRead() } catch (requestError) {
      if (entry.current === origin && isCurrentSession(context)) setActionError(requestError.message || 'Không thể đánh dấu tất cả đã đọc.')
    }
  }

  return <div className="app-notification-wrap">
    <button ref={bellRef} type="button" className="app-action-button" aria-label={`Thông báo${unreadCount ? `, ${unreadCount} chưa đọc` : ''}`} title="Thông báo" aria-haspopup="dialog" aria-expanded={open} onClick={() => open ? closeCenter() : openCenter()}><BellIcon />{unreadCount > 0 && <b>{unreadCount > 99 ? '99+' : unreadCount}</b>}</button>
    {open && <div className="notification-layer">
      <button className="notification-overlay" type="button" aria-label="Đóng thông báo" onClick={closeCenter} />
      <section ref={panelRef} className="app-notification-popover" role="dialog" aria-modal="true" aria-labelledby="notification-title">
        <div className="app-popover-heading"><div><strong id="notification-title">Thông báo</strong><small>{unreadCount ? `${unreadCount} chưa đọc` : items.length ? 'Bạn đã đọc tất cả' : '0 thông báo chưa đọc'}</small></div><div><button type="button" disabled={!unreadCount || loading} onClick={readAll}>Đọc tất cả</button><button ref={closeRef} type="button" className="notification-close" aria-label="Đóng thông báo" onClick={closeCenter}>×</button></div></div>
        {(error || actionError) && <div className="notification-error" role="alert"><span>{actionError || error}</span><button type="button" onClick={() => { setActionError(''); refresh() }}>Thử lại</button></div>}
        {loading && !items.length ? <div className="notification-skeleton" role="progressbar" aria-label="Đang tải thông báo">{[1, 2, 3].map((item) => <i key={item} />)}</div>
          : items.length ? <div className="notification-list">{items.map((item) => {
            const hasDestination = user.role === 'RECRUITER' && resolveNotificationDestination(item, user.role) !== homeDestination
            return <button type="button" className={`app-notification-item ${item.isRead ? '' : 'unread'}`} key={item.id} onClick={() => readAndNavigate(item)}>
              <span className="notification-dot" aria-hidden="true" />
              <span className="notification-copy">
                <strong>{item.title}</strong><span>{notificationContent(item)}</span>
                <small title={new Date(item.createdAt).toLocaleString('vi-VN')}>{!item.isRead && <b>Chưa đọc · </b>}{relativeTime(item.createdAt)}</small>
              </span>
              {hasDestination && <span className="notification-destination" aria-hidden="true">→</span>}
            </button>
          })}</div> : !error && <div className="app-notification-empty" role="status"><span aria-hidden="true"><BellIcon /></span><strong>Chưa có thông báo</strong><p>Các cập nhật quan trọng sẽ xuất hiện tại đây.</p></div>}
        <button type="button" className="notification-refresh" onClick={() => refresh()} disabled={loading}>{loading ? 'Đang làm mới…' : '↻ Làm mới'}</button>
      </section>
    </div>}
  </div>
}
