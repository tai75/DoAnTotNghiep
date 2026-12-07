import { useEffect, useMemo, useState } from 'react'
import { recruiterApi } from '../services/api'
import { mergeRecruiterApplication } from '../utils/mergeRecruiterApplication'

export function readApplicationId(searchParams) {
  const values = searchParams.getAll('applicationId')
  if (!values.length) return null
  return values.length === 1 ? positiveApplicationId(values[0]) ?? 0 : 0
}

function positiveApplicationId(value) {
  const id = Number(value)
  return /^[1-9]\d*$/.test(String(value)) && id <= 2_147_483_647 ? id : null
}

export function useRecruiterApplication(id) {
  const [retries, setRetries] = useState({})
  const retryNumber = retries[id]
  const request = useMemo(() => ({ id, retryNumber }), [id, retryNumber])
  const [result, setResult] = useState(null)

  useEffect(() => {
    if (!request.id) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const application = await recruiterApi.application(request.id, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (application?.id !== request.id) throw new Error('Application detail does not match the request')
        setResult({ request, application })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ request, error })
      }
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request])

  const current = result?.request === request ? result : null
  const error = current?.error
  const description = id === 0 ? 'Liên kết hồ sơ ứng tuyển không hợp lệ.'
    : [403, 404].includes(error?.status) ? 'Hồ sơ không tồn tại hoặc bạn không có quyền xem.'
      : error?.status === 401 ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
        : error ? 'Không thể tải hồ sơ ứng tuyển. Vui lòng thử lại.' : ''

  function retry(applicationId = id) {
    if (applicationId) setRetries(current => ({ ...current, [applicationId]: (current[applicationId] || 0) + 1 }))
  }

  function merge(applicationId, update) {
    setResult(current => current?.application?.id === applicationId
      ? { ...current, application: mergeRecruiterApplication(current.application, update) }
      : current)
  }

  return {
    application: current?.application,
    loading: Boolean(id && !current),
    description,
    canRetry: Boolean(error && ![401, 403, 404].includes(error.status)),
    retry,
    merge
  }
}
