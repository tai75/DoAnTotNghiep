import Button from './Button'

export default function ErrorState({ title, description, onRetry }) {
  return <div className="ui-error-state" role="alert"><strong>{title}</strong>{description && <p>{description}</p>}{onRetry && <Button onClick={onRetry}>Thử lại</Button>}</div>
}
