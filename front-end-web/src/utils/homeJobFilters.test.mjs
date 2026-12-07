import assert from 'node:assert/strict'
import test from 'node:test'
import { buildHomeJobFilterOptions, filterHomeJobs, HOME_JOB_FILTER_ALL } from './homeJobFilters.js'

const jobs = [
  { id: 1, location: 'Hà Nội', minSalary: 10_000_000, maxSalary: 20_000_000, requiredYearsExperience: 0, company: { industry: 'Công nghệ' } },
  { id: 2, location: 'Đà Nẵng', minSalary: 10_000_000, maxSalary: 20_000_000, requiredYearsExperience: 2, company: { industry: 'Du lịch' } },
  { id: 3, location: 'Hà Nội', minSalary: null, maxSalary: null, requiredYearsExperience: null, company: {} }
]

test('lists all current provinces and derives the other filter options from jobs', () => {
  const options = buildHomeJobFilterOptions(jobs)
  assert.equal(new Set(options.location.map(({ value }) => value)).size, 34)
  assert.ok(options.location.some(({ value }) => value === 'Cao Bằng'))
  assert.ok(!options.location.some(({ value }) => value === 'Bình Dương'))
  assert.deepEqual(options.salary.map(({ label }) => label), ['10 triệu – 20 triệu', 'Thỏa thuận'])
  assert.deepEqual(options.experience.map(({ value }) => value), [
    'none', 'under_1', 'one_to_under_three', 'three_to_under_five', 'five_plus', 'unspecified'
  ])
  assert.deepEqual(options.industry.map(({ label }) => label), ['Công nghệ', 'Du lịch'])
})

test('filters the loaded list exactly and All restores it', () => {
  assert.deepEqual(filterHomeJobs(jobs, 'salary', 'negotiable').map(({ id }) => id), [3])
  assert.deepEqual(filterHomeJobs(jobs, 'industry', 'Du lịch').map(({ id }) => id), [2])
  assert.equal(filterHomeJobs(jobs, 'salary', HOME_JOB_FILTER_ALL).length, jobs.length)
})

test('offers canonical province labels for API requests', () => {
  const values = buildHomeJobFilterOptions(jobs).location.map(({ value }) => value)
  assert.equal(values.length, 34)
  assert.ok(values.includes('TP. Hồ Chí Minh'))
  assert.ok(values.includes('Hải Phòng'))
  assert.ok(!values.includes('Bình Dương'))
})
