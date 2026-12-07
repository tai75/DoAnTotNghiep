import { describe, expect, it } from 'vitest'

const { experienceQuerySchema, experienceWhere, requiredYearsExperienceSchema } = require('../../src/services/jobExperience.service')

describe('job experience schemas and predicates', () => {
  it.each([
    ['none', { equals: 0 }],
    ['under_1', { gt: 0, lt: 1 }],
    ['one_to_under_three', { gte: 1, lt: 3 }],
    ['three_to_under_five', { gte: 3, lt: 5 }],
    ['five_plus', { gte: 5, lte: 999.9 }],
    ['unspecified', { equals: null }]
  ])('maps %s to its exact Prisma Decimal condition', (bucket, predicate) => {
    expect(experienceQuerySchema.parse(bucket)).toBe(bucket)
    expect(experienceWhere(bucket)).toEqual({ requiredYearsExperience: predicate })
  })

  it('keeps query omission independent of null and zero', () => {
    expect(experienceQuerySchema.parse(undefined)).toBeUndefined()
    expect(experienceWhere(undefined)).toEqual({})
    expect(requiredYearsExperienceSchema.parse(undefined)).toBeUndefined()
    expect(requiredYearsExperienceSchema.parse(null)).toBeNull()
    expect(requiredYearsExperienceSchema.parse(0)).toBe(0)
  })

  it.each(['', 'NONE', 'none ', 'none,five_plus', ['none'], ['none', 'none'], { min: 0 }, null, 0])(
    'rejects invalid experience query value %j',
    (value) => expect(experienceQuerySchema.safeParse(value).success).toBe(false)
  )

  it('accepts every nonnegative tenth representable in DECIMAL(4,1)', () => {
    const failures = []
    for (let tenths = 0; tenths <= 9999; tenths++) {
      const years = tenths / 10
      const result = requiredYearsExperienceSchema.safeParse(years)
      if (!result.success || result.data !== years) failures.push(years)
    }
    expect(failures).toEqual([])
  })

  it.each([-0.1, 0.01, 0.30000000000000004, 999.91, 1000, Infinity, NaN, '', '0', true, [], {}])(
    'rejects %j as written experience',
    (value) => expect(requiredYearsExperienceSchema.safeParse(value).success).toBe(false)
  )
})
