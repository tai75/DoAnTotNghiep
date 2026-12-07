import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveRouteMetadata } from './routeMetadata.js'

test('public landing and directory routes permit indexing unless their data fails', () => {
  assert.deepEqual(resolveRouteMetadata('home', null), { description: undefined, indexable: true })
  for (const group of ['jobs', 'companies']) {
    const route = resolveRouteMetadata(group, null)
    assert.ok(route.description)
    assert.equal(route.indexable, true)
    assert.deepEqual(resolveRouteMetadata(group, false), { ...route, indexable: false })
  }
})

test('a public detail stays noindex until a boolean success report', () => {
  for (const group of ['job', 'company']) {
    const route = resolveRouteMetadata(group, null)
    assert.ok(route.description)
    assert.equal(route.indexable, false)
    for (const result of [undefined, false, 'true', { name: 'PRIVATE_CANARY' }]) {
      assert.deepEqual(resolveRouteMetadata(group, result), route)
    }
    assert.deepEqual(resolveRouteMetadata(group, true), { ...route, indexable: true })
  }
})

test('protected, auth, and unknown routes stay noindex even with an unrelated report', () => {
  for (const group of ['login', 'register', 'googleOnboarding', 'forgotPassword', 'resetPassword',
    'profile', 'cvBuilder', 'myJobs', 'recommendations', 'alerts', 'invitations', 'interviews', 'messages',
    'settings', 'recruiter', 'recruiterTalent', 'recruiterInterviews', 'admin', 'notFound', undefined, 'toString']) {
    const route = resolveRouteMetadata(group, true)
    assert.ok(route.description)
    assert.equal(route.indexable, false)
  }
})

test('a route rendering error uses its own description and removes permission to index', () => {
  for (const group of ['home', 'jobs', 'job', 'companies', 'company', 'admin']) {
    const route = resolveRouteMetadata(group, true, true)
    assert.equal(route.indexable, false)
    assert.equal(route.description, 'Không thể tải trang Job Connect.')
  }
})
