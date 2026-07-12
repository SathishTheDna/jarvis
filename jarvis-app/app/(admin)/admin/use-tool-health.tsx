'use client'

import { useEffect, useState } from 'react'

export type HealthStatus = 'online' | 'offline' | 'unknown'

type HealthResponse = {
  statuses: { id: string; name: string; status: 'online' | 'offline' }[]
  checkedAt: string
}

/**
 * Poll the admin health endpoint on an interval and expose a live
 * `toolId → status` map. Used by the Tools registry and the per-user matrix so
 * the UI reflects each MCP container's exact Online/Offline state in real time.
 * Only *active* servers are pinged server-side; anything else stays `unknown`.
 */
export function useToolHealth(intervalMs = 8000): {
  health: Record<string, HealthStatus>
  checkedAt: string | null
  loading: boolean
} {
  const [health, setHealth] = useState<Record<string, HealthStatus>>({})
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>

    async function poll() {
      try {
        const res = await fetch('/api/admin/health', { cache: 'no-store' })
        if (res.ok && active) {
          const data: HealthResponse = await res.json()
          const map: Record<string, HealthStatus> = {}
          for (const s of data.statuses) map[s.id] = s.status
          setHealth(map)
          setCheckedAt(data.checkedAt)
        }
      } catch {
        // Transient fetch failure — keep the last known statuses.
      } finally {
        if (active) {
          setLoading(false)
          timer = setTimeout(poll, intervalMs)
        }
      }
    }

    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [intervalMs])

  return { health, checkedAt, loading }
}

/** A small colored dot + label reflecting a single server's live status. */
export function HealthPill({ status }: { status: HealthStatus }) {
  const config =
    status === 'online'
      ? { dot: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400', label: 'Online' }
      : status === 'offline'
        ? { dot: 'bg-red-500', text: 'text-red-600 dark:text-red-400', label: 'Offline' }
        : { dot: 'bg-muted-foreground/40', text: 'text-muted-foreground', label: 'Checking…' }

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${config.text}`}>
      <span className={`size-2 rounded-full ${config.dot} ${status === 'online' ? 'animate-pulse' : ''}`} />
      {config.label}
    </span>
  )
}
