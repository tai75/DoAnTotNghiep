import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Avatar } from './ui'
import { messagesApi } from '../services/api'
import NotificationCenter from './NotificationCenter'
import StandaloneCompanyVerificationBanner, { CompanyVerificationBanner } from './CompanyVerificationBanner'
import PublicFooter from './PublicFooter'
import './AppShell.css'
import './RoleWorkspace.css'

const roleLinks = {
  CANDIDATE: [{ to: '/jobs', label: 'Việc làm', icon: '⌕' }, { to: '/companies', label: 'Doanh nghiệp', icon: '▦', showInBottomNav: false }, { to: '/my-jobs', label: 'Việc của tôi', icon: '▣' }, { to: '/interviews', label: 'Phỏng vấn', icon: '◷' }, { to: '/invitations', label: 'Lời mời', icon: '✉' }],
  RECRUITER: [{ to: '/recruiter', label: 'Trung tâm', icon: '▤' }, { to: '/recruiter/interviews', label: 'Phỏng vấn', icon: '◷' }, { to: '/recruiter/talent', label: 'Tìm hồ sơ', icon: '⌕' }],
  ADMIN: [{ to: '/admin', label: 'Tổng quan', icon: '▤' }]
}
const publicLinks = [{ to: '/', label: 'Trang chủ', icon: '⌂' }, { to: '/jobs', label: 'Việc làm', icon: '⌕' }, { to: '/companies', label: 'Doanh nghiệp', icon: '▦' }]

const workspaceSections = {
  RECRUITER: [['dashboard', 'Tổng quan', '▤'], ['jobs', 'Tin tuyển dụng', '▣'], ['applications', 'Hồ sơ ứng tuyển', '♙'], ['company', 'Hồ sơ doanh nghiệp', '▦']].map(([section, label, icon]) => ({ to: `/recruiter?section=${section}`, label, icon })).concat([{ to: '/recruiter/talent', label: 'Tìm hồ sơ', icon: '⌕' }, { to: '/recruiter/interviews', label: 'Phỏng vấn', icon: '▷' }]),
  ADMIN: [['overview', 'Tổng quan', '▤'], ['verification', 'Xác minh doanh nghiệp', '◈'], ['jobs', 'Tin tuyển dụng', '▣'], ['companies', 'Doanh nghiệp', '▦'], ['reports', 'Báo cáo vi phạm', '⚑'], ['users', 'Tài khoản', '♙'], ['reviews', 'Đánh giá', '☆'], ['audit', 'Nhật ký kiểm toán', '≡']].map(([section, label, icon]) => ({ to: `/admin?section=${section}`, label, icon }))
}

