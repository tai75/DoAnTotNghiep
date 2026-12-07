import { createContext, useContext, useLayoutEffect } from 'react'

const defaultDescription = typeof document === 'undefined' ? '' : document.head.querySelector('meta[name="description"]').content

export const RouteIndexingContext = createContext(null)

export function useRouteIndexing(indexable) {
  const report = useContext(RouteIndexingContext)
  useLayoutEffect(() => {
    report?.(indexable)
  }, [report, indexable])
}

export default function useDocumentMeta({ description, indexable }) {
  useLayoutEffect(() => {
    document.head.querySelector('meta[name="description"]').content = description ?? defaultDescription
    const robots = document.head.querySelector('meta[name="robots"]')
    if (indexable) {
      robots?.remove()
    } else if (!robots) {
      const meta = document.createElement('meta')
      meta.name = 'robots'
      meta.content = 'noindex'
      document.head.appendChild(meta)
    }
  }, [description, indexable])
}
