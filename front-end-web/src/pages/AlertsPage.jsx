import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { candidateApi, isCurrentSession } from '../services/api'
import { useAuth } from '../context/auth'
import AppShell from '../components/AppShell'
import { AlertCreation, AlertCreationFeedback } from '../components/AlertCreation'
import { Button, EmptyState, ErrorState, Modal } from '../components/ui'
import './alerts.css'

const frequencies = { INSTANT: 'Ngay lập tức', DAILY: 'Hàng ngày', WEEKLY: 'Hàng tuần' }
const employmentTypes = { FULL_TIME: 'Toàn thời gian', PART_TIME: 'Bán thời gian', INTERNSHIP: 'Thực tập', CONTRACT: 'Hợp đồng', REMOTE: 'Từ xa', HYBRID: 'Kết hợp' }

function AlertForm({ value, saving, creation, onSave, onCancel }) {
  const [form, setForm] = useState(value)
  const submitLabel = creation?.phase === 'creating' ? 'Đang tạo...'
    : creation?.phase === 'reviewed' ? 'Tạo lại thông báo' : saving ? 'Đang lưu...' : 'Lưu'
  return <form className="alert-form" onSubmit={(event) => { event.preventDefault(); onSave(form) }}>
    <label>Tên thông báo<input required maxLength="150" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
    <label>Từ khóa<input maxLength="180" value={form.keyword || ''} onChange={(event) => setForm({ ...form, keyword: event.target.value })} placeholder="Ví dụ: React, lập trình viên" /></label>
    <label>Địa điểm<input maxLength="150" value={form.location || ''} onChange={(event) => setForm({ ...form, location: event.target.value })} /></label>
    <label>Hình thức<select value={form.employmentType || ''} onChange={(event) => setForm({ ...form, employmentType: event.target.value || null })}><option value="">Tất cả</option>{Object.entries(employmentTypes).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></label>
    <label>Lương tối thiểu<input type="number" min="0" step="0.01" value={form.minSalary ?? ''} onChange={(event) => setForm({ ...form, minSalary: event.target.value ? Number(event.target.value) : null })} /></label>
    <label>Tần suất<select value={form.frequency} onChange={(event) => setForm({ ...form, frequency: event.target.value })}>{Object.entries(frequencies).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
    {creation && <AlertCreationFeedback creation={creation} />}
    <div className="alert-form-actions"><Button variant="outline" type="button" disabled={saving} onClick={onCancel}>Hủy</Button>
      <Button type="submit" disabled={saving || (creation && !creation.canSubmit)}>{submitLabel}</Button>
    </div>
  </form>
}

function DeleteAlertConfirm({ alert, pending, onCancel, onConfirm }) {
  return <Modal open={Boolean(alert)} title="Xóa thông báo việc làm" onClose={onCancel}>
    <p>Bạn muốn xóa thông báo <strong>{alert?.name}</strong>? Thao tác này không thể hoàn tác.</p>
    <span className="alert-delete-status" role="status">{pending ? "Đang xóa thông báo việc làm..." : ""}</span>
    <div className="ui-confirm-actions" aria-busy={pending}>
      <Button variant="secondary" onClick={onCancel} disabled={pending}>Giữ thông báo</Button>
      <Button variant="danger" className="alert-delete-confirm-button" onClick={onConfirm} disabled={pending}>{pending ? 'Đang xóa...' : 'Xác nhận xóa'}</Button>
    </div>
  </Modal>
}

export default function AlertsPage() {
  const { session, logout } = useAuth()
  const { key } = useLocation()
  return <AppShell user={session.user} logout={logout}>
    <AlertsWorkspace key={key} context={session.context} />
  </AppShell>
}

function AlertsWorkspace({ context }) {
  const [alerts, setAlerts] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deletePending, setDeletePending] = useState(false)
  const listRequest = useRef(0)
  const newAlert = editing && !editing.id ? editing : null
  function receiveCreated(created) {
    listRequest.current++
    setAlerts(current => [created, ...current.filter(alert => alert.id !== created.id)])
    setEditing(null)
    setMessage('Đã tạo thông báo việc làm.')
  }

  function receiveAlertList(items) {
    listRequest.current++
    setAlerts(items)
    setLoadError('')
    setLoading(false)
  }

  const requestAlerts = useCallback(async () => {
    const sequence = ++listRequest.current
    const current = () => sequence === listRequest.current && isCurrentSession(context)
    if (!current()) return
    try {
      const items = await candidateApi.alerts()
      if (!Array.isArray(items)) throw new Error('Không thể xác nhận danh sách thông báo.')
      if (current()) setAlerts(items)
    } catch (requestError) {
      if (current()) setLoadError(requestError.message)
    } finally {
      if (current()) setLoading(false)
    }
  }, [context])
  useLayoutEffect(() => () => { listRequest.current++ }, [context])
  useEffect(() => {
    const timer = window.setTimeout(requestAlerts, 0)
    return () => window.clearTimeout(timer)
  }, [requestAlerts])

  function retryLoad() {
    setLoadError('')
    setLoading(true)
    requestAlerts()
  }

  async function save(form) {
    if (saving) return
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const payload = {
        ...form,
        minSalary: form.minSalary == null ? null : Number(form.minSalary),
        skillIds: form.skillIds || []
      }
      const updated = await candidateApi.updateAlert(editing.id, payload)
      setAlerts((current) => current.map((alert) => alert.id === updated.id ? updated : alert))
      setEditing(null)
      setMessage('Đã cập nhật thông báo việc làm.')
    } catch (requestError) { setError(requestError.message) }
    finally { setSaving(false) }
  }
  async function toggle(alert) {
    setError('')
    setMessage('')
    try {
      const updated = await candidateApi.updateAlert(alert.id, { isActive: !alert.isActive })
      setAlerts((current) => current.map((item) => item.id === updated.id ? updated : item))
      setMessage(updated.isActive ? 'Đã bật thông báo việc làm.' : 'Đã tắt thông báo việc làm.')
    } catch (requestError) { setError(requestError.message) }
  }
  async function remove(alert) {
    setDeletePending(true)
    setError('')
    setMessage('')
    try { await candidateApi.deleteAlert(alert.id); setAlerts((current) => current.filter((item) => item.id !== alert.id)); setMessage('Đã xóa thông báo việc làm.') }
    catch (requestError) { setError(requestError.message) }
    finally { setDeletePending(false); setDeleteTarget(null) }
  }
  const empty = { name: '', keyword: '', location: '', employmentType: null, minSalary: null, frequency: 'DAILY', skillIds: [], isActive: true }
  const canCreate = !loading && !loadError && !editing
  const startCreate = () => {
    setError('')
    setMessage('')
    setEditing(empty)
  }

  return <AlertCreation context={context} entry={newAlert} ownerId={alerts[0]?.candidateId}
    onCreated={receiveCreated} onReconciled={receiveAlertList}>{creation => <>
    <main className="candidate-page alerts-page">
      <header className="simple-page-header">
        <div><Link to="/jobs">← Tìm việc</Link><h1>Thông báo việc làm</h1><p>Nhận thông báo khi có việc mới phù hợp với tiêu chí của bạn.</p></div>
        {canCreate && alerts.length > 0 && <Button onClick={startCreate}>Tạo thông báo việc làm</Button>}
      </header>
      {error && <div className="alert-action-error" role="alert">{error}</div>}
      {message && <div className="board-message ui-success-banner" role="status">{message}</div>}
      {editing && <section className="alert-editor">
        <h2>{editing.id ? 'Chỉnh sửa thông báo việc làm' : 'Tạo thông báo việc làm'}</h2>
        <AlertForm key={editing.id ?? 'new'} value={editing} saving={saving || creation.busy}
          creation={newAlert ? creation : undefined} onSave={newAlert ? creation.submit : save} onCancel={() => setEditing(null)} />
      </section>}
      {loading ? <p className="alerts-loading" role="status">Đang tải thông báo việc làm...</p>
        : loadError ? <ErrorState title="Chưa tải được thông báo việc làm" description={loadError} onRetry={retryLoad} />
        : alerts.length ? <section className="alerts-list">{alerts.map((alert) => <article className={`alert-card ${alert.isActive ? '' : 'inactive'}`} key={alert.id}>
          <div>
            <h2>{alert.name}</h2>
            <p>{alert.keyword || 'Mọi từ khóa'} · {alert.location || 'Mọi địa điểm'} · {employmentTypes[alert.employmentType] || 'Mọi hình thức'}</p>
            <small>{frequencies[alert.frequency] || 'Tần suất khác'}</small>
          </div>
          <div className="alert-actions">
            <Button variant="outline" disabled={saving || creation.busy} onClick={() => toggle(alert)}>{alert.isActive ? 'Tắt' : 'Bật'}</Button>
            <Button variant="secondary" disabled={saving || creation.busy} onClick={() => setEditing(alert)}>Sửa</Button>
            <Button variant="danger-soft" disabled={saving || creation.busy} onClick={() => setDeleteTarget(alert)}>Xóa</Button>
          </div>
        </article>)}</section>
        : canCreate && <div className="alerts-empty"><EmptyState title="Chưa có thông báo việc làm"
          description="Tạo thông báo theo tiêu chí tìm việc để nhận tin phù hợp."
          action={<Button onClick={startCreate}>Tạo thông báo việc làm</Button>}
        /></div>}
    </main>
    <DeleteAlertConfirm alert={deleteTarget} pending={deletePending} onCancel={() => { if (!deletePending) setDeleteTarget(null) }} onConfirm={() => remove(deleteTarget)} />
  </>}</AlertCreation>
}
