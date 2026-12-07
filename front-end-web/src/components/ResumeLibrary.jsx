import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { candidateApi, captureSessionContext, isCurrentSession } from '../services/api'
import { Badge, Button, Modal } from './ui'
import { matchesLifecycleReceipt, parseResumePage } from '../utils/resumeLibrary'

const tabs = [['ACTIVE', 'Đang dùng'], ['ARCHIVED', 'Đã lưu trữ']]
const messages = {
  archive: ['Lưu trữ CV', 'Đã lưu trữ CV.'],
  restore: ['Khôi phục CV', 'Đã khôi phục CV.'],
  rename: ['Đổi tên CV', 'Đã đổi tên CV.'],
  delete: ['Xóa CV', 'Đã xóa CV.'],
  default: ['Đặt mặc định', 'Đã cập nhật CV mặc định.'],
  upload: ['Tải lên', 'Đã tải CV lên thành công.'],
  download: ['Tải xuống', '']
}
const conflictMessages = {
  CV_ACTIVE_QUOTA_EXCEEDED: 'Đã hết suất CV đang dùng. Hãy lưu trữ CV đã gửi hoặc xóa CV chưa dùng để có chỗ trống.',
  CV_LIFECYCLE_STALE: 'CV vừa thay đổi. Hãy xem danh sách mới trước khi thực hiện lại.',
  CV_NOT_ACTIVE: 'CV đã được lưu trữ. Hãy kiểm tra trong mục Đã lưu trữ.',
  CV_FILE_UNAVAILABLE: 'CV không còn khả dụng.',
  CV_REFERENCED: 'CV đã được dùng để ứng tuyển. Bạn có thể lưu trữ CV nếu thao tác này khả dụng.',
  CV_ARCHIVE_NOT_APPLICABLE: 'Chỉ có thể lưu trữ CV đã dùng để ứng tuyển.'
}

