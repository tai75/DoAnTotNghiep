export default function HomePages({ label, items, page, pageSize = 6, onPage, gridClass, renderItem }) {
  const totalPages = Math.ceil(items.length / pageSize)
  const currentPage = Math.min(page, totalPages)
  if (!totalPages) return null

  return <>
    <div className="home-page-window">
      <div className="home-page-track" style={{ '--page-index': 1 - currentPage }}>
        {Array.from({ length: totalPages }, (_, index) => <div key={index} className={gridClass} inert={index !== currentPage - 1}>
          {items.slice(index * pageSize, (index + 1) * pageSize).map(renderItem)}
        </div>)}
      </div>
    </div>
    {totalPages > 1 && <nav className="home-job-pagination" aria-label={`Phân trang ${label.toLocaleLowerCase('vi')}`}>
      <button type="button" className="home-arrow" aria-label="Trang trước" aria-disabled={currentPage <= 1} onClick={() => { if (currentPage > 1) onPage(currentPage - 1) }}>‹</button>
      <span role="status">{currentPage} / {totalPages}</span>
      <button type="button" className="home-arrow" aria-label="Trang sau" aria-disabled={currentPage >= totalPages} onClick={() => { if (currentPage < totalPages) onPage(currentPage + 1) }}>›</button>
    </nav>}
  </>
}
