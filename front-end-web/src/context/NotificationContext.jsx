import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { assertSessionContext, isCurrentSession, notificationsApi } from '../services/api'
import { useAuth } from './auth'
import { NotificationsContext } from './notifications'

const BASE_POLL_MS = 30_000
const MAX_POLL_MS = 5 * 60_000

const emptyState = { items: [], unreadCount: 0, loading: false, error: '' }

export function NotificationProvider({ children }) {
  const { session } = useAuth()
  const accountId = session?.user?.id || null
  if (!accountId) {
    const value = { ...emptyState, refresh: async () => false, markRead: async () => null, markAllRead: async () => undefined }
    return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
  }
  return <NotificationSession key={session.context.generation} context={session.context}>{children}</NotificationSession>
}

function NotificationSession({ children, context }) {
  const [state, setState] = useState({ ...emptyState, loading: true })
  const requestRef = useRef(null)
  const failuresRef = useRef(0)
  const activeRef = useRef(true)
  const pending = useRef(new Map())
  const latestItems = useRef([])
  const confirmedIds = useRef(new Set())
  const revision = useRef(0)
  const currentSession = useCallback(() => activeRef.current && isCurrentSession(context), [context])

  useLayoutEffect(() => {
    activeRef.current = true
    return () => { activeRef.current = false }
  }, [])

  const refresh = useCallback(({ silent = false } = {}) => {
    if (!currentSession() || pending.current.size) return Promise.resolve(false)
    const version = revision.current
    if (requestRef.current?.version === version) return requestRef.current.promise
    const current = () => currentSession() && revision.current === version
    const request = { version }

    if (!silent) setState((current) => ({ ...current, loading: true, error: '' }))
    request.promise = notificationsApi.list({ limit: 20 })
      .then((data) => {
        if (!current()) return false
        if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.unreadCount) || data.unreadCount < 0) {
          throw new Error('Không thể xác nhận danh sách thông báo.')
        }
        latestItems.current = data.items
        confirmedIds.current.clear()
        failuresRef.current = 0
        setState({ items: data.items, unreadCount: data.unreadCount, loading: false, error: '' })
        return true
      })
      .catch((error) => {
        if (!current() || error.code === 'STALE_SESSION') return false
        failuresRef.current += 1
        setState((current) => ({ ...current, loading: false, error: error.message || 'Không thể tải thông báo.' }))
        return false
      })
      .finally(() => {
        if (requestRef.current === request) requestRef.current = null
      })
    requestRef.current = request
    return request.promise
  }, [currentSession])

  useEffect(() => {
    const timer = window.setTimeout(() => refresh(), 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  useEffect(() => {
    let timer
    let active = true
    const schedule = () => {
      if (!active) return
      const delay = Math.min(BASE_POLL_MS * (2 ** failuresRef.current), MAX_POLL_MS)
      timer = window.setTimeout(async () => {
        if (document.visibilityState === 'visible') await refresh({ silent: true })
        schedule()
      }, delay)
    }
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return
      window.clearTimeout(timer)
      refresh({ silent: true }).finally(schedule)
    }
    document.addEventListener('visibilitychange', onVisibility)
    schedule()
    return () => {
      active = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [refresh])

  const mutate = useCallback((key, action) => {
    if (!currentSession()) return Promise.reject(new Error('Phiên đăng nhập đã thay đổi.'))
    const existing = pending.current.get(key)
    if (existing) return existing
    revision.current += 1
    // Only a list snapshot started after all writes can supply the global unread count.
    const request = Promise.resolve().then(() => {
      assertSessionContext(context)
      return action()
    }).finally(() => {
      pending.current.delete(key)
      if (currentSession() && !pending.current.size) void refresh({ silent: true })
    })
    pending.current.set(key, request)
    return request
  }, [context, currentSession, refresh])

  const markRead = useCallback(async (id) => {
    assertSessionContext(context)
    const item = latestItems.current.find((entry) => entry.id === id)
    if (!item) throw new Error('Thông báo không còn trong danh sách.')
    if (item.isRead || confirmedIds.current.has(id)) return item
    return mutate(id, async () => {
      const updated = await notificationsApi.markRead(id)
      assertSessionContext(context)
      if (updated?.id !== id || updated.isRead !== true) throw new Error('Không thể xác nhận đã đọc thông báo.')
      confirmedIds.current.add(id)
      return updated
    })
  }, [context, mutate])

  const markAllRead = useCallback(() => mutate('all', () => notificationsApi.markAllRead()), [mutate])

  const value = useMemo(() => ({ ...state, refresh, markRead, markAllRead }), [state, refresh, markRead, markAllRead])
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
}
