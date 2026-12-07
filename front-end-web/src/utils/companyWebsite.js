const websiteError = 'Trang web không hợp lệ. Hãy nhập tên miền như demo.com hoặc URL bắt đầu bằng https://.'

export function normalizeCompanyWebsite(value) {
  const input = String(value ?? '').trim()
  if (!input) return { value: undefined, error: '' }

  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`
  try {
    const url = new URL(candidate)
    if (!['http:', 'https:'].includes(url.protocol) || candidate.length > 255 || !url.hostname.includes('.')
      || url.hostname.startsWith('.') || url.hostname.endsWith('.')
      || url.username || url.password || /[\s\\]/.test(input)) {
      return { value: undefined, error: websiteError }
    }
    return { value: candidate, error: '' }
  } catch {
    return { value: undefined, error: websiteError }
  }
}
