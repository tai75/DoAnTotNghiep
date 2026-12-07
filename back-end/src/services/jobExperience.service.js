const { z } = require('zod');

const maximumExperienceYears = 999.9;
const experienceRanges = {
  none: { equals: 0 },
  under_1: { gt: 0, lt: 1 },
  one_to_under_three: { gte: 1, lt: 3 },
  three_to_under_five: { gte: 3, lt: 5 },
  five_plus: { gte: 5, lte: maximumExperienceYears },
  unspecified: { equals: null }
};

const experienceQuerySchema = z.enum(Object.keys(experienceRanges), {
  error: 'experience phải là một giá trị bộ lọc kinh nghiệm hợp lệ'
}).optional();

const requiredYearsExperienceSchema = z.number().nonnegative().max(maximumExperienceYears)
  .refine((years) => Math.round(years * 10) / 10 === years, 'requiredYearsExperience chỉ được có tối đa một chữ số thập phân')
  .nullable().optional();

function experienceWhere(experience) {
  return experience === undefined ? {} : { requiredYearsExperience: experienceRanges[experience] };
}

module.exports = { experienceQuerySchema, requiredYearsExperienceSchema, experienceWhere };
