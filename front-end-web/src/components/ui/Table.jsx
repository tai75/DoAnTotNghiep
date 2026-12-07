export default function Table({ caption, children, className = '' }) {
  return <div className={`ui-table-wrap ${className}`.trim()} role="region" aria-label={caption || 'Bảng dữ liệu'} tabIndex={0}>
    <table className="ui-table">{caption && <caption>{caption}</caption>}{children}</table>
  </div>
}
