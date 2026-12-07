import assert from 'node:assert/strict'
import test from 'node:test'
import {
  googleCallbackError, googleReturnTo, googleAuthorizationUrl, onboardingPayload, completedGoogleSession, onboardingError
} from './googleAuth.js'
import { getPostAuthDestination } from './authRedirect.js'

test('handles only a single approved callback error value', () => {
  for (const value of ['cancelled', 'expired', 'sign_in_required', 'unavailable']) {
    assert.equal(googleCallbackError('?googleError=' + value), value)
  }
  for (const query of ['?googleError=access_denied', '?googleError=secret', '?googleError=constructor',
    '?googleError=cancelled&googleError=cancelled', '?token=never-read']) {
    assert.equal(googleCallbackError(query), null)
  }
})

test('preflights returnTo and preserves the final role allowlist', () => {
  const withReturnTo = value => '?returnTo=' + encodeURIComponent(value)
  const valid = '/jobs/42?sort=newest#detail'
  assert.equal(googleReturnTo(withReturnTo(valid)), valid)
  assert.equal(googleReturnTo(withReturnTo('/recruiter/talent')), '/recruiter/talent')
  for (const value of ['/admin', '//example.test', 'https://example.test', '/login', '/\\example.test']) {
    assert.equal(googleReturnTo(withReturnTo(value)), undefined)
  }
  assert.equal(googleReturnTo('?returnTo=/jobs&returnTo=/profile'), undefined)
  assert.equal(getPostAuthDestination('CANDIDATE', '/recruiter'), '/')
  assert.equal(getPostAuthDestination('RECRUITER', '/profile?tab=resumes'), '/recruiter')
})

test('navigates only to the fixed HTTPS Google authorization endpoint', () => {
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?response_type=code'
  assert.equal(googleAuthorizationUrl(url), url)
  for (const value of ['javascript:alert(1)', '//accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com.fake.test/o/oauth2/v2/auth',
    'https://user:password@accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com/o/oauth2/v2/auth#unsafe', 'https://accounts.google.com/other', undefined]) {
    assert.equal(googleAuthorizationUrl(value), null)
  }
})

test('uses a strict role-specific payload and validates trimmed lengths', () => {
  const person = onboardingPayload('CANDIDATE', { fullName: ' Tên Người Dùng ', phone: ' 09123 ', email: 'ignored', companyName: 'ignored' })
  assert.deepEqual(person, { errors: {}, data: { role: 'CANDIDATE', fullName: 'Tên Người Dùng', phone: '09123' } })
  const company = onboardingPayload('RECRUITER', { fullName: 'Người Dùng', companyName: ' Doanh nghiệp ' })
  assert.deepEqual(company, { errors: {}, data: { role: 'RECRUITER', fullName: 'Người Dùng', companyName: 'Doanh nghiệp' } })
  assert.deepEqual(Object.keys(onboardingPayload('RECRUITER', { fullName: ' A ', companyName: '', phone: '1'.repeat(31) }).errors),
    ['fullName', 'phone', 'companyName'])
  assert.ok(onboardingPayload('ADMIN', { fullName: 'Tên Hợp Lệ' }).errors.role)
  assert.ok(onboardingPayload('CANDIDATE', { fullName: 'a'.repeat(151) }).errors.fullName)
  assert.ok(onboardingPayload('RECRUITER', { fullName: 'Tên Hợp Lệ', companyName: 'a'.repeat(181) }).errors.companyName)
})

test('requires a confirmed Job Connect session for the submitted role', () => {
  const result = { user: { id: 1, role: 'CANDIDATE', status: 'ACTIVE' }, token: 'fixture-value' }
  assert.equal(completedGoogleSession(result, 'CANDIDATE'), true)
  assert.equal(completedGoogleSession(result, 'RECRUITER'), false)
  assert.equal(completedGoogleSession(result, 'ADMIN'), false)
  assert.equal(completedGoogleSession({ ...result, token: '' }, 'CANDIDATE'), false)
  assert.equal(completedGoogleSession({ ...result, user: { ...result.user, status: 'BANNED' } }, 'CANDIDATE'), false)
})

test('maps onboarding statuses to safe recoveries without copying server messages', () => {
  for (const status of [400, 403, 415, 429]) {
    assert.ok(onboardingError({ status, message: 'internal secret' }, 'complete').inline)
    assert.doesNotMatch(onboardingError({ status, message: 'internal secret' }, 'complete').inline, /internal secret/)
  }
  assert.deepEqual(onboardingError({ status: 409 }, 'complete'), { state: 'sign_in_required' })
  assert.deepEqual(onboardingError({ status: 410 }, 'complete'), { state: 'onboarding_expired' })
  for (const status of [0, 503]) {
    assert.deepEqual(onboardingError({ status }, 'complete'), { state: 'completion_unknown' })
    assert.ok(onboardingError({ status }, 'cancel').inline)
  }
})
