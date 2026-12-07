import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoutesFromElements, matchRoutes, Navigate, Route, useLocation, useRoutes } from 'react-router-dom'
import { useAuth } from '../context/auth'
import LoadingScreen from '../components/LoadingScreen'
import RouteErrorBoundary from '../components/RouteErrorBoundary'
import { getPostAuthDestination, getRolePath } from './authRedirect'
import { clearGoogleReturn, hasGoogleReturn } from './googleAuth'
import { PublishRecoveryContext, usePublishRecoverySession } from '../features/cvBuilder/publishRecovery'
import useDocumentMeta, { RouteIndexingContext } from '../hooks/useDocumentMeta'
import { resolveRouteMetadata } from './routeMetadata'

const AuthPage = lazy(() => import('../pages/AuthPage'))
const JobBoardPage = lazy(() => import('../pages/JobBoardPage'))
const CompanyPage = lazy(() => import('../pages/CompanyPage'))
const HomePage = lazy(() => import('../pages/HomePage'))
const CompaniesPage = lazy(() => import('../pages/CompaniesPage'))
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'))
const AdminDashboardPage = lazy(() => import('../pages/AdminDashboardPage'))
const CandidateProfilePage = lazy(() => import('../pages/CandidateProfilePage'))
const CvBuilderPage = lazy(() => import('../features/cvBuilder/BuilderPage'))
const MyJobsPage = lazy(() => import('../pages/MyJobsPage'))
const RecruiterDashboardPage = lazy(() => import('../pages/RecruiterDashboardPage'))
const RecommendationsPage = lazy(() => import('../pages/RecommendationsPage'))
const AlertsPage = lazy(() => import('../pages/AlertsPage'))
const RecruiterTalentPage = lazy(() => import('../pages/RecruiterTalentPage'))
const MessagesPage = lazy(() => import('../pages/MessagesPage'))
const CandidateInvitationsPage = lazy(() => import('../pages/CandidateInvitationsPage'))
const CandidateInterviewsPage = lazy(() => import('../pages/CandidateInterviewsPage'))
const RecruiterInterviewsPage = lazy(() => import('../pages/RecruiterInterviewsPage'))
const AccountSettingsPage = lazy(() => import('../pages/AccountSettingsPage'))

function RoleGuard({ roles, children }) {
  const { session, isLoading } = useAuth()
  const location = useLocation()
  if (isLoading) return <LoadingScreen />
  if (!session) return <Navigate to={`/login?returnTo=${encodeURIComponent(`${location.pathname}${location.search}${location.hash}`)}`} replace />
  return roles.includes(session.user.role) ? children : <Navigate to={getRolePath(session.user.role)} replace />
}

function GuestRoute() {
  const { session, isLoading } = useAuth()
  const location = useLocation()
  const googleReturn = location.pathname === '/login' && hasGoogleReturn()
  useEffect(() => {
    if (session) clearGoogleReturn()
  }, [session])
  if (isLoading) return googleReturn ? <AuthPage authenticating /> : <LoadingScreen />
  if (session) {
    const returnTo = new URLSearchParams(location.search).get('returnTo')
    return <Navigate to={getPostAuthDestination(session.user.role, returnTo)} replace />
  }
  return <AuthPage />
}

