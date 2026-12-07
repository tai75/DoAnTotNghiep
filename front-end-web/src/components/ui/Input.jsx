import { useId } from 'react'

export default function Input({ label, hint, error, as: Control = 'input', id, className = '', children, ...props }) {
  const generatedId = useId()
  const controlId = id || generatedId
  const hintId = hint ? `${controlId}-hint` : undefined
  const errorId = error ? `${controlId}-error` : undefined
  const describedBy = [props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined

  return <div className={`ui-field ${className}`.trim()}>
    <label className="ui-field-label" htmlFor={controlId}>{label}</label>
    {hint && <span className="ui-field-hint" id={hintId}>{hint}</span>}
    {Control === 'input'
      ? <input {...props} id={controlId} className="ui-input" aria-invalid={Boolean(error) || undefined} aria-describedby={describedBy} />
      : <Control {...props} id={controlId} className="ui-input" aria-invalid={Boolean(error) || undefined} aria-describedby={describedBy}>{children}</Control>}
    {error && <span className="ui-field-error" id={errorId} role="alert">{error}</span>}
  </div>
}
