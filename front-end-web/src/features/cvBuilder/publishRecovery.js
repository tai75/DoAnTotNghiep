import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { captureSessionContext, cvPublishSessionScope, isCurrentSession } from '../../services/api'
import { cvApi } from './api'
import { validPublishLifecycle } from '../../utils/resumeLibrary'

export const PublishRecoveryContext = createContext(null)
export const publishEnabled = import.meta.env.VITE_CV_BUILDER_EXPORT_ENABLED === 'true' &&
  import.meta.env.VITE_CV_BUILDER_PUBLISH_ENABLED === 'true'
const STORAGE = 'jc.cv-publish.v1'
const uuid = version => new RegExp(`^[0-9a-f]{8}-[0-9a-f]{4}-${version}[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
const artifactId = uuid(4)
const operationId = uuid(7)
const states = new Set(['PENDING', 'COMMITTED', 'FAILED', 'UNKNOWN'])

function readStorage(scope) {
  const raw = sessionStorage.getItem(STORAGE)
  const value = raw && JSON.parse(raw)
  return value?.scope === scope ? value.pointers : {}
}

function selectScope(scope) {
  const raw = sessionStorage.getItem(STORAGE)
  if (raw && JSON.parse(raw)?.scope !== scope) sessionStorage.removeItem(STORAGE)
}

export function clearPublishRecoveryStorage() {
  if (!publishEnabled) return
  try { sessionStorage.removeItem(STORAGE) }
  catch { /* Access stays scoped when storage is unavailable. */ }
}

export function usePublishRecoverySession(owner, sessionId) {
  const memory = useMemo(() => owner && sessionId ? new Map() : null, [owner, sessionId])
  const [resolved, setResolved] = useState(null)
  useEffect(() => {
    if (!publishEnabled || !owner || !sessionId) return undefined
    const context = captureSessionContext()
    let active = true
    cvPublishSessionScope(owner).then(scope => {
      if (!active || !isCurrentSession(context)) return
      if (scope) selectScope(scope)
      setResolved({ sessionId, scope, context })
    }).catch(() => {
      if (active && isCurrentSession(context)) setResolved({ sessionId, scope: null, context })
    })
    return () => { active = false }
  }, [owner, sessionId])
  const scope = resolved?.sessionId === sessionId ? resolved.scope : undefined
  const context = resolved?.sessionId === sessionId ? resolved.context : null
  return useMemo(() => ({ memory, scope, context }), [memory, scope, context])
}

function validateReceipt(receipt, pointer) {
  if (receipt?.operationId !== pointer.key || !states.has(receipt.status) ||
    (receipt.artifactId === undefined ? receipt.status !== 'UNKNOWN' : receipt.artifactId !== pointer.artifactId) ||
    (receipt.status === 'COMMITTED' && (typeof receipt.resumeDeleted !== 'boolean' ||
      (receipt.resumeDeleted ? receipt.resumeId !== null : !Number.isSafeInteger(receipt.resumeId) || receipt.resumeId <= 0) ||
      !validPublishLifecycle(receipt.resumeLifecycle, receipt.resumeDeleted)))) {
    throw new Error('Không khớp biên nhận của lần lưu.')
  }
  return receipt
}

export function usePublishRecovery(draftId) {
  const session = useContext(PublishRecoveryContext)
  const scope = session?.scope
  const context = session?.context
  const request = useRef(null)
  const [record, setRecord] = useState(null)
  const recordKey = scope && draftId ? `${scope}/${draftId}` : null
  const current = record?.recordKey === recordKey ? record : null
  const pointer = current?.pointer
  const receipt = current?.receipt
  const operation = pointer && session?.memory?.get(draftId)

  useEffect(() => {
    if (!recordKey) return undefined
    const controller = new AbortController()
    async function restore() {
      if (!isCurrentSession(context)) return
      let saved
      try {
        saved = readStorage(scope)[draftId] || null
        if (saved && (!artifactId.test(saved.artifactId) || !operationId.test(saved.key))) throw new Error('Invalid pointer')
      } catch {
        setRecord({ recordKey, unavailable: true })
        return
      }
      setRecord({ recordKey, pointer: saved, busy: Boolean(saved) })
      if (saved) {
        request.current = controller
        const timer = setTimeout(() => controller.abort(new Error('Recovery timeout')), 12000)
        try {
          const result = validateReceipt(await cvApi.publishRecovery(draftId, saved, scope, controller.signal), saved)
          if (!controller.signal.aborted && isCurrentSession(context)) setRecord({ recordKey, pointer: saved, receipt: result })
        } catch (error) {
          if (request.current === controller && isCurrentSession(context)) setRecord({ recordKey, pointer: saved, receipt: { status: 'UNKNOWN' }, unconfirmed: error.status !== 404 })
        } finally {
          clearTimeout(timer)
          if (request.current === controller) request.current = null
        }
      }
    }
    // Run after commit so Strict Mode cleanup can cancel an obsolete lookup.
    Promise.resolve().then(() => { if (!controller.signal.aborted) return restore() })
    return () => { controller.abort(); request.current?.abort(); request.current = null }
  }, [context, draftId, recordKey, scope])

  function remember(item) {
    if (!isCurrentSession(context) || !current || current.unavailable || pointer) throw new Error('Hãy đối soát lần lưu đang có trước.')
    const pending = { key: item.key, artifactId: item.artifactId }
    const pointers = { ...readStorage(scope), [draftId]: pending }
    sessionStorage.setItem(STORAGE, JSON.stringify({ scope, pointers }))
    session.memory.set(draftId, item)
    setRecord({ recordKey, pointer: pending })
  }

  function clear(key, resolved) {
    if (!isCurrentSession(context)) return false
    const pointers = readStorage(scope)
    if (pointers[draftId]?.key !== key) return false
    delete pointers[draftId]
    if (Object.keys(pointers).length) sessionStorage.setItem(STORAGE, JSON.stringify({ scope, pointers }))
    else sessionStorage.removeItem(STORAGE)
    session.memory.delete(draftId)
    setRecord({ recordKey, resolved })
    return true
  }

  async function check(fence = false, pending = pointer) {
    if (!isCurrentSession(context) || !pending || request.current) return
    pending = { key: pending.key, artifactId: pending.artifactId }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('Recovery timeout')), 12000)
    request.current = controller
    setRecord({ recordKey, pointer: pending, receipt, busy: true })
    try {
      const result = fence ? await cvApi.fencePublish(draftId, pending.artifactId, pending.key, scope, controller.signal) :
        await cvApi.publishRecovery(draftId, pending, scope, controller.signal)
      if (!controller.signal.aborted && isCurrentSession(context)) setRecord({ recordKey, pointer: pending, receipt: validateReceipt(result, pending) })
    } catch (error) {
      if (request.current === controller && isCurrentSession(context)) setRecord({ recordKey, pointer: pending, receipt: { status: 'UNKNOWN' }, unconfirmed: error.status !== 404 })
    } finally {
      clearTimeout(timer)
      if (request.current === controller) request.current = null
    }
  }

  function acknowledge() {
    try { clear(pointer.key, receipt) }
    catch { setRecord({ ...current, unavailable: true }) }
  }

  return { scope, pointer, receipt, resolved: current?.resolved, operation: operation?.key === pointer?.key ? operation : null,
    busy: current?.busy, unconfirmed: current?.unconfirmed, unavailable: scope === null || current?.unavailable,
    canBegin: Boolean(current && !pointer && !current.unavailable), remember, clear, check, acknowledge }
}
