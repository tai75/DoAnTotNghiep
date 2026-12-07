export default function Tabs({ items, value, onChange, label = 'Các lựa chọn' }) {
  function handleKeyDown(event, index) {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else return
    event.preventDefault()
    onChange(items[next].value)
    event.currentTarget.parentElement.children[next]?.focus()
  }

  return <div className="ui-tabs" role="tablist" aria-label={label}>{items.map((item, index) => <button key={item.value} type="button" role="tab" aria-selected={value === item.value} tabIndex={value === item.value ? 0 : -1} className={value === item.value ? 'active' : ''} onKeyDown={(event) => handleKeyDown(event, index)} onClick={() => onChange(item.value)}>{item.label}</button>)}</div>
}
