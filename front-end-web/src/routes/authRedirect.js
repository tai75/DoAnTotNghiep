const ROLE_HOME = { CANDIDATE: '/jobs', RECRUITER: '/recruiter', ADMIN: '/admin' }

export function getRolePath(role) {
  return ROLE_HOME[role] || '/jobs'
}

function canReturnTo(path, role) {
  if (role === 'ADMIN') return path === '/admin' || path === '/settings'
  if (path === '/' || path === '/jobs' || /^\/jobs\/[^/]+$/.test(path)
    || path === '/companies' || /^\/companies\/[^/]+$/.test(path)
    || path === '/settings') return true
  if (role === 'RECRUITER') return ['/recruiter', '/recruiter/talent', '/recruiter/interviews', '/messages'].includes(path)
    || /^\/recruiter\/interviews\/[^/]+$/.test(path)
  if (role === 'CANDIDATE') {
    return ['/recommendations', '/profile', '/alerts', '/my-jobs', '/applications', '/saved-jobs', '/messages', '/invitations', '/interviews'].includes(path)
      || /^\/(invitations|interviews)\/[^/]+$/.test(path)
      || path === '/cv-builder' || path === '/cv-builder/drafts'
      || /^\/cv-builder\/drafts\/[0-9a-f-]{36}$/.test(path)
  }
  return false
}

export function getPostAuthDestination(role, returnTo) {
  const fallback = role === 'CANDIDATE' ? '/' : getRolePath(role)
  if (typeof returnTo !== 'string' || !returnTo.startsWith('/') || returnTo.startsWith('//')
    || /[\\\x00-\x1f\x7f]/.test(returnTo)) return fallback
  try {
    const url = new URL(returnTo, 'http://job-connect.local')
    if (url.origin !== 'http://job-connect.local' || !canReturnTo(url.pathname, role)) return fallback
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}
