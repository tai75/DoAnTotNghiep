const { demoJobExclusion } = require('./batchDemoPublication.service');

function publicJobEligibility(now = new Date(), { includeDemo = false } = {}) {
  return {
    status: 'PUBLISHED',
    company: { status: 'ACTIVE' },
    ...demoJobExclusion(includeDemo),
    OR: [
      { deadline: { gte: now } },
      { deadline: null }
    ]
  };
}

module.exports = { publicJobEligibility };