export default function ResumeLibrary({ state, resumeTarget, onStateChange, onMutation }) {
  const id = useId()
  const [page, setPage] = useState(null)
  const [read, setRead] = useState(null)
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [fileName, setFileName] = useState('')
  const activeRead = useRef(null)
  const activeWrite = useRef(null)
  const mounted = useRef(false)
  const tabButtons = useRef({})
  const focusedTarget = useRef(null)
  const focusAfterWrite = useRef(false)
  const dialogInput = useRef(null)
  const dialogCancel = useRef(null)
  const currentView = useRef(null)
  const visible = page?.state === state ? page : null
  const readState = read?.state === state ? read : null
  const full = visible && visible.quota.activeCount >= visible.quota.activeLimit

  const load = useCallback(async ({ cursor, target, append, retain } = {}) => {
    activeRead.current?.abort()
    const controller = new AbortController()
    activeRead.current = controller
    const context = captureSessionContext()
    const accepts = () => mounted.current && currentView.current?.state === state && activeRead.current === controller &&
      !controller.signal.aborted && isCurrentSession(context)
    setRead({ state, loading: true, append })
    if (!retain) setPage(null)
    try {
      const seen = new Set()
      const rows = new Map()
      let result
      do {
        if (cursor && seen.has(cursor)) throw new Error('Không thể tải trang CV tiếp theo.')
        if (cursor) seen.add(cursor)
        result = parseResumePage(await candidateApi.resumeLibrary({ state, cursor }, controller.signal), state)
        if (!accepts()) return
        for (const row of result.items) rows.set(row.id, row)
        cursor = result.nextCursor
      } while (target && !rows.has(Number(target)) && cursor)
      setPage(previous => {
        const items = new Map(append && previous?.state === state ? previous.items.map(row => [row.id, row]) : [])
        for (const [key, row] of rows) items.set(key, row)
        return { ...result, state, items: [...items.values()] }
      })
      setRead({ state })
    } catch (error) {
      if (accepts()) setRead({ state, append, error: error.message || 'Không thể tải kho CV.' })
    }
  }, [state])

  useLayoutEffect(() => {
    currentView.current = { state, resumeTarget, load, onMutation }
  }, [state, resumeTarget, load, onMutation])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; activeRead.current?.abort(); activeWrite.current = null }
  }, [])

  useEffect(() => {
    focusedTarget.current = null
    void load({ target: /^\d+$/.test(resumeTarget || '') ? resumeTarget : null })
    return () => activeRead.current?.abort()
  }, [load, resumeTarget])

  useEffect(() => {
    if (!dialog) return undefined
    const frame = requestAnimationFrame(() => (dialog.action === 'rename' ? dialogInput : dialogCancel).current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [dialog])

  useEffect(() => {
    if (!visible || readState?.loading) return
    if (resumeTarget && focusedTarget.current !== resumeTarget) {
      const row = document.getElementById('profile-resume-' + resumeTarget)
      if (row) { row.focus(); focusedTarget.current = resumeTarget; return }
    }
    if (focusAfterWrite.current && !pending) {
      focusAfterWrite.current = false
      tabButtons.current[state]?.focus()
    }
  }, [resumeTarget, visible, readState?.loading, state, pending])

  async function perform(action, operation, row) {
    if (activeWrite.current || readState?.loading) return
    const context = captureSessionContext()
    const ticket = {}
    const sameView = () => currentView.current?.state === state && currentView.current.resumeTarget === resumeTarget
    activeWrite.current = ticket
    const accepts = () => mounted.current && activeWrite.current === ticket && isCurrentSession(context)
    setPending(action)
    setNotice(null)
    try {
      const result = await operation()
      if (!accepts()) return
      if (['archive', 'restore'].includes(action) && !matchesLifecycleReceipt(result, row, action === 'archive' ? 'ARCHIVED' : 'ACTIVE')) {
        const mismatch = new Error('Chưa xác nhận được kết quả. Hãy kiểm tra lại kho CV.')
        mismatch.code = 'CV_LIFECYCLE_STALE'
        throw mismatch
      }
      if (action !== 'download' && sameView()) setNotice({ text: messages[action][1] })
    } catch (error) {
      if (accepts() && sameView()) setNotice({ error: true, text: conflictMessages[error.code] || error.message || 'Không thể cập nhật kho CV.' })
    } finally {
      if (accepts()) {
        if (sameView() && ['archive', 'restore', 'delete'].includes(action)) focusAfterWrite.current = true
        setDialog(null)
        if (action !== 'download') {
          const view = currentView.current
          await Promise.allSettled([view.load(), view.onMutation()])
        }
        if (accepts()) {
          activeWrite.current = null
          setPending('')
        }
      }
    }
  }

  function upload(event) {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file || activeWrite.current || full) return
    if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(file.type) ||
      file.size > 5 * 1024 * 1024) {
      setNotice({ error: true, text: 'CV phải là PDF hoặc DOCX và tối đa 5MB.' })
      return
    }
    void perform('upload', () => candidateApi.uploadResume(file, false))
  }

  function confirm(event) {
    event.preventDefault()
    if (!dialog || activeWrite.current) return
    const { action, row } = dialog
    const operations = {
      archive: () => candidateApi.archiveResume(row.id, row.lifecycleVersion),
      rename: () => candidateApi.renameResume(row.id, fileName.trim()),
      delete: () => candidateApi.remove('resumes', row.id)
    }
    void perform(action, operations[action], row)
  }

  function focusTab(event) {
    const other = tabs.find(([value]) => tabButtons.current[value] !== event.target)?.[0]
    const next = { ArrowLeft: other, ArrowRight: other, Home: 'ACTIVE', End: 'ARCHIVED' }[event.key]
    if (!next || activeWrite.current) return
    event.preventDefault()
    tabButtons.current[next]?.focus()
  }

  const disabled = Boolean(pending || readState?.loading || readState?.error)
  const actionButton = (action, handler, variant = 'outline', unavailable = false) =>
    <Button variant={variant} className="ui-button-compact" disabled={disabled || unavailable} onClick={handler}>{messages[action][0]}</Button>

  return <section className="cv-library" aria-labelledby={id + '-heading'}>
    <div className="profile-section-heading cv-library-heading">
      <h2 id={id + '-heading'}>Kho CV</h2>
      {visible && <Badge tone={full ? 'warning' : 'primary'}>
        {visible.quota.activeCount}/{visible.quota.activeLimit} CV đang dùng
      </Badge>}
    </div>
    <div className="cv-library-tabs" role="tablist" aria-label="Trạng thái CV" onKeyDown={focusTab}>
      {tabs.map(([value, label]) => <Button variant="secondary" key={value} role="tab" id={id + '-tab-' + value}
        ref={node => { tabButtons.current[value] = node }} aria-selected={state === value} aria-controls={id + '-panel-' + value}
        tabIndex={state === value ? 0 : -1} aria-disabled={Boolean(pending) || undefined}
        onClick={() => { if (!activeWrite.current && value !== state) { setNotice(null); onStateChange(value) } }}>{label}</Button>)}
    </div>
    {notice && <p className={`profile-message ${notice.error ? 'error' : 'success'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    {pending && <p role="status">{pending === 'upload' ? 'Đang tải CV lên…' : 'Đang xử lý thao tác CV…'}</p>}
    {tabs.map(([value]) => <div key={value} role="tabpanel" id={id + '-panel-' + value} aria-labelledby={id + '-tab-' + value}
      hidden={state !== value} tabIndex={0} aria-busy={state === value && readState?.loading || undefined}>
      {state === value && <>
        {state === 'ACTIVE' && visible && <label className="upload-box cv-library-upload">
          <span>Chọn CV (PDF/DOCX, tối đa 5MB)</span><span className="upload-action">Chọn tệp CV</span>
          <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={upload} disabled={disabled || full} />
        </label>}
        {full && <p className="cv-library-hint">{conflictMessages.CV_ACTIVE_QUOTA_EXCEEDED}</p>}
        {readState?.error && <div className="profile-message error" role="alert">
          <p>{readState.error}</p><Button variant="secondary" onClick={() => void load(readState.append && visible
            ? { cursor: visible.nextCursor, append: true, retain: true } : { target: resumeTarget })}>Thử lại</Button>
        </div>}
        {readState?.loading && <p role="status">Đang tải kho CV…</p>}
        {visible?.items.length === 0 && !readState?.loading && !readState?.error &&
          <p className="cv-library-empty">{state === 'ACTIVE' ? 'Chưa có CV đang dùng. Bạn có thể tải lên hoặc khôi phục một CV.' : 'Chưa có CV đã lưu trữ.'}</p>}
        {visible?.items.map(row => <article className="profile-resume" id={'profile-resume-' + row.id} tabIndex={-1} key={row.id}>
          <h3>{row.fileName}</h3>
          <div className="profile-resume-meta">
            <span>{Number.isFinite(row.size) && row.size >= 0 ? `${Math.round(row.size / 1024)} KB` : 'Chưa có dung lượng'}</span>
            {row.isDefault && <Badge tone="primary">Mặc định</Badge>}
          </div>
          <div className="resource-actions">
            {row.availability === 'UNAVAILABLE' ? <p>CV không còn khả dụng</p> :
              actionButton('download', () => void perform('download', () => candidateApi.downloadResume(row.id, row.fileName)), 'secondary')}
            {row.lifecycle === 'ACTIVE' ? <>
              {actionButton('rename', event => { setFileName(row.fileName); setDialog({ action: 'rename', row, trigger: event.currentTarget }) })}
              {row.availability !== 'UNAVAILABLE' && !row.isDefault && actionButton('default', () => void perform('default', () => candidateApi.setDefaultResume(row.id)))}
              {row.canArchive && actionButton('archive', event => setDialog({ action: 'archive', row, trigger: event.currentTarget }))}
              {row.canDelete && actionButton('delete', event => setDialog({ action: 'delete', row, trigger: event.currentTarget }), 'danger-soft')}
            </> : row.availability !== 'UNAVAILABLE' && actionButton('restore', () => void perform('restore', () => candidateApi.restoreResume(row.id, row.lifecycleVersion), row), 'outline', full)}
          </div>
        </article>)}
        {visible?.nextCursor && <Button variant="secondary" className="cv-library-more" disabled={disabled}
          onClick={() => void load({ cursor: visible.nextCursor, append: true, retain: true })}>Tải thêm CV</Button>}
      </>}
    </div>)}
    {dialog && <Modal open title={messages[dialog.action][0]} cycleTab dismissOnBackdrop={!pending}
      onClose={() => { if (!activeWrite.current) setDialog(null) }} returnFocusTo={dialog.trigger}>
      <form onSubmit={confirm}>
        {dialog.action === 'archive' && <p>{dialog.row.availability === 'UNAVAILABLE'
          ? 'Lưu trữ sẽ giải phóng một suất CV đang dùng. Lịch sử ứng tuyển vẫn được giữ.'
          : 'CV sẽ rời danh sách chọn khi ứng tuyển. Bản đã gửi vẫn được giữ trong lịch sử ứng tuyển và nhà tuyển dụng có quyền vẫn có thể xem hoặc tải CV.'}</p>}
        {dialog.action === 'delete' && <p>Bạn muốn xóa <strong>{dialog.row.fileName}</strong> khỏi kho CV?</p>}
        {dialog.action === 'rename' && <label className="ui-field">Tên CV <input className="ui-input" ref={dialogInput} required maxLength={255}
          value={fileName} onChange={event => setFileName(event.target.value)} disabled={Boolean(pending)} /></label>}
        <div className="resource-actions cv-library-dialog">
          <Button ref={dialogCancel} variant="secondary" disabled={Boolean(pending)} onClick={() => setDialog(null)}>Hủy</Button>
          <Button type="submit" variant={dialog.action === 'delete' ? 'danger' : 'primary'}
            disabled={Boolean(pending) || dialog.action === 'rename' && !fileName.trim()}>
            {pending ? 'Đang xử lý…' : dialog.action === 'rename' ? 'Lưu tên CV' : messages[dialog.action][0]}
          </Button>
        </div>
      </form>
    </Modal>}
  </section>
}
