import { useRef, useState } from 'react'
import { Button, Input } from './ui'
import './skill-input.css'

const maxSkills = 100
const normalizeSkillName = (name) => name.normalize('NFC').trim().replace(/\s+/gu, ' ')
const skillKey = (name) => normalizeSkillName(name).toLocaleLowerCase('vi-VN')
const validSkillName = (name) => [...name].length <= 100 && /[\p{L}\p{N}]/u.test(name)
  && /^[\p{L}\p{M}\p{N} ._+/#&()'’-]+$/u.test(name)

export default function SkillInput({ id, catalog, selected, onAdd, disabled, suggestionText }) {
  const [query, setQuery] = useState('')
  const [showValidation, setShowValidation] = useState(false)
  const input = useRef(null)
  const name = normalizeSkillName(query)
  const key = skillKey(name)
  const selectedKeys = new Set(selected.map((skill) => skillKey(skill.name)))
  const exact = catalog.find((skill) => skillKey(skill.name) === key)
  const duplicate = selectedKeys.has(key)
  const full = selected.length >= maxSkills
  const invalid = Boolean(name) && !exact && !validSkillName(name)
  const suggestions = catalog.filter((skill) => {
    const candidate = skillKey(skill.name)
    if (selectedKeys.has(candidate)) return false
    return key ? candidate.includes(key) : suggestionText === undefined || skillKey(suggestionText).includes(candidate)
  }).slice(0, 8)

  function choose(skill) {
    if (disabled || full || selectedKeys.has(skillKey(skill.name))) return
    onAdd(skill)
    setQuery('')
    setShowValidation(false)
    input.current?.focus()
  }

  function addQuery() {
    if (invalid) {
      setShowValidation(true)
      input.current?.focus()
      return
    }
    if (name && !duplicate) choose(exact || { name })
  }

  return <div className="skill-input">
    <div className="skill-input-controls">
      <Input ref={input} id={id} label="Tìm hoặc nhập kỹ năng" value={query} type="search" name={id} autoComplete="off" spellCheck={false}
        disabled={disabled || full} maxLength={512} onChange={(event) => { setQuery(event.target.value); setShowValidation(false) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            addQuery()
          }
        }}
        error={showValidation && invalid ? 'Nhập tên kỹ năng hợp lệ, tối đa 100 ký tự.' : undefined} />
      <Button type="button" variant="secondary" disabled={!name || duplicate || full || disabled}
        onClick={addQuery}>Thêm kỹ năng</Button>
    </div>
    {duplicate && <small role="status">Kỹ năng này đã được chọn.</small>}
    {full && <small role="status">Đã chọn tối đa 100 kỹ năng.</small>}
    {suggestions.length > 0 && <div className="skill-input-suggestions" aria-label="Kỹ năng gợi ý">
      {suggestions.map((skill) => <Button type="button" key={skill.id} variant="secondary"
        disabled={disabled || full} onClick={() => choose(skill)}>Thêm {skill.name}</Button>)}
    </div>}
  </div>
}
