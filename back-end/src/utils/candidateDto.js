// These projections are the Candidate wire contracts. Queries may select more
// for ownership or scoring, but responses use only the corresponding contract.
const skill = { id: true, name: true };
const historyJob = {
  id: true, title: true, location: true, employmentType: true, status: true, deadline: true, requiresCv: true,
  company: { select: { name: true, logoUrl: true, status: true } }
};
const savedJobReceipt = { jobId: true };
const savedJob = { ...savedJobReceipt, job: { select: historyJob } };
const applicationResume = { id: true, fileName: true, mimeType: true, size: true };
const resume = { ...applicationResume, isDefault: true, createdAt: true };
const historyEvent = { id: true, fromStatus: true, toStatus: true, note: true, createdAt: true };
const applicationReceipt = { id: true, jobId: true, status: true, appliedAt: true, resumeId: true };
const withdrawReceipt = { id: true, status: true };
const application = {
  ...applicationReceipt, resume: { select: applicationResume }, job: { select: historyJob },
  history: { select: historyEvent, orderBy: { createdAt: 'asc' } }
};
const applicationDetail = {
  ...application, coverLetter: true,
  answers: { select: {
    questionId: true, answer: true,
    question: { select: { id: true, type: true, question: true, options: true, isRequired: true } }
  } }
};
const education = { id: true, school: true, major: true, degree: true, fromDate: true, toDate: true };
const experience = { id: true, title: true, company: true, description: true, fromDate: true, toDate: true, isCurrent: true };
const project = { id: true, name: true, description: true, link: true, technologies: true };
const resumeOrder = [{ isDefault: 'desc' }, { createdAt: 'desc' }];
const profile = {
  id: true, headline: true, bio: true, location: true, yearsExperience: true, education: true,
  desiredPosition: true, desiredSalary: true, desiredLocation: true, desiredEmploymentType: true, isSearchable: true,
  user: { select: { fullName: true } },
  skills: { select: { skillId: true, skill: { select: skill } } },
  educations: { select: education, orderBy: { fromDate: 'desc' } },
  experiences: { select: experience, orderBy: { fromDate: 'desc' } },
  projects: { select: project, orderBy: { id: 'desc' } },
  resumes: { where: { archivedAt: null }, select: resume, orderBy: resumeOrder }
};
const interview = {
  id: true, round: true, status: true, version: true, scheduledStart: true, scheduledEnd: true, timezone: true,
  mode: true, location: true, meetingUrl: true, candidateInstructions: true, candidateResponseNote: true,
  proposedStart: true, proposedEnd: true,
  application: { select: { job: { select: { title: true, company: { select: { id: true, name: true } } } } } }
};
const recommendationJob = {
  id: true, title: true, location: true, minSalary: true, maxSalary: true, company: { select: { name: true } }
};
const recommendationMatch = {
  score: true, explanation: true, matchedSkills: { select: skill }, missingSkills: { select: skill }
};

function serialize(row, fields) {
  if (row == null) return row;
  if (Array.isArray(row)) return row.map(item => serialize(item, fields));
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => {
    const value = row[key];
    if (field.select) return [key, serialize(value, field.select)];
    // Both JSON-backed fields have a string-array contract, including legacy nulls.
    if (key === 'options' || key === 'technologies') {
      return [key, Array.isArray(value) ? value.filter(item => typeof item === 'string') : null];
    }
    return [key, value];
  }));
}

module.exports = {
  serialize, savedJob, savedJobReceipt, resume, resumeOrder, profile, education, experience, project,
  application, applicationDetail, applicationReceipt, withdrawReceipt,
  interview, recommendationJob, recommendationMatch
};
