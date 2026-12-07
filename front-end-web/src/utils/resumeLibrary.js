const positiveId = value => Number.isSafeInteger(value) && value > 0
const version = value => Number.isInteger(value) && value >= 0 && value <= 2_147_483_647

export function readResumeQuota(value) {
  const { activeCount, activeLimit } = value || {}
  if (!Number.isSafeInteger(activeCount) || activeCount < 0 || !positiveId(activeLimit)) return null
  return { activeCount, activeLimit }
}

export function parseResumePage(page, state) {
  const quota = page?.quota && readResumeQuota(page.quota)
  if (!quota || !Array.isArray(page.items) ||
    !(page.nextCursor === null || typeof page.nextCursor === 'string' && page.nextCursor.length > 0) ||
    !page.items.every(row => positiveId(row?.id) && typeof row.fileName === 'string' &&
      row.lifecycle === state && version(row.lifecycleVersion) && typeof row.isDefault === 'boolean' &&
      typeof row.canArchive === 'boolean' && typeof row.canDelete === 'boolean')) {
    throw new Error('Chưa xác nhận được dữ liệu kho CV.')
  }
  return { items: page.items, quota, nextCursor: page.nextCursor }
}

export function matchesLifecycleReceipt(receipt, row, target) {
  return receipt?.id === row.id && receipt.lifecycle === target && version(receipt.lifecycleVersion) &&
    [row.lifecycleVersion, row.lifecycleVersion + 1].includes(receipt.lifecycleVersion) &&
    typeof receipt.isDefault === 'boolean' && (receipt.defaultResumeId === null || positiveId(receipt.defaultResumeId)) &&
    Boolean(receipt.quota && readResumeQuota(receipt.quota))
}

export function publishedResumePath({ resumeId, resumeLifecycle }) {
  return '/profile?tab=resumes&resumeId=' + resumeId + (resumeLifecycle === 'ARCHIVED' ? '&resumeState=ARCHIVED' : '')
}

export function validPublishLifecycle(state, deleted = false) {
  return state === undefined || (deleted ? state === null : state === 'ACTIVE' || state === 'ARCHIVED')
}
