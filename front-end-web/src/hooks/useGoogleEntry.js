import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../services/api'
import { clearGoogleReturn, googleAuthorizationUrl, googleEnabled, googleReturnTo, markGoogleReturn } from '../routes/googleAuth'

export function requestGoogle(path, signal, body) {
  return apiRequest('/auth/google' + path, {
    signal,
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  }, path.endsWith('/complete') ? 201 : 200)
}

export async function withDeadline(controller, operation) {
  const timeout = window.setTimeout(() => controller.abort(), 15_000)
  try { return await operation(controller.signal) } finally { window.clearTimeout(timeout) }
}

export function useGoogleEntry(search, initialError) {
  const [state, setState] = useState(initialError)
  const request = useRef(null)
  useEffect(() => {
    clearGoogleReturn()
    function restoreFromHistory(event) {
      if (!event.persisted) return
      request.current?.abort()
      request.current = null
      clearGoogleReturn()
      setState(null)
    }
    window.addEventListener('pageshow', restoreFromHistory)
    return () => {
      request.current?.abort()
      request.current = null
      window.removeEventListener('pageshow', restoreFromHistory)
    }
  }, [])

  function goEmail() {
    request.current?.abort()
    request.current = null
    clearGoogleReturn()
    setState(null)
    window.requestAnimationFrame(() => document.getElementById('email-auth-field')?.focus())
  }

  async function start() {
    if (!googleEnabled || request.current) return
    const controller = new AbortController()
    request.current = controller
    setState('starting')
    try {
      const data = await withDeadline(controller, signal => requestGoogle('/start', signal, { returnTo: googleReturnTo(search) }))
      if (request.current !== controller || controller.signal.aborted) return
      const url = googleAuthorizationUrl(data?.authorizationUrl)
      if (!url) throw new Error('Invalid authorization destination')
      markGoogleReturn()
      window.location.assign(url)
    } catch (error) {
      if (request.current !== controller) return
      clearGoogleReturn()
      setState(error.status === 429 ? 'rate_limited' : [400, 403, 409, 415].includes(error.status) ? 'start_rejected' : 'unavailable')
      request.current = null
    }
  }

  return { state, start, goEmail }
}
