import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { assertSessionContext, authApi, captureSessionContext, isCurrentSession, setAccessToken, setUnauthorizedHandler } from '../services/api'
import { AuthContext } from './auth'
import { endCurrentSession } from './logoutSession'
import { beginJobEditDraftSession, clearJobEditDraftSession } from '../utils/jobEditDraftMemory'
import { hasGoogleReturn } from '../routes/googleAuth'
import { clearPublishRecoveryStorage } from '../features/cvBuilder/publishRecovery'

let restoreSessionPromise = null

function restoreSession() {
  if (!restoreSessionPromise) {
    const controller = hasGoogleReturn() ? new AbortController() : null
    const deadline = controller ? window.setTimeout(() => controller.abort(), 15_000) : null
    restoreSessionPromise = authApi.refresh(controller?.signal, ({ user, token }) => ({
      user, context: setAccessToken(token, { replace: true })
    })).finally(() => {
      if (deadline !== null) window.clearTimeout(deadline)
      restoreSessionPromise = null
    })
  }
  return restoreSessionPromise
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [logoutFailure, setLogoutFailure] = useState(null)
  const logoutFlight = useRef(null)

  const resetPrivateState = useCallback(() => {
    clearJobEditDraftSession()
    clearPublishRecoveryStorage()
    setSession(null)
  }, [])

  const invalidate = useCallback(() => {
    setAccessToken(null, { replace: true })
    resetPrivateState()
  }, [resetPrivateState])

  useEffect(() => {
    let active = true
    setUnauthorizedHandler(resetPrivateState)
    restoreSession()
      .then(({ user, context }) => {
        if (!active || !isCurrentSession(context)) return
        setSession({ user, context, draftSessionId: beginJobEditDraftSession(user.id) })
      })
      .catch(() => { /* Bootstrap has no accepted session to replace. */ })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
      setUnauthorizedHandler(null)
    }
  }, [resetPrivateState])

  const adoptSession = useCallback(({ user, token }) => {
    const previous = captureSessionContext()
    const context = setAccessToken(token, { replace: true })
    if (previous.sid && (previous.sid !== context.sid || previous.userId !== context.userId)) clearPublishRecoveryStorage()
    setLogoutFailure(null)
    setSession({ user, context, draftSessionId: beginJobEditDraftSession(user.id) })
    return user
  }, [])

  const login = useCallback((payload, isRegister = false) =>
    (isRegister ? authApi.register : authApi.login)(payload, adoptSession), [adoptSession])

  const completeGoogle = useCallback((payload, signal) => authApi.completeGoogle(payload, signal, data => ({
    user: adoptSession(data), returnTo: data.returnTo
  })), [adoptSession])

  const clearSession = useCallback(() => {
    if (!session || isCurrentSession(session.context)) invalidate()
  }, [invalidate, session])

  const logout = useCallback(() => {
    const context = session?.context ?? captureSessionContext()
    if (logoutFlight.current?.context === context) return logoutFlight.current.promise
    const operation = { context }
    let ended
    const clear = () => {
      if (ended) return
      assertSessionContext(context)
      invalidate()
      ended = captureSessionContext()
    }
    logoutFlight.current = operation
    operation.promise = endCurrentSession({
      hasSession: Boolean(session),
      logoutRequest: () => {
        assertSessionContext(context)
        return authApi.logout(clear)
      },
      clearSession: clear
    }).then(result => {
      if (isCurrentSession(ended ?? context)) setLogoutFailure(result.ok ? null : result)
      return result
    }).finally(() => {
      if (logoutFlight.current === operation) logoutFlight.current = null
    })
    return operation.promise
  }, [invalidate, session])

  const updateSessionUser = useCallback((user) => {
    setSession(current => current && current.context === session?.context && isCurrentSession(current.context)
      ? { ...current, user: { ...current.user, ...user } } : current)
  }, [session])

  const value = useMemo(() => ({
    session,
    isLoading,
    logoutFailure,
    completeGoogle,
    login,
    logout,
    clearSession,
    updateSessionUser
  }), [session, isLoading, logoutFailure, completeGoogle, login, logout, clearSession, updateSessionUser])

  return <AuthContext.Provider value={value}>
    <Fragment key={session?.context.generation ?? 'guest'}>{children}</Fragment>
  </AuthContext.Provider>
}
