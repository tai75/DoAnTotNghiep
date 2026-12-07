// Chỉ điền URL các kênh chính thức của Job Connect.
const footerSocialUrls = {
  facebook: '',
  instagram: '',
  zalo: '',
  whatsapp: ''
}

const accountPath = /^\/[\w.-]+\/?$/

export function getFooterSocialUrl(platform, value = footerSocialUrls[platform]) {
  const input = typeof value === 'string' ? value.trim() : ''
  if (!/^https:\/\/[^/]/i.test(input) || /[\s\\]/.test(input)) return null

  let url
  try {
    url = new URL(input)
  } catch {
    return null
  }

  const { protocol, username, password, port, hostname, pathname, searchParams } = url
  if (protocol !== 'https:' || username || password || port) return null

  switch (platform) {
    case 'facebook':
      if (hostname !== 'facebook.com' && hostname !== 'www.facebook.com') return null
      if (pathname === '/profile.php') return /^\d+$/.test(searchParams.get('id')) ? url.href : null
      if (/^\/people\/[\w.-]+\/\d+\/?$/.test(pathname)) return url.href
      return accountPath.test(pathname) && !/\.(?:php|html?)\/?$/i.test(pathname) ? url.href : null
    case 'instagram':
      return /^(www\.)?instagram\.com$/.test(hostname) && accountPath.test(pathname) ? url.href : null
    case 'zalo':
      return hostname === 'zalo.me' && accountPath.test(pathname) ? url.href : null
    case 'whatsapp':
      if (hostname === 'wa.me' && /^\/(?:\d+|message\/[a-z\d]+)\/?$/i.test(pathname)) return url.href
      if (hostname === 'api.whatsapp.com' && pathname === '/send' && /^\d+$/.test(searchParams.get('phone'))) return url.href
      return /^(www\.)?whatsapp\.com$/.test(hostname) && /^\/channel\/[a-z\d]+\/?$/i.test(pathname) ? url.href : null
    default:
      return null
  }
}
