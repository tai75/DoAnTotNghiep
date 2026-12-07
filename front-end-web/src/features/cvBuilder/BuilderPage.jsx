import { useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import AppShell from '../../components/AppShell'
import { useAuth } from '../../context/auth'
import { cvApi } from './api'
import { DRAFTS } from './model'
import { BuilderLoad } from './BuilderChrome'
import Gallery from './Gallery'
import DraftList from './DraftList'
import Editor from './Editor'
import PublishRecoveryPanel from './PublishRecoveryPanel'
import { publishEnabled, usePublishRecovery } from './publishRecovery'
import './cvBuilder.css'

export default function BuilderPage() {
  const { session, logout } = useAuth()
  const { pathname } = useLocation()
  const { id } = useParams()
  const recovery = usePublishRecovery(id)
  const user = session.user
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState(null)
  const route = session.draftSessionId + ':' + pathname + ':' + attempt
  const current = result?.route === route ? result : null
  const title = id ? 'Chỉnh sửa CV' : pathname === DRAFTS ? 'Bản nháp của tôi' : 'Thư viện mẫu CV'
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const catalog = await cvApi.catalog(controller.signal)
      if (catalog.schemaVersion !== 1 || !catalog.templates?.length) throw new Error('Phiên bản Trình tạo CV chưa được hỗ trợ.')
      try {
        const data = id ? await cvApi.read(id, controller.signal) : await cvApi.list(controller.signal)
        if (!controller.signal.aborted) setResult({ route, catalog, data })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ route, error, unavailable: error.status === 404 })
      }
    }
    load().catch(error => {
      if (!controller.signal.aborted) setResult({ route, error, unavailable: error.status === 404 })
    })
    return () => controller.abort()
  }, [id, route])

  if (id && current?.data) return <Editor key={session.draftSessionId + ':' + id} draft={current.data} catalog={current.catalog}
    user={user} logout={logout} publishRecovery={recovery} />
  return <AppShell user={user} logout={logout}>
    <main className="cv-main" id="main-content">
      {!current?.data ? <><h1>{title}</h1>{id && publishEnabled && recovery.pointer && <PublishRecoveryPanel recovery={recovery} />}
        <BuilderLoad unavailable={current?.unavailable} error={current?.error}
        loading={!current} onRetry={() => retry(n => n + 1)} /></> : pathname === DRAFTS ?
        <DraftList initial={current.data} catalog={current.catalog} /> : <Gallery catalog={current.catalog} quota={current.data.quota} />}
    </main>
  </AppShell>
}
