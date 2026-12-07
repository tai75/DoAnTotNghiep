import { useEffect, useId, useRef } from 'react'

export default function Modal({ open, title, onClose, children, className = '', dismissOnBackdrop = true, closeLabel = 'Đóng', cycleTab = false, returnFocusTo }) {
  const titleId = useId()
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return undefined
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
    return () => {
      if (dialog.open) dialog.close()
      if (open && returnFocusTo) queueMicrotask(() => {
        if (dialog.open) return
        const parent = returnFocusTo.closest('dialog[open]')
        if (returnFocusTo.isConnected && !returnFocusTo.matches(':disabled')) returnFocusTo.focus()
        else parent?.querySelector('button:not(:disabled)')?.focus()
      })
    }
  }, [open, returnFocusTo])

  function handleCancel(event) {
    event.preventDefault()
    onCloseRef.current?.()
  }

  function handleBackdropClick(event) {
    if (event.target !== dialogRef.current) return
    const rect = event.currentTarget.getBoundingClientRect()
    const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    if (outside && dismissOnBackdrop) onCloseRef.current?.()
  }

  function handleTab(event) {
    if (event.key !== 'Tab') return
    const controls = [...event.currentTarget.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length)
    const first = controls[0], last = controls.at(-1)
    if (event.shiftKey ? document.activeElement !== first : document.activeElement !== last) return
    event.preventDefault()
    const next = event.shiftKey ? last : first
    next?.focus()
  }

  return <dialog ref={dialogRef} className={`ui-modal ${className}`.trim()} aria-labelledby={titleId} onCancel={handleCancel} onClick={handleBackdropClick} onKeyDown={cycleTab ? handleTab : undefined}>
    <div className="ui-modal-heading"><h2 id={titleId}>{title}</h2><button type="button" className="ui-icon-button" aria-label={closeLabel} onClick={() => onCloseRef.current?.()}>×</button></div>
    {children}
  </dialog>
}
