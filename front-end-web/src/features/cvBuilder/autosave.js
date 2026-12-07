import { compile, operationKey } from './model.js'

export function draftSaver(initial, transport, { delay = 1500, makeKey = operationKey, onState = () => {} } = {}) {
  let state = { form: { ...initial, months: {} }, revision: initial.revision, generation: 0, acknowledged: 0, status: 'saved', error: null }
  let pending
  let request
  let timer
  let enabled = true
  const unsaved = () => state.generation !== state.acknowledged || Boolean(pending)
  function change(values) {
    state = { ...state, ...values }
    if (enabled) onState(state)
  }
  function schedule() {
    clearTimeout(timer)
    if (enabled && state.status === 'dirty') timer = setTimeout(() => { save().catch(() => {}) }, delay)
  }
  function edit(updater) {
    const form = updater(state.form)
    if (form === state.form) return
    const hold = ['conflict', 'error'].includes(state.status)
    change({ form, generation: state.generation + 1, ...(hold ? {} : { status: request ? 'saving' : 'dirty', error: null }) })
    if (!request) schedule()
  }
  function save() {
    clearTimeout(timer)
    if (request) return request.promise
    if (!enabled) return Promise.reject(new Error('Editor đã đóng.'))
    if (state.status === 'conflict') return Promise.reject(state.error)
    if (!unsaved()) return Promise.resolve(state.revision)
    try {
      pending ||= { generation: state.generation, key: makeKey(), payload: { expectedRevision: state.revision, ...compile(state.form) } }
    } catch (error) {
      change({ status: 'invalid', error })
      return Promise.reject(error)
    }
    const item = pending
    const token = { controller: new AbortController() }
    request = token
    change({ status: 'saving', error: null })
    token.promise = Promise.resolve().then(() => transport(item.payload, item.key, token.controller.signal)).then(ack => {
      if (request !== token) return state.revision
      if (!ack || ack.operationId !== item.key || ack.draftId !== initial.id ||
        ![item.payload.expectedRevision, item.payload.expectedRevision + 1].includes(ack.revision)) {
        throw new Error('Chưa xác nhận được bản lưu. Hãy thử lại.')
      }
      pending = null
      change({ revision: ack.revision, acknowledged: item.generation, status: state.generation === item.generation ? 'saved' : 'dirty' })
      return ack.revision
    }).catch(error => {
      if (request !== token) throw error
      const conflict = ['REVISION_CONFLICT', 'REVISION_LIMIT', 'OPERATION_EXPIRED', 'OPERATION_CONFLICT'].includes(error.code)
      const invalid = [400, 413, 422].includes(error.status)
      if (invalid) pending = null
      change({ status: conflict ? 'conflict' : invalid ? 'invalid' : 'error', error })
      throw error
    }).finally(() => {
      if (request === token) {
        request = null
        schedule()
      }
    })
    return token.promise
  }
  async function flush() {
    while (unsaved()) {
      if (['error', 'conflict'].includes(state.status) && !request) throw state.error
      await save()
    }
    compile(state.form)
    return state.revision
  }
  function replace(next) {
    clearTimeout(timer)
    pending = null
    change({ form: { ...next, months: {} }, revision: next.revision, generation: 0, acknowledged: 0, status: 'saved', error: null })
  }
  function stop() {
    enabled = false
    clearTimeout(timer)
    request?.controller.abort()
    request = null
  }
  return { get: () => state, edit, flush, retry: save, replace, stop, resume: () => { enabled = true }, unsaved }
}
