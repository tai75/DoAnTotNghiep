import { useEffect, useState } from 'react'
import { jobsApi } from '../services/api'

export const unclassifiedCategory = 'uncategorized'
export const unclassifiedCategoryLabel = 'Chưa phân loại'
export const categorySubmitMessage = 'Chọn một ngành nghề đang sử dụng trước khi gửi duyệt.'

export function formatJobCategory(category, fallback = unclassifiedCategoryLabel) {
  return category ? `${category.name}${category.active === false ? ' (ngừng sử dụng)' : ''}` : fallback
}

export function useJobCategories(enabled = true) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    jobsApi.categories().then(({ items }) => {
      if (active) setResult({ attempt, items })
    }).catch(() => {
      if (active) setResult({ attempt, items: [], error: true })
    })
    return () => { active = false }
  }, [enabled, attempt])

  const current = result?.attempt === attempt ? result : null
  return { items: current?.items || [], loading: enabled && !current, error: Boolean(current?.error),
    retry: () => setAttempt(value => value + 1) }
}
