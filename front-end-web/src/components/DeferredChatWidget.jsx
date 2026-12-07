import { lazy, Suspense, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../context/auth'
import './ChatWidget.css'

const ChatWidget = lazy(() => import('./ChatWidget'))

function ChatMark() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M20.5 11.5a7.9 7.9 0 0 1-8.2 7.5H9l-4.7 2 .8-4.2A7.2 7.2 0 0 1 4 11.5 7.9 7.9 0 0 1 12.2 4a7.9 7.9 0 0 1 8.3 7.5Z" /><path d="M8.5 11.5h.1m3.6 0h.1m3.6 0h.1" strokeWidth="2.4" /></svg>
}

function ChatLauncher({ userId, returnTo }) {
  const [requested, setRequested] = useState(false)
  if (!requested) return <div className="chat-widget"><button className="chat-toggle" type="button" onClick={() => setRequested(true)} aria-label="Mở trợ lý AI Job Connect" aria-expanded="false"><ChatMark /><span className="chat-toggle-label" aria-hidden="true">Trợ lý tìm việc</span></button></div>

  return <Suspense fallback={<div className="chat-widget"><button className="chat-toggle" type="button" aria-label="Đang tải trợ lý AI Job Connect" disabled><ChatMark /></button></div>}><ChatWidget userId={userId} returnTo={returnTo} mark={<ChatMark />} /></Suspense>
}

export default function DeferredChatWidget() {
  const { session, isLoading } = useAuth()
  const { pathname, search } = useLocation()
  const role = session?.user?.role
  const publicPage = pathname === '/' || /^\/(jobs|companies)(\/\d+)?\/?$/.test(pathname)
  const candidatePage = /^\/(profile|my-jobs|alerts|recommendations)\/?$/.test(pathname)
  if (isLoading || (role ? role !== 'CANDIDATE' || (!publicPage && !candidatePage) : !publicPage)) return null
  return <ChatLauncher key={`${session?.draftSessionId ?? role ?? 'guest'}:${pathname}`} userId={session?.user?.id} returnTo={pathname + search} />
}
