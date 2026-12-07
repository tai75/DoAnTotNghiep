import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { isCurrentSession, recommendationApi } from '../services/api'
import { useAuth } from '../context/auth'
import AppShell from '../components/AppShell'
import { EmptyState, ErrorState } from '../components/ui'
import formatSalary from '../utils/formatJobSalary'
import { getMatchPresentation, matchProfileBasis } from '../utils/matchPresentation'
import '../board.css'

function RecommendedJob({ item }) {
  const presentation = getMatchPresentation(item.match)
  const skillReason = presentation.criteria?.skill.reason
  return <article className="recommendation-card">
    <h2>{item.title}</h2>
    <p>{item.company?.name} · {item.location || 'Địa điểm linh hoạt'}</p>
    <strong>{formatSalary(item)}</strong>
    <div className="match-summary">
      <strong>{presentation.title}</strong>
      {presentation.coverage && <p>{presentation.coverage}</p>}
      {presentation.note && <p>{presentation.note}</p>}
    </div>
    {skillReason && <p className="recommendation-reason">{skillReason}</p>}
    {presentation.salaryNotice && <p className="recommendation-reason match-salary-notice">{presentation.salaryNotice}</p>}
    <div className="recommendation-skills">
      {(item.match.matchedSkills ?? []).map((skill) => <span className="matched" key={skill.id || skill.name}>✓ {skill.name}</span>)}
      {(item.match.missingSkills ?? []).map((skill) => <span className="missing" key={skill.id || skill.name}>Kỹ năng bắt buộc chưa có trong hồ sơ: {skill.name}</span>)}
    </div>
    <Link className="primary-button" to={`/jobs/${item.id}`}>Xem chi tiết việc làm</Link>
  </article>
}

function RecommendationResults({ context }) {
  const [request, setRequest] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!isCurrentSession(context)) return
    const controller = new AbortController()
    const isCurrent = () => !controller.signal.aborted && isCurrentSession(context)
    recommendationApi.jobs(20, { signal: controller.signal }).then((items) => {
      if (isCurrent()) setResult({ request, items })
    }).catch((error) => {
      if (isCurrent()) setResult({ request, error: error.message })
    })
    return () => controller.abort()
  }, [context, request])

  if (result?.request !== request) return <p className="recommendation-state" role="status">Đang tải việc làm phù hợp...</p>
  if (result.error) return <ErrorState title="Chưa tải được việc làm gợi ý" description={result.error} onRetry={() => setRequest((current) => current + 1)} />
  if (result.items.length) return <section className="recommendation-grid">{result.items.map((item) => <RecommendedJob key={item.id} item={item} />)}</section>
  return <EmptyState title="Chưa có việc làm gợi ý" description="Cập nhật hồ sơ để nhận gợi ý phù hợp hơn, hoặc khám phá các tin đang tuyển." action={<div className="recommendation-empty-actions">
    <Link className="ui-button ui-button-primary" to="/profile">Cập nhật hồ sơ</Link>
    <Link className="secondary-button" to="/jobs">Tìm việc làm</Link>
  </div>} />
}

export default function RecommendationsPage() {
  const { session, logout } = useAuth()
  return <AppShell user={session.user} logout={logout}>
    <main className="recommendation-shell">
      <header className="recommendation-header">
        <Link to="/jobs">← Tìm việc</Link>
        <h1>Việc làm dành cho bạn</h1>
        <p>{matchProfileBasis}</p>
      </header>
      <RecommendationResults key={session.context.generation} context={session.context} />
    </main>
  </AppShell>
}
