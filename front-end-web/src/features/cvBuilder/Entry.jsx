import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { cvApi } from './api'
import { BUILDER, DRAFTS } from './model'
import './cvBuilder.css'

export default function CvBuilderEntry() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    cvApi.catalog(controller.signal).then(catalog => {
      if (!controller.signal.aborted) setAvailable(catalog.schemaVersion === 1)
    }).catch(() => {})
    return () => controller.abort()
  }, [])
  if (!available) return null
  return <section className="cv-entry cv-panel">
    <div><h2>Tạo CV với Job Connect</h2><p>Chọn mẫu, chỉnh sửa nội dung và lưu CV vào kho khi sẵn sàng.</p></div>
    <div className="cv-actions"><Link className="ui-button ui-button-secondary" to={DRAFTS}>Bản nháp của tôi</Link>
      <Link className="ui-button ui-button-primary" to={BUILDER}>Tạo CV mới</Link></div>
  </section>
}
