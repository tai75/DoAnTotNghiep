import assert from 'node:assert/strict'
import test from 'node:test'
import { matchesLifecycleReceipt, parseResumePage, publishedResumePath, readResumeQuota, validPublishLifecycle } from './resumeLibrary.js'

const row = { id: 8, fileName: 'fixture.pdf', lifecycle: 'ACTIVE', lifecycleVersion: 4, isDefault: false, canArchive: true, canDelete: false }
const quota = { activeCount: 3, activeLimit: 7 }

test('uses server quota and action eligibility, failing closed on incomplete or mismatched pages', () => {
  const page = { items: [row], quota, nextCursor: 'opaque' }
  assert.deepEqual(parseResumePage(page, 'ACTIVE'), page)
  for (const bad of [null, { activeLimit: 7 }, { activeLimit: 0, activeCount: 0 }, { activeLimit: 7, activeCount: '3' }]) {
    assert.equal(readResumeQuota(bad), null)
  }
  assert.throws(() => parseResumePage(page, 'ARCHIVED'))
  assert.throws(() => parseResumePage({ ...page, items: [{ ...row, canArchive: undefined }] }, 'ACTIVE'))
  assert.throws(() => parseResumePage({ ...page, quota: null }, 'ACTIVE'))
})

test('accepts only matching transition receipts and allows one-step replay', () => {
  const ack = { id: 8, lifecycle: 'ARCHIVED', lifecycleVersion: 5, isDefault: false, defaultResumeId: null, quota }
  assert.equal(matchesLifecycleReceipt(ack, row, 'ARCHIVED'), true)
  assert.equal(matchesLifecycleReceipt({ ...ack, lifecycleVersion: 4 }, row, 'ARCHIVED'), true)
  for (const patch of [{ id: 9 }, { lifecycleVersion: 6 }, { lifecycleVersion: 3 }, { lifecycle: 'ACTIVE' }, { quota: null }]) {
    assert.equal(matchesLifecycleReceipt({ ...ack, ...patch }, row, 'ARCHIVED'), false)
  }
})

test('publish receipt routes archived CV to archive and retains the legacy active link', () => {
  assert.equal(publishedResumePath({ resumeId: 8, resumeLifecycle: 'ARCHIVED' }), '/profile?tab=resumes&resumeId=8&resumeState=ARCHIVED')
  assert.equal(publishedResumePath({ resumeId: 8, resumeLifecycle: 'ACTIVE' }), '/profile?tab=resumes&resumeId=8')
  assert.equal(validPublishLifecycle('ARCHIVED'), true)
  assert.equal(validPublishLifecycle(undefined), true)
  assert.equal(validPublishLifecycle(null), false)
  assert.equal(validPublishLifecycle(null, true), true)
  assert.equal(validPublishLifecycle('ARCHIVED', true), false)
  assert.equal(validPublishLifecycle('UNKNOWN'), false)
})
