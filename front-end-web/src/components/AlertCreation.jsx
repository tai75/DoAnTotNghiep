import { useLayoutEffect, useRef, useState } from 'react'
import { candidateApi, isCurrentSession } from '../services/api'
import { Button } from './ui'

const ready = { phase: 'ready', error: '', alerts: null }
const positiveId = value => Number.isSafeInteger(value) && value > 0

function useAlertCreation({ context, entry, ownerId, onCreated, onReconciled }) {
  const active = useRef(null)
  const [result, setResult] = useState(null)
  const view = result && result.entry === entry && result.context === context ? result.view : ready

  useLayoutEffect(() => {
    if (!context || !entry) return undefined
    active.current = { context, entry, view: ready, ownerId: undefined }
    return () => { active.current = null }
  }, [context, entry])

  function current(scope) {
    return Boolean(scope && active.current === scope && scope.context === context &&
      scope.entry === entry && isCurrentSession(scope.context))
  }

  function update(scope, phase, error = '', alerts = scope.view.alerts) {
    if (!current(scope)) return
    scope.view = { phase, error, alerts }
    setResult({ context, entry, view: scope.view })
  }

  async function submit(draft, prepare) {
    const scope = active.current
    if (!current(scope) || !['ready', 'reviewed'].includes(scope.view.phase)) return
    const previousPhase = scope.view.phase
    const name = draft.name.trim()
    const minSalary = draft.minSalary == null || String(draft.minSalary).trim() === '' ? null : Number(draft.minSalary)
    if (!name || name.length > 150) return update(scope, previousPhase, 'Vui lòng nhập tên thông báo từ 1 đến 150 ký tự.')
    if (minSalary !== null && (!Number.isFinite(minSalary) || minSalary < 0)) {
      return update(scope, previousPhase, 'Vui lòng nhập mức lương tối thiểu hợp lệ.')
    }
    const payload = Object.freeze({ ...draft, name, minSalary, skillIds: Object.freeze([...(draft.skillIds || [])]) })
    if (positiveId(ownerId)) scope.ownerId = ownerId
    update(scope, 'creating')
    let created
    try {
      const fields = prepare ? await prepare() : {}
      if (!current(scope)) return
      created = await candidateApi.createAlert(Object.freeze({ ...payload, ...fields }), scope.ownerId)
    } catch (error) {
      if (current(scope) && error.code !== 'STALE_SESSION') {
        const unknown = error.code === 'ALERT_CREATE_UNCONFIRMED'
        update(scope, unknown ? 'unknown' : previousPhase, error.message, unknown ? null : scope.view.alerts)
      }
      return
    }
    if (!current(scope)) return
    update(scope, 'done')
    onCreated(created)
  }

  async function reconcile() {
    const scope = active.current
    if (!current(scope) || scope.view.phase !== 'unknown') return
    update(scope, 'checking')
    try {
      const alerts = await candidateApi.alerts()
      if (!current(scope)) return
      const readOwner = scope.ownerId ?? alerts?.[0]?.candidateId
      if (!Array.isArray(alerts) || alerts.some(alert => !positiveId(alert?.id) ||
        !positiveId(alert.candidateId) || alert.candidateId !== readOwner || typeof alert.name !== 'string')) {
        throw new Error('Không thể xác nhận danh sách thông báo.')
      }
      scope.ownerId = readOwner
      update(scope, 'reviewed', '', alerts)
      onReconciled?.(alerts)
    } catch (error) {
      if (current(scope) && error.code !== 'STALE_SESSION') {
        update(scope, 'unknown', 'Chưa kiểm tra được thông báo của bạn. Vui lòng thử lại.')
      }
    }
  }

  return { ...view, submit, reconcile,
    busy: ['creating', 'checking'].includes(view.phase),
    canSubmit: ['ready', 'reviewed'].includes(view.phase) }
}

export function AlertCreation({ children, ...options }) {
  return children(useAlertCreation(options))
}

export function AlertCreationFeedback({ creation, showRecent = false }) {
  const { phase, error, alerts, reconcile } = creation
  if (!error && !['unknown', 'checking', 'reviewed'].includes(phase)) return null
  return <div className="alert-form-feedback">
    {error && <p className="board-message error" role="alert">{error}</p>}
    {['unknown', 'checking'].includes(phase) && <Button type="button" variant="outline" onClick={reconcile} disabled={phase === 'checking'}>
      {phase === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra thông báo của tôi'}
    </Button>}
    {phase === 'reviewed' && <div role="status">
      <p>{alerts.length ? `Tài khoản của bạn hiện có ${alerts.length} thông báo việc làm.` : 'Chưa thấy thông báo việc làm nào trong danh sách hiện tại.'}</p>
      {showRecent && alerts.length > 0 && <ul>{alerts.slice(0, 3).map(alert => <li key={alert.id}>{alert.name}</li>)}</ul>}
      <p>Danh sách hiện tại chưa xác nhận kết quả lần gửi trước. Tạo lại có thể dẫn đến hai thông báo nếu lần gửi trước đã được lưu hoặc được lưu muộn.</p>
    </div>}
  </div>
}
