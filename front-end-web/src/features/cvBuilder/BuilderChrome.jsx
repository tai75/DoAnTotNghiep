import { Link } from 'react-router-dom'
import { Button } from '../../components/ui'
import { BUILDER, DRAFTS, PROFILE } from './model'

export function BuilderCrumb({ current }) {
  return <nav className="cv-crumb" aria-label="Đường dẫn">
    <Link to={PROFILE}>Hồ sơ</Link><span aria-hidden="true">›</span>
    {current === 'Thư viện mẫu' ? <span aria-current="page">Thư viện mẫu</span> :
      <><Link to={BUILDER}>Thư viện mẫu</Link><span aria-hidden="true">›</span>
        {current === 'Bản nháp của tôi' ? <span aria-current="page">{current}</span> :
          <><Link to={DRAFTS}>Bản nháp của tôi</Link><span aria-hidden="true">›</span><span aria-current="page">{current}</span></>}
      </>}
  </nav>
}

export function BuilderLoad({ unavailable, error, loading, onRetry }) {
  if (loading) return <div className="cv-panel cv-message" role="status">Đang tải…</div>
  if (unavailable) return <div className="cv-panel cv-message"><h2>Chưa thể mở Trình tạo CV</h2><Link to={PROFILE}>Quay về kho CV</Link></div>
  return <div className="cv-panel cv-message" role="alert"><h2>Không thể tải dữ liệu</h2><p>{error?.message}</p>
    <Button variant="secondary" onClick={onRetry}>Thử lại</Button></div>
}
