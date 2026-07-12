import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

/**
 * Live health-check pinging for the registered MCP Docker containers (§ admin
 * real-time status). Target URLs are derived from the DB registry
 * (`public.tools.endpoint_url`) and the health path is env-driven
 * (`MCP_HEALTH_PATH`, default `/healthz`) — never hard-coded.
 */

export type ToolHealth = {
  id: string
  name: string
  status: 'online' | 'offline'
}

/** The health-check path exposed by every MCP container. Env-driven. */
function healthPath(): string {
  const path = process.env.MCP_HEALTH_PATH || '/healthz'
  return path.startsWith('/') ? path : `/${path}`
}

/** Per-ping timeout budget (ms). Env-driven, reusing the MCP timeout knob. */
function pingTimeoutMs(): number {
  const raw = Number(process.env.MCP_HEALTH_TIMEOUT_MS ?? process.env.MCP_TOOL_TIMEOUT_MS ?? '5000')
  return Number.isFinite(raw) && raw > 0 ? raw : 5000
}

/**
 * Derive the health-check URL from a registered MCP endpoint. The registry
 * stores the Streamable-HTTP endpoint (e.g. `http://mcp-websearch:3010/mcp`);
 * the health probe swaps the path for {@link healthPath}. When the Host runs on
 * the host machine (`MCP_HOST_LOOPBACK=1`), the compose hostname is rewritten to
 * `localhost` — mirroring the registry's own reachability rewrite.
 */
export function healthUrlFor(endpointUrl: string): string | null {
  try {
    const parsed = new URL(endpointUrl)
    parsed.pathname = healthPath()
    parsed.search = ''
    parsed.hash = ''
    if (process.env.MCP_HOST_LOOPBACK) {
      parsed.hostname = 'localhost'
    }
    return parsed.toString()
  } catch {
    return null
  }
}

/** Ping a single health URL, resolving to `true` only on a 2xx response. */
async function ping(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), pingTimeoutMs())
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ping every **active** MCP server in the registry and return each one's live
 * Online/Offline status. Servers are read from `public.tools` through the
 * supplied Supabase client (service-role, so all registered servers are seen).
 * Pings run in parallel; an unreachable or non-2xx endpoint is reported
 * `offline` rather than throwing.
 */
export async function pingActiveServers(
  supabase: SupabaseClient<Database>,
): Promise<ToolHealth[]> {
  const { data, error } = await supabase
    .from('tools')
    .select('id, name, endpoint_url, is_active')
    .eq('is_active', true)

  if (error || !data) {
    return []
  }

  return Promise.all(
    data.map(async (tool): Promise<ToolHealth> => {
      const url = healthUrlFor(tool.endpoint_url)
      const online = url ? await ping(url) : false
      return { id: tool.id, name: tool.name, status: online ? 'online' : 'offline' }
    }),
  )
}
