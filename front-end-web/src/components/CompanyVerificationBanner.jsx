import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { recruiterApi } from '../services/api'

const labels = {
  UNVERIFIED: 'Chưa xác minh',
  PENDING: 'Đang chờ duyệt',
  REJECTED: 'Đã bị từ chối'
}

export function CompanyVerificationBanner({ company, requests = [], historyError }) {
  const verificationStatus = company?.verificationStatus
  if (company?.status !== 'ACTIVE' || !labels[verificationStatus]) return null

  const latest = requests[0]
  return <section className="company-verification-banner" aria-live="polite">
    <div><strong>Trạng thái doanh nghiệp: {labels[verificationStatus]}</strong><p>{verificationStatus === 'PENDING'
      ? 'Hồ sơ đang được xét duyệt. Bạn vẫn có thể lưu tin nháp trong lúc chờ.'
      : 'Bạn có thể cập nhật hồ sơ công ty và lưu tin nháp. Chỉ doanh nghiệp đã xác minh mới được gửi tin duyệt hoặc truy cập dữ liệu riêng tư của người tìm việc.'}</p>{verificationStatus === 'REJECTED' && latest?.status === 'REJECTED' && latest.rejectionReason && <p>Lý do từ chối: {latest.rejectionReason}</p>}{historyError && <small role="alert">{historyError}</small>}</div>
    <Link to="/recruiter?section=company">Xem hồ sơ công ty</Link>
  </section>
}

export default function StandaloneCompanyVerificationBanner({ user }) {
  const [company, setCompany] = useState(null)
  const [requests, setRequests] = useState([])
  const [error, setError] = useState('')

  useEffect(() => {
    if (user?.role !== 'RECRUITER') return
    let active = true
    recruiterApi.company().then(async (currentCompany) => {
      if (!active) return
      setCompany(currentCompany)
      if (currentCompany.verificationStatus !== 'REJECTED') return
      try {
        const history = await recruiterApi.verificationRequests()
        if (active) setRequests(history)
      } catch {
        if (active) setError('Không thể tải lý do từ chối. Vui lòng tải lại trang.')
      }
    }).catch(() => {})
    return () => { active = false }
  }, [user?.role])

  return <CompanyVerificationBanner company={company} requests={requests} historyError={error} />
}
