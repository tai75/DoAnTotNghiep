export function mergeRecruiterApplication(current, update) {
  const merged = { ...current, ...update }
  if (current.resume?.availability === 'UNAVAILABLE' && update?.resume?.id === current.resume.id) {
    merged.resume = { ...update.resume, availability: current.resume.availability }
  }
  if (!update?.candidate) return merged

  const candidate = {
    ...current.candidate,
    ...update.candidate,
    user: { ...current.candidate?.user, ...update.candidate.user },
    skills: Array.isArray(update.candidate.skills)
      ? update.candidate.skills
      : (Array.isArray(current.candidate?.skills) ? current.candidate.skills : [])
  }

  return { ...merged, candidate }
}
