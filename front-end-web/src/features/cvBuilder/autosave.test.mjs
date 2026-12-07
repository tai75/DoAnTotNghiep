import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draftSaver } from './autosave.js'
import { compile, emptyRecord, emptySection, moved, operationKey, parseMonth, readiness, sampleDocument, showMonth } from './model.js'

const form = () => ({ id: 'test-draft', revision: 1, name: 'CV mẫu', document: sampleDocument(),
  settings: { templateId: 'standard', fontId: 'lexend', paletteId: 'navy' } })
const rename = (saver, name) => saver.edit(current => ({ ...current, name }))
const keys = () => { let n = 0; return () => 'key-' + ++n }
const ack = (payload, operationId) => ({ draftId: 'test-draft', operationId, revision: payload.expectedRevision + 1 })

test('late ACK only advances the acknowledged generation; flush sends newest canonical content on the new revision', async () => {
  let release
  const calls = []
  const saver = draftSaver(form(), (payload, key) => {
    calls.push({ payload, key })
    if (calls.length === 1) return new Promise(resolve => { release = () => resolve(ack(payload, key)) })
    return ack(payload, key)
  }, { delay: 30000, makeKey: keys() })
  rename(saver, 'Bản đầu')
  const saving = saver.flush()
  await Promise.resolve()
  rename(saver, 'Bản mới nhất')
  assert.equal(calls.length, 1)
  release()
  assert.equal(await saving, 3)
  assert.deepEqual(calls.map(call => [call.payload.name, call.payload.expectedRevision, call.key]), [
    ['Bản đầu', 1, 'key-1'], ['Bản mới nhất', 2, 'key-2']
  ])
  assert.equal(saver.get().form.name, 'Bản mới nhất')
  assert.equal(saver.unsaved(), false)
  saver.stop()
})

test('lost response replays exactly one operation before sending a later edit', async () => {
  const calls = []
  const saver = draftSaver(form(), (payload, key) => {
    calls.push({ payload, key })
    if (calls.length === 1) throw new Error('connection dropped')
    return ack(payload, key)
  }, { delay: 30000, makeKey: keys() })
  rename(saver, 'Bản gửi')
  await assert.rejects(saver.flush(), /connection dropped/)
  rename(saver, 'Bản chỉnh mới')
  await assert.rejects(saver.flush(), /connection dropped/)
  assert.equal(calls.length, 1)
  await saver.retry()
  await saver.flush()
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[2].payload.name, 'Bản chỉnh mới')
  assert.notEqual(calls[1].key, calls[2].key)
  saver.stop()
})

test('conflict retains local content until explicitly replaced; no-op ACK is valid', async () => {
  let conflict = true
  const saver = draftSaver(form(), (payload, operationId) => {
    if (conflict) throw Object.assign(new Error('revision'), { code: 'REVISION_CONFLICT', status: 409 })
    return { draftId: 'test-draft', revision: payload.expectedRevision, operationId }
  }, { delay: 30000, makeKey: keys() })
  rename(saver, 'Bản ở máy')
  await assert.rejects(saver.flush(), /revision/)
  assert.equal(saver.get().status, 'conflict')
  assert.equal(saver.get().form.name, 'Bản ở máy')
  saver.replace({ ...form(), revision: 8 })
  conflict = false
  rename(saver, 'CV mẫu ')
  assert.equal(await saver.flush(), 8)
  assert.equal(saver.get().status, 'saved')
  saver.stop()
})

test('invalid month is buffered locally and blocks PATCH without losing canonical month', async () => {
  let calls = 0
  const saver = draftSaver(form(), (payload, key) => { calls++; return ack(payload, key) }, { delay: 30000, makeKey: keys() })
  saver.edit(state => ({ ...state, months: { 'experience|row|startMonth': '13/2026' } }))
  await assert.rejects(saver.flush(), /MM\/YYYY/)
  assert.equal(saver.get().form.document.sections.find(section => section.id === 'experience').data.records[0].startMonth, '2025-04')
  assert.equal(calls, 0)
  saver.edit(state => ({ ...state, months: {} }))
  assert.equal(await saver.flush(), 2)
  assert.equal(parseMonth('04/2025'), '2025-04')
  assert.equal(parseMonth('13/2026'), undefined)
  assert.equal(parseMonth(''), null)
  assert.equal(showMonth('2025-04'), '04/2025')
  saver.stop()
})

test('canonical normalization retains UUIDs, order and text; UUIDv7 embeds the operation timestamp', () => {
  const initial = form()
  const project = emptySection('projects')
  const entry = { ...emptyRecord('projects'), name: '  Tiếng Việt ', technologies: [' J S ', ''] }
  project.data.records.push(entry)
  initial.document.sections.push(project)
  assert.equal(moved(initial.document.sections, 0, 1, 1), initial.document.sections)
  initial.document.sections = moved(initial.document.sections, initial.document.sections.length - 1, 2, 1)
  const result = compile(initial)
  assert.equal(result.document.sections[0].id, 'personal')
  assert.equal(result.document.sections[2].data.records[0].id, entry.id)
  assert.equal(result.document.sections[2].data.records[0].name, 'Tiếng Việt')
  assert.deepEqual(result.document.sections[2].data.records[0].technologies, ['J S'])
  assert.equal(readiness(result.document), '')
  const time = 1795900000000
  const key = operationKey(time)
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(Number.parseInt(key.slice(0, 13).replace('-', ''), 16), time)
})
