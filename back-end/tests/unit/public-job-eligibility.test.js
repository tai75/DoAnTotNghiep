import { describe, expect, it } from 'vitest'

const eligibilityModule = await import('../../src/services/publicJobEligibility.service.js')
const { publicJobEligibility } = eligibilityModule.default || eligibilityModule

describe('public job eligibility', () => {
  it('requires public eligibility and excludes DEV demo jobs by default', () => {
    const now = new Date('2030-06-15T12:00:00.000Z')

    expect(publicJobEligibility(now)).toEqual({
      status: 'PUBLISHED',
      company: { status: 'ACTIVE' },
      NOT: {
        AND: [
          { moderationNote: { not: null } },
          { moderationNote: '[JOBCONNECT_DEV_BATCH01]' }
        ]
      },
      OR: [
        { deadline: { gte: now } },
        { deadline: null }
      ]
    })
  })

  it.each(['DRAFT', 'PENDING', 'CLOSED', 'REJECTED'])(
    'does not broaden the public status predicate to %s',
    (status) => {
      const where = publicJobEligibility(new Date('2030-06-15T12:00:00.000Z'))

      expect(where.status).toBe('PUBLISHED')
      expect(where.status).not.toBe(status)
    }
  )

  it('does not admit suspended companies or expired deadlines into the predicate', () => {
    const now = new Date('2030-06-15T12:00:00.000Z')
    const where = publicJobEligibility(now)

    expect(where.company).toEqual({ status: 'ACTIVE' })
    expect(where.company.status).not.toBe('SUSPENDED')
    expect(where.OR).toEqual([
      { deadline: { gte: now } },
      { deadline: null }
    ])
    expect(where.OR).not.toContainEqual({ deadline: { lt: now } })
  })
})
