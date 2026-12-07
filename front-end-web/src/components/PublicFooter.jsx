import { Link } from 'react-router-dom'
import { useAuth } from '../context/auth'
import { getFooterSocialUrl } from './footerSocial'
import './PublicFooter.css'

const currentYear = new Date().getFullYear()

const socialPlatforms = [
  { id: 'facebook', name: 'Facebook', icon: 'facebook.png' },
  { id: 'instagram', name: 'Instagram', icon: 'instagram.svg' },
  { id: 'zalo', name: 'Zalo', icon: 'zalo.png' },
  { id: 'whatsapp', name: 'WhatsApp', icon: 'whatsapp.svg' }
].map((platform) => ({ ...platform, href: getFooterSocialUrl(platform.id) }))

const publicLinks = [
  { to: '/jobs', label: 'Tìm việc làm' },
  { to: '/companies', label: 'Khám phá doanh nghiệp' }
]

const roleLinks = {
  CANDIDATE: {
    title: 'Dành cho người tìm việc',
    links: [
      { to: '/profile', label: 'Hồ sơ cá nhân' },
      { to: '/my-jobs?tab=saved', label: 'Việc làm đã lưu' },
      { to: '/my-jobs?tab=applied', label: 'Đơn ứng tuyển' }
    ]
  },
  RECRUITER: {
    title: 'Dành cho nhà tuyển dụng',
    links: [
      { to: '/recruiter?section=jobs', label: 'Đăng tin tuyển dụng' },
      { to: '/recruiter?section=applications', label: 'Hồ sơ ứng tuyển' },
      { to: '/recruiter/talent', label: 'Tìm hồ sơ' },
      { to: '/recruiter?section=company', label: 'Hồ sơ doanh nghiệp' }
    ]
  },
  ADMIN: {
    title: 'Quản trị',
    links: [
      { to: '/admin?section=overview', label: 'Tổng quan hệ thống' },
      { to: '/admin?section=verification', label: 'Xác minh doanh nghiệp' },
      { to: '/admin?section=jobs', label: 'Duyệt tin tuyển dụng' },
      { to: '/admin?section=reports', label: 'Báo cáo vi phạm' }
    ]
  }
}

function FooterLinks({ title, links }) {
  return <nav className="public-footer-group" aria-label={title}>
    <h2>{title}</h2>
    <ul>{links.map(({ to, label }) => <li key={to}><Link to={to}>{label}</Link></li>)}</ul>
  </nav>
}

function FooterContact() {
  return <div className="public-footer-contact">
    <a className="public-footer-hotline" href="tel:0797510937">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 5a2 2 0 0 1 2-2h3l2 5-2.5 2a15 15 0 0 0 6.5 6.5l2-2.5 5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 5Z" />
      </svg>
      <span>Hotline hỗ trợ <strong>0797 510 937</strong></span>
    </a>
    <ul className="public-footer-social" aria-label="Mạng xã hội">
      {socialPlatforms.map(({ id, name, icon, href }) => {
        const logo = <img src={`${import.meta.env.BASE_URL}social/${icon}`} alt={name} width="32" height="32" />

        return <li key={id}>
          {href
            ? <a className="public-footer-social-icon" href={href} target="_blank" rel="noopener noreferrer">{logo}</a>
            : <span className="public-footer-social-icon">{logo}</span>}
        </li>
      })}
    </ul>
    {socialPlatforms.some(({ href }) => !href) &&
      <p className="public-footer-social-note">Các kênh mạng xã hội đang được cập nhật.</p>}
  </div>
}

export default function PublicFooter() {
  const { session } = useAuth()
  const role = session?.user?.role
  const group = roleLinks[role]
  const showDemoNote = import.meta.env.DEV || (
    import.meta.env.VITE_DEV_DEMO_FOOTER === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  )

  return <footer className="public-footer">
    <div className="public-footer-inner">
      <div className="public-footer-intro">
        <Link className="footer-brand" to="/" aria-label="Job Connect — Trang chủ"><span aria-hidden="true">JC</span><strong>Job Connect</strong></Link>
        <p>Job Connect giúp người tìm việc khám phá cơ hội nghề nghiệp và doanh nghiệp tìm hồ sơ phù hợp.</p>
        <FooterContact />
      </div>
      <FooterLinks title="Khám phá" links={publicLinks} />
      {group ? <FooterLinks title={group.title} links={group.links} /> : <FooterLinks title="Tham gia" links={[{ to: '/register', label: 'Tạo tài khoản' }, { to: '/login', label: 'Đăng nhập' }]} />}
      <div className="public-footer-bottom">
        <p>© {currentYear} Job Connect.</p>
        <span>{showDemoNote ? 'Dữ liệu tuyển dụng minh họa cho đồ án Job Connect.' : 'Nền tảng kết nối việc làm.'}</span>
      </div>
    </div>
  </footer>
}
