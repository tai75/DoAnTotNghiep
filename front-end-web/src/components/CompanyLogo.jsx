import { useState } from 'react'

const ASSET_URL = (import.meta.env.VITE_ASSET_URL || '').replace(/\/$/, '')

export default function CompanyLogo({ company, className, decorative = false, fallbackAs: Fallback = 'span', fallbackClassName, assetUrl = ASSET_URL }) {
  const url = company?.logoUrl
  const source = url ? `${assetUrl}${url}` : ''
  const [failedSource, setFailedSource] = useState('')
  const [wideSource, setWideSource] = useState('')
  const initial = company?.name?.trim().charAt(0).toUpperCase() || 'J'

  if (!source || failedSource === source) {
    return <Fallback className={[className, fallbackClassName].filter(Boolean).join(' ')} aria-hidden="true">{initial}</Fallback>
  }

  return <img
    data-company-logo
    data-wide-logo={wideSource === source ? '' : undefined}
    className={className}
    src={source}
    alt={decorative ? '' : `Logo ${company?.name || 'doanh nghiệp'}`}
    onLoad={({ currentTarget: image }) => {
      if (image.naturalWidth >= 2 * image.naturalHeight) setWideSource(source)
    }}
    onError={() => setFailedSource(source)}
  />
}
