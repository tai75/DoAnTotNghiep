export default function Badge({ tone = 'default', className = '', children, ...props }) {
  return <span className={`ui-badge ui-badge-${tone} ${className}`.trim()} {...props}>{children}</span>
}
