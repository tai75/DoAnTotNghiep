export const applicationStatusLabels = Object.freeze({
  APPLIED: 'Mới',
  REVIEWING: 'Đang xem',
  SHORTLISTED: 'Đã chọn',
  INTERVIEWING: 'Phỏng vấn',
  OFFERED: 'Đề nghị',
  ACCEPTED: 'Đã nhận',
  REJECTED: 'Từ chối',
  WITHDRAWN: 'Đã rút'
})

export const applicationStatuses = Object.freeze(Object.keys(applicationStatusLabels))
export const isReapplyHistoryEvent = (event) => event?.fromStatus === 'WITHDRAWN' && event.toStatus === 'APPLIED'

export function canReapply(application) {
  const eventId = application?.reapply?.withdrawalEventId
  return application?.status === 'WITHDRAWN' && Number.isSafeInteger(eventId) && eventId > 0 &&
    application.statusVersion === eventId && !application.reapply.blockedReason
}
export const terminalApplicationStatuses = Object.freeze(['ACCEPTED', 'REJECTED', 'WITHDRAWN'])
export const recruiterTargetStatuses = Object.freeze(['REVIEWING', 'SHORTLISTED', 'INTERVIEWING', 'OFFERED', 'ACCEPTED', 'REJECTED'])

export const applicationTransitionTypes = Object.freeze({
  DENIED: 'DENIED',
  NO_OP: 'NO_OP',
  DIRECT: 'DIRECT',
  CORRECTION: 'CORRECTION',
  CONDITIONAL: 'CONDITIONAL',
  INTERVIEW: 'INTERVIEW',
  INTERVIEW_CORRECTION: 'INTERVIEW_CORRECTION',
  WITHDRAW: 'WITHDRAW'
})

const recruiterTransitions = Object.freeze({
  APPLIED: Object.freeze({ REVIEWING: 'DIRECT', SHORTLISTED: 'DIRECT', INTERVIEWING: 'INTERVIEW', OFFERED: 'DIRECT', REJECTED: 'DIRECT' }),
  REVIEWING: Object.freeze({ SHORTLISTED: 'DIRECT', INTERVIEWING: 'INTERVIEW', OFFERED: 'DIRECT', REJECTED: 'DIRECT' }),
  SHORTLISTED: Object.freeze({ REVIEWING: 'CORRECTION', INTERVIEWING: 'INTERVIEW', OFFERED: 'DIRECT', REJECTED: 'DIRECT' }),
  INTERVIEWING: Object.freeze({ REVIEWING: 'CORRECTION', SHORTLISTED: 'CORRECTION', OFFERED: 'CONDITIONAL', REJECTED: 'DIRECT' }),
  OFFERED: Object.freeze({ REVIEWING: 'CORRECTION', SHORTLISTED: 'CORRECTION', INTERVIEWING: 'INTERVIEW_CORRECTION', ACCEPTED: 'DIRECT', REJECTED: 'DIRECT' }),
  ACCEPTED: Object.freeze({}),
  REJECTED: Object.freeze({}),
  WITHDRAWN: Object.freeze({})
})

export function isTerminalApplicationStatus(status) {
  return terminalApplicationStatuses.includes(status)
}

export function applicationTransitionType(currentStatus, targetStatus, actor = 'RECRUITER') {
  if (!applicationStatuses.includes(currentStatus) || !applicationStatuses.includes(targetStatus)) {
    return applicationTransitionTypes.DENIED
  }
  if (actor === 'CANDIDATE') {
    if (currentStatus === 'WITHDRAWN' && targetStatus === 'WITHDRAWN') return applicationTransitionTypes.NO_OP
    if (!isTerminalApplicationStatus(currentStatus) && targetStatus === 'WITHDRAWN') return applicationTransitionTypes.WITHDRAW
    return applicationTransitionTypes.DENIED
  }
  if (actor !== 'RECRUITER') return applicationTransitionTypes.DENIED
  if (currentStatus === targetStatus) {
    return recruiterTargetStatuses.includes(targetStatus)
      ? applicationTransitionTypes.NO_OP
      : applicationTransitionTypes.DENIED
  }
  return recruiterTransitions[currentStatus]?.[targetStatus] || applicationTransitionTypes.DENIED
}

export function canRecruiterTransition(currentStatus, targetStatus) {
  return applicationTransitionType(currentStatus, targetStatus) !== applicationTransitionTypes.DENIED
}

export function recruiterStatusOptions(currentStatus) {
  if (!applicationStatuses.includes(currentStatus)) return []
  return [
    currentStatus,
    ...recruiterTargetStatuses.filter((status) => applicationTransitionType(currentStatus, status) !== applicationTransitionTypes.DENIED && status !== currentStatus)
  ]
}

export function requiresApplicationTransitionReason(currentStatus, targetStatus, actor = 'RECRUITER') {
  return [applicationTransitionTypes.CORRECTION, applicationTransitionTypes.INTERVIEW_CORRECTION]
    .includes(applicationTransitionType(currentStatus, targetStatus, actor))
}

export function usesInterviewWorkflow(currentStatus, targetStatus) {
  return [applicationTransitionTypes.INTERVIEW, applicationTransitionTypes.INTERVIEW_CORRECTION]
    .includes(applicationTransitionType(currentStatus, targetStatus))
}
