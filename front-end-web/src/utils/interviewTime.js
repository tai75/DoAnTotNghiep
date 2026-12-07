const minute = 60_000
const hour = 60 * minute

export function interviewTimeFormatter(timezone) {
  if (typeof timezone !== 'string' || !timezone || /^[+-]/.test(timezone)) return null
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    })
  } catch {
    return null
  }
}

function localTimestamp(formatter, instant) {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]))
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}

export function interviewInputTime(formatter, utcInstant) {
  if (!formatter || !utcInstant) return ''
  const date = new Date(utcInstant)
  return Number.isFinite(date.getTime()) ? localTimestamp(formatter, date).slice(0, 16) : ''
}

export function resolveInterviewInput(formatter, value, originalInstant) {
  if (!formatter || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return { error: 'invalid' }
  if (value === interviewInputTime(formatter, originalInstant)) return { date: new Date(originalInstant) }

  // Treat the calendar fields as a UTC reference to discover surrounding IANA offsets.
  const local = `${value}:00`
  const wallTime = new Date(`${local}Z`)
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 16) !== value) return { error: 'invalid' }
  const reference = wallTime.getTime()
  const offsets = new Set()
  for (let sample = reference - 36 * hour; sample <= reference + 36 * hour; sample += hour) {
    offsets.add(Date.parse(`${localTimestamp(formatter, sample)}Z`) - sample)
  }

  // A round trip can yield zero instants (skipped time), one, or two (repeated time).
  const instants = [...offsets].map(offset => reference - offset)
    .filter(instant => localTimestamp(formatter, instant) === local)
  if (instants.length === 1) return { date: new Date(instants[0]) }
  return { error: instants.length ? 'ambiguous' : 'gap' }
}