const routeDefinitions = createRoutesFromElements(<>
    <Route path="/login" handle="login" element={<GuestRoute />} />
    <Route path="/register" handle="register" element={<GuestRoute />} />
    <Route path="/login/google/onboarding" handle="googleOnboarding" element={<GuestRoute />} />
    <Route path="/" handle="home" element={<HomePage />} />
    <Route path="/admin/*" handle="admin" element={<RoleGuard roles={['ADMIN']}><AdminDashboardPage /></RoleGuard>} />
    <Route path="/recruiter/talent" handle="recruiterTalent" element={<RoleGuard roles={['RECRUITER']}><RecruiterTalentPage /></RoleGuard>} />
    <Route path="/recruiter/interviews" handle="recruiterInterviews" element={<RoleGuard roles={['RECRUITER']}><RecruiterInterviewsPage /></RoleGuard>} />
    <Route path="/recruiter/interviews/:id" handle="recruiterInterviews" element={<RoleGuard roles={['RECRUITER']}><RecruiterInterviewsPage /></RoleGuard>} />
    <Route path="/recruiter/*" handle="recruiter" element={<RoleGuard roles={['RECRUITER']}><RecruiterDashboardPage /></RoleGuard>} />
    <Route path="/jobs" handle="jobs" element={<JobBoardPage />} />
    <Route path="/jobs/:id" handle="job" element={<JobBoardPage />} />
    <Route path="/companies" handle="companies" element={<CompaniesPage />} />
    <Route path="/companies/:id" handle="company" element={<CompanyPage />} />
    <Route path="/recommendations" handle="recommendations" element={<RoleGuard roles={['CANDIDATE']}><RecommendationsPage /></RoleGuard>} />
    <Route path="/profile" handle="profile" element={<RoleGuard roles={['CANDIDATE']}><CandidateProfilePage /></RoleGuard>} />
    <Route path="/cv-builder" handle="cvBuilder" element={<RoleGuard roles={['CANDIDATE']}><CvBuilderPage /></RoleGuard>} />
    <Route path="/cv-builder/drafts" handle="cvBuilder" element={<RoleGuard roles={['CANDIDATE']}><CvBuilderPage /></RoleGuard>} />
    <Route path="/cv-builder/drafts/:id" handle="cvBuilder" element={<RoleGuard roles={['CANDIDATE']}><CvBuilderPage /></RoleGuard>} />
    <Route path="/settings" handle="settings" element={<RoleGuard roles={['CANDIDATE', 'RECRUITER', 'ADMIN']}><AccountSettingsPage /></RoleGuard>} />
    <Route path="/alerts" handle="alerts" element={<RoleGuard roles={['CANDIDATE']}><AlertsPage /></RoleGuard>} />
    <Route path="/my-jobs" handle="myJobs" element={<RoleGuard roles={['CANDIDATE']}><MyJobsPage /></RoleGuard>} />
    <Route path="/invitations" handle="invitations" element={<RoleGuard roles={['CANDIDATE']}><CandidateInvitationsPage /></RoleGuard>} />
    <Route path="/invitations/:id" handle="invitations" element={<RoleGuard roles={['CANDIDATE']}><CandidateInvitationsPage /></RoleGuard>} />
    <Route path="/interviews" handle="interviews" element={<RoleGuard roles={['CANDIDATE']}><CandidateInterviewsPage /></RoleGuard>} />
    <Route path="/interviews/:id" handle="interviews" element={<RoleGuard roles={['CANDIDATE']}><CandidateInterviewsPage /></RoleGuard>} />
    <Route path="/messages" handle="messages" element={<RoleGuard roles={['CANDIDATE', 'RECRUITER']}><MessagesPage /></RoleGuard>} />
    <Route path="/applications" handle="myJobs" element={<Navigate to="/my-jobs?tab=applied" replace />} />
    <Route path="/saved-jobs" handle="myJobs" element={<Navigate to="/my-jobs?tab=saved" replace />} />
    <Route path="*" handle="notFound" element={<NotFoundPage />} />
</>)

export default function AppRoutes() {
  const { session } = useAuth()
  const location = useLocation()
  const content = useRoutes(routeDefinitions)
  const owner = session?.user.role === 'CANDIDATE' ? session.user.id : null
  const sessionId = owner ? session.draftSessionId : null
  const publishRecovery = usePublishRecoverySession(owner, sessionId)

  const { pathname } = location
  // Each pathname visit confirms its own eligibility, including a Back/Forward visit.
  const [visit, setVisit] = useState(() => ({ pathname, token: {}, indexable: null }))
  if (visit.pathname !== pathname) setVisit({ pathname, token: {}, indexable: null })
  const reportIndexable = useCallback((indexable) => {
    setVisit(current => current.token === visit.token && current.indexable !== indexable
      ? { ...current, indexable }
      : current)
  }, [visit.token])
  const [renderError, setRenderError] = useState(false)
  const group = matchRoutes(routeDefinitions, location)?.at(-1)?.route.handle
  useDocumentMeta(resolveRouteMetadata(group, visit.pathname === pathname ? visit.indexable : null, renderError))

  return <PublishRecoveryContext.Provider value={publishRecovery}>
    <RouteIndexingContext.Provider value={reportIndexable}>
      <RouteErrorBoundary onError={() => setRenderError(true)}>
        <Suspense fallback={<LoadingScreen />}>{content}</Suspense>
      </RouteErrorBoundary>
    </RouteIndexingContext.Provider>
  </PublishRecoveryContext.Provider>
}
