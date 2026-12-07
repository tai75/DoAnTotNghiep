import { useState } from 'react'
import { Button } from './ui'

export default function VerificationLicenseDownload({ request, onDownload }) {
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')

  async function download() {
    setDownloading(true)
    setError('')
    try {
      await onDownload(request.id, request.licenseFileName)
    } catch (failure) {
      setError(failure.message || 'Không thể tải giấy phép kinh doanh.')
    } finally {
      setDownloading(false)
    }
  }

  return <>
    <Button variant="outline" className="ui-button-compact" onClick={download} disabled={downloading}>
      {downloading ? 'Đang tải…' : 'Tải xuống giấy phép'}
    </Button>
    {error && <span className="ui-field-error" role="alert">{error}</span>}
  </>
}