export default function AppShell({ user, logout, companyVerification, children }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [unreadMessages, setUnreadMessages] = useState(0)
  const menuRef = useRef(null)
  const accountToggleRef = useRef(null)
  const drawerTriggerRef = useRef(null)
  const drawerCloseRef = useRef(null)
  const userRole = user?.role
  const canUseMessages = ['CANDIDATE', 'RECRUITER'].includes(userRole)
  const links = user ? roleLinks[userRole] : publicLinks
  const mobileLinks = links.filter((link) => link.showInBottomNav !== false)
  const drawerLinks = userRole === 'CANDIDATE'
    ? [...links, { to: '/recommendations', label: 'Việc làm gợi ý', icon: '⌕' }, { to: '/cv-builder', label: 'Trình tạo CV', icon: '▤' }]
    : workspaceSections[userRole] || links
  const workspace = workspaceSections[userRole]
  const profilePath = userRole === 'CANDIDATE' ? '/profile' : userRole === 'RECRUITER' ? '/recruiter' : '/admin'
  const queryParams = new URLSearchParams(location.search)
  const onProfilePath = location.pathname === profilePath
  const profileSection = queryParams.get('section')
  const centerOverview = userRole === 'ADMIN' ? 'overview' : 'dashboard'
  const profileCurrent = onProfilePath
    ? (workspace && profileSection && profileSection !== centerOverview ? 'location' : 'page')
    : undefined
  function openDrawer(event) {
    drawerTriggerRef.current = event.currentTarget
    setDrawerOpen(true)
  }

  const loginPath = `/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`
  const isActiveLink = (to) => {
    const [pathname, query] = to.split('?')
    const currentSection = queryParams.get('section')
    if (query) {
      const targetSection = new URLSearchParams(query).get('section')
      return location.pathname === pathname && (currentSection === targetSection || (!currentSection && (targetSection === 'overview' || targetSection === 'dashboard')))
    }
    if (pathname === '/recruiter') return location.pathname === pathname
    if (pathname === '/admin') return location.pathname === pathname && (!currentSection || currentSection === 'overview')
    return location.pathname === pathname || (pathname !== '/' && location.pathname.startsWith(`${pathname}/`))
  }

  useEffect(() => {
    if (!drawerOpen) return undefined
    const previousOverflow = document.body.style.overflow
    const drawerTrigger = drawerTriggerRef.current
    const background = [...document.querySelectorAll('.app-header, .app-content, .app-mobile-nav, .chat-widget')]
    const previousInert = background.map((element) => element.inert)
    background.forEach((element) => { element.inert = true })
    document.body.style.overflow = 'hidden'
    document.body.classList.add('app-drawer-open')
    const frame = window.requestAnimationFrame(() => drawerCloseRef.current?.focus())
    const keepFocusInDrawer = (event) => {
      if (event.key !== 'Tab') return
      const focusable = [...document.querySelectorAll('#app-mobile-drawer a, #app-mobile-drawer button, #app-mobile-drawer input')]
      const first = focusable[0]
      const last = focusable.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', keepFocusInDrawer)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', keepFocusInDrawer)
      document.body.style.overflow = previousOverflow
      document.body.classList.remove('app-drawer-open')
      background.forEach((element, index) => { element.inert = previousInert[index] })
      drawerTrigger?.focus()
    }
  }, [drawerOpen])

  useEffect(() => {
    if (!['CANDIDATE', 'RECRUITER'].includes(userRole)) return undefined
    let stopped = false
    let inFlight = false
    const loadUnread = async () => {
      if (stopped || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const { count } = await messagesApi.unreadCount()
        if (!stopped) setUnreadMessages(count)
      } catch (error) {
        if (!stopped && [401, 403].includes(error.status)) {
          stopped = true
          window.clearInterval(timer)
        }
      } finally { inFlight = false }
    }
    const timer = window.setInterval(loadUnread, 30000)
    loadUnread()
    window.addEventListener('messages-read', loadUnread)
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener('messages-read', loadUnread)
    }
  }, [userRole])

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        setDrawerOpen(false)
      }
    }
    const closeOnOutsideClick = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false)
    }
    document.addEventListener('keydown', closeOnEscape)
    document.addEventListener('mousedown', closeOnOutsideClick)
    return () => {
      document.removeEventListener('keydown', closeOnEscape)
      document.removeEventListener('mousedown', closeOnOutsideClick)
    }
  }, [])

  function submitSearch(event) {
    event.preventDefault()
    navigate(search.trim() ? `/jobs?search=${encodeURIComponent(search.trim())}` : '/jobs')
  }

  return <div className={`app-shell${workspaceSections[userRole] ? ' app-shell-workspace' : ''}`}>
    <a className="app-skip-link" href="#app-main-content">Bỏ qua điều hướng</a>
    <header className="app-header">
      <div className={`app-header-inner${user ? ' is-authenticated' : ''}${userRole === 'CANDIDATE' ? ' is-candidate' : ''}`}>
        <button className="app-menu-toggle" type="button" aria-label="Mở menu điều hướng" title="Mở menu điều hướng" aria-controls="app-mobile-drawer" aria-expanded={drawerOpen} onClick={openDrawer}><span aria-hidden="true">☰</span></button>
        <Link className="app-brand" to="/"><span className="app-brand-mark">JC</span><span className="app-brand-name">Job Connect</span></Link>
        <form className="app-search" onSubmit={submitSearch} role="search"><span aria-hidden="true">⌕</span><input aria-label="Tìm kiếm việc làm" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tìm việc làm, kỹ năng..." /></form>
        <nav className="app-nav" aria-label="Điều hướng chính">{links.map((link) => <Link className={isActiveLink(link.to) ? 'active' : ''} aria-current={isActiveLink(link.to) ? 'page' : undefined} key={link.to} to={link.to}><span aria-hidden="true">{link.icon}</span>{link.label}</Link>)}</nav>
        <div className="app-actions">
          {user ? <><NotificationCenter user={user} />{canUseMessages && <Link className="app-action-button" to="/messages" aria-label={`Tin nhắn${unreadMessages ? `, ${unreadMessages} chưa đọc` : ''}`} title="Tin nhắn"><span aria-hidden="true">✉</span>{unreadMessages > 0 && <b>{unreadMessages > 9 ? '9+' : unreadMessages}</b>}</Link>}
            <div className="app-account" ref={menuRef} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false) }} onKeyDown={(event) => { if (event.key === 'Escape' && menuOpen) { setMenuOpen(false); accountToggleRef.current?.focus() } }}>
              <button ref={accountToggleRef} className="app-account-button" type="button" aria-label={menuOpen ? 'Đóng menu tài khoản' : 'Mở menu tài khoản'} title="Menu tài khoản" aria-expanded={menuOpen} onClick={() => setMenuOpen((current) => !current)}><Avatar name={user.fullName} size="sm" /><span>{user.fullName}</span><span className="app-account-chevron" aria-hidden="true">⌄</span></button>
              {menuOpen && <div className="app-account-menu">
                <div className="app-account-menu-heading"><strong>{user.fullName}</strong><small>{user.email}</small></div>
                <Link to={profilePath} aria-current={profileCurrent} onClick={() => setMenuOpen(false)}>{userRole === 'CANDIDATE' ? 'Hồ sơ của tôi' : userRole === 'RECRUITER' ? 'Trung tâm tuyển dụng' : 'Trung tâm điều hành'}</Link>
                {userRole === 'CANDIDATE' && <>
                  <Link to="/my-jobs?tab=saved" aria-current={location.pathname === '/my-jobs' && queryParams.get('tab') !== 'applied' ? 'page' : undefined} onClick={() => setMenuOpen(false)}>Việc làm đã lưu</Link>
                  <Link to="/my-jobs?tab=applied" aria-current={location.pathname === '/my-jobs' && queryParams.get('tab') === 'applied' ? 'page' : undefined} onClick={() => setMenuOpen(false)}>Việc đã ứng tuyển</Link>
                </>}
                <Link to="/settings" aria-current={isActiveLink('/settings') ? 'page' : undefined} onClick={() => setMenuOpen(false)}>Cài đặt tài khoản</Link>
                <button type="button" className="app-account-logout" onClick={logout}>Đăng xuất</button>
              </div>}
            </div>
          </> : <><Link className="app-login-link" to={loginPath}>Đăng nhập</Link><Link className="app-register-link" to="/register">Đăng ký</Link></>}
        </div>
      </div>
    </header>
    {drawerOpen && <div className="app-drawer-layer"><button className="app-drawer-overlay" type="button" aria-label="Đóng menu điều hướng" onClick={() => setDrawerOpen(false)} /><aside className="app-mobile-drawer" id="app-mobile-drawer" role="dialog" aria-modal="true" aria-label="Menu điều hướng"><div className="app-drawer-heading"><Link className="app-brand" onClick={() => setDrawerOpen(false)} to="/"><span className="app-brand-mark">JC</span><span>Job Connect</span></Link><button ref={drawerCloseRef} type="button" className="app-drawer-close" aria-label="Đóng menu" onClick={() => setDrawerOpen(false)}>×</button></div><form className="app-drawer-search" onSubmit={(event) => { setDrawerOpen(false); submitSearch(event) }} role="search"><input aria-label="Tìm kiếm việc làm" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tìm việc làm, kỹ năng..." /><button type="submit">Tìm</button></form><nav aria-label="Điều hướng vai trò">{drawerLinks.map((link) => <Link className={isActiveLink(link.to) ? 'active' : ''} aria-current={isActiveLink(link.to) ? 'page' : undefined} key={`${link.to}-drawer`} onClick={() => setDrawerOpen(false)} to={link.to}><span aria-hidden="true">{link.icon}</span>{link.label}</Link>)}{canUseMessages && <Link to="/messages" onClick={() => setDrawerOpen(false)}><span aria-hidden="true">✉</span>Tin nhắn{unreadMessages > 0 && <b>{unreadMessages}</b>}</Link>}{user?.role === 'CANDIDATE' && <Link to="/alerts" onClick={() => setDrawerOpen(false)}><span aria-hidden="true">◇</span>Thông báo việc làm</Link>}</nav><div className="app-drawer-account">{user ? <><Link to={profilePath} onClick={() => setDrawerOpen(false)}><Avatar name={user.fullName} size="sm" /><span><strong>{user.fullName}</strong><small>Hồ sơ tài khoản</small></span></Link><Link to="/settings" onClick={() => setDrawerOpen(false)}>Cài đặt tài khoản</Link><button type="button" onClick={logout}>Đăng xuất</button></> : <><Link to={loginPath} onClick={() => setDrawerOpen(false)}>Đăng nhập</Link><Link to="/register" onClick={() => setDrawerOpen(false)}>Tạo tài khoản</Link></>}</div></aside></div>}
    {userRole === 'RECRUITER' && (companyVerification
      ? <CompanyVerificationBanner {...companyVerification} />
      : <StandaloneCompanyVerificationBanner key={user.id} user={user} />)}
    {workspace ? <div className="role-workspace-layout"><aside className="role-workspace-sidebar" aria-label={userRole === 'ADMIN' ? 'Khu vực quản trị' : 'Khu vực tuyển dụng'}><nav aria-label={userRole === 'ADMIN' ? 'Điều hướng quản trị' : 'Điều hướng tuyển dụng'}>{workspace.map((link) => <Link key={link.to} to={link.to} className={isActiveLink(link.to) ? 'active' : ''} aria-current={isActiveLink(link.to) ? 'page' : undefined}><span aria-hidden="true">{link.icon}</span>{link.label}</Link>)}{canUseMessages && <Link to="/messages" className={isActiveLink('/messages') ? 'active' : ''} aria-current={isActiveLink('/messages') ? 'page' : undefined}><span aria-hidden="true">✉</span>Tin nhắn</Link>}</nav><div className="role-workspace-sidebar-footer"><Link to="/settings" className={isActiveLink('/settings') ? 'active' : ''} aria-current={isActiveLink('/settings') ? 'page' : undefined}><span aria-hidden="true">⚙︎</span>Cài đặt tài khoản</Link><button type="button" onClick={logout}><span aria-hidden="true">⇥</span>Đăng xuất</button></div></aside><div className="app-content" id="app-main-content" tabIndex={-1}>{children}</div></div> : <div className="app-content" id="app-main-content" tabIndex={-1}>{children}<PublicFooter /></div>}
    <nav className="app-mobile-nav" aria-label="Điều hướng di động">{mobileLinks.map((link) => <Link className={isActiveLink(link.to) ? 'active' : ''} aria-current={isActiveLink(link.to) ? 'page' : undefined} key={`${link.to}-mobile`} to={link.to}><span aria-hidden="true">{link.icon}</span>{link.label}</Link>)}{user ? <button type="button" aria-controls="app-mobile-drawer" aria-expanded={drawerOpen} onClick={openDrawer}><Avatar name={user.fullName} size="sm" /><span>{workspaceSections[userRole] ? 'Menu' : 'Tài khoản'}</span></button> : <Link to={loginPath}><span aria-hidden="true">⇥</span>Đăng nhập</Link>}</nav>
  </div>
}
