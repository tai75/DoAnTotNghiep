import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Modal } from '../../components/ui'
import { cvApi } from './api'
import { BuilderCrumb } from './BuilderChrome'
import { BUILDER, dateLabel, DRAFTS, operationKey, text } from './model'

export default function DraftList({ initial, catalog }) {
  const [list, setList] = useState(initial)
  const [dialog, setDialog] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [needsReload, setNeedsReload] = useState(false)
  const [pending, setPending] = useState(null)
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  function open(mode, row, trigger) {
    setPending(null)
    setName(row.name); setError(''); setNotice(''); setDialog({ mode, row, trigger })
  }
  function close() {
    if (busy || pending) return
    setDialog(null); setError('')
  }
  async function load() {
    setList(await cvApi.list())
    setNeedsReload(false)
  }
  async function save(event) {
    event.preventDefault()
    if (busy) return
    const { mode, row } = dialog
    const op = pending || { key: operationKey(), name: text(name) }
    if (mode === 'rename' && (!op.name || [...op.name].length > 120)) {
      setError('Tên bản nháp cần từ 1 đến 120 ký tự.')
      return
    }
    setBusy(true); setError('')
    setPending(op)
    try {
      if (mode === 'rename') {
        const result = await cvApi.patch(row.id, { expectedRevision: row.revision, name: op.name }, op.key)
        if (result.operationId !== op.key || result.draftId !== row.id) throw new Error('Chưa xác nhận được thao tác.')
      } else await cvApi.remove(row.id, row.revision, op.key)
    } catch (err) {
      if (!active.current) return
      const terminal = err.status < 500 && !['CONCURRENT_UPDATE', 'RATE_LIMITED'].includes(err.code)
      if (terminal) setPending(null)
      if ([404, 412].includes(err.status) || err.code === 'REVISION_CONFLICT') {
        setDialog(null); setNotice(err.message); setNeedsReload(true)
        try { await load() } catch { /* Retry is available. */ }
      } else setError(err.message)
      setBusy(false)
      return
    }
    if (!active.current) return
    setPending(null)
    setDialog(null)
    setNotice(mode === 'rename' ? 'Đã đổi tên bản nháp.' : 'Đã xóa bản nháp.')
    try { await load() } catch { setNeedsReload(true) }
    if (active.current) setBusy(false)
  }
  const { items, quota } = list
  return <>
    <BuilderCrumb current="Bản nháp của tôi" />
    <div className="cv-page-heading"><div><h1>Bản nháp của tôi</h1><p>{quota.used}/{quota.limit} bản nháp</p></div>
      <Link to={BUILDER} className="ui-button ui-button-primary">Chọn mẫu CV</Link></div>
    {notice && <p className="cv-notice" role="status">{notice}</p>}
    {needsReload && <div className="cv-notice cv-error" role="alert">Cần tải lại danh sách.
      <Button variant="secondary" onClick={() => load().catch(err => setNotice(err.message))}>Thử lại</Button></div>}
    {!items.length ? <section className="cv-panel cv-message"><h2>Chưa có bản nháp</h2><p>Chọn một mẫu CV để bắt đầu.</p>
      <Link to={BUILDER} className="ui-button ui-button-secondary">Xem thư viện mẫu</Link></section> :
      <ul className="cv-draft-list">{items.map(row => <li className="cv-panel cv-draft" key={row.id}>
        <div><Link className="cv-draft-name" to={DRAFTS + '/' + row.id}>{row.name}</Link>
          <p>{catalog.templates.find(item => item.id === row.settings.templateId)?.label} · Cập nhật <time dateTime={row.updatedAt}>{dateLabel.format(new Date(row.updatedAt))}</time></p></div>
        <div className="cv-actions"><Link className="ui-button ui-button-primary" to={DRAFTS + '/' + row.id}>Mở bản nháp</Link>
          <Button variant="secondary" disabled={busy || needsReload} onClick={e => open('rename', row, e.currentTarget)}>Đổi tên</Button>
          <Button variant="danger-soft" disabled={busy || needsReload} onClick={e => open('delete', row, e.currentTarget)}>Xóa</Button></div>
      </li>)}</ul>}
    {dialog && <Modal open className="cv-dialog" title={dialog.mode === 'rename' ? 'Đổi tên bản nháp' : 'Xóa bản nháp?'} returnFocusTo={dialog.trigger} onClose={close}>
      <form onSubmit={save}>
        {dialog.mode === 'rename' ? <label className="cv-field">Tên bản nháp<input autoFocus required maxLength={240} value={name}
          disabled={busy || Boolean(pending)} onChange={e => setName(e.target.value)} /></label> :
          <p>Bản nháp “{dialog.row.name}” sẽ bị xóa. CV đã lưu trong kho vẫn có thể sử dụng.</p>}
        {error && <p className="cv-notice cv-error" role="alert">{error}</p>}
        <div className="cv-actions cv-dialog-actions"><Button variant="secondary" disabled={busy || Boolean(pending)} onClick={close}>Quay lại</Button>
          <Button type="submit" variant={dialog.mode === 'delete' ? 'danger' : 'primary'} disabled={busy || (dialog.mode === 'rename' && !text(name))}>
            {busy ? 'Đang xử lý…' : pending ? 'Thử lại' : dialog.mode === 'rename' ? 'Lưu tên' : 'Xóa bản nháp'}
          </Button></div>
      </form>
    </Modal>}
  </>
}
