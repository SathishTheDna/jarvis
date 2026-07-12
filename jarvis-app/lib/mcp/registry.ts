import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

/**
 * A registered MCP server (one row of `public.tools`), normalized to camelCase.
 * The Host treats each server as an opaque capability provider — it is
 * discovered from the DB registry, never hard-coded. Env `MCP_SERVERS` is only
 * a one-time bootstrap seed for the registry, never the runtime source (§5.1).
 */
export type McpServer = {
  /** `public.tools.id` — also the `tool_id` used for binary RBAC grants. */
  id: string
  name: string
  description: string | null
  /** Internal Streamable-HTTP endpoint (e.g. `http://mcp-websearch:3010/mcp`). */
  endpointUrl: string
  rootFolderPath: string
  /**
   * Corpus tag for a folder-as-a-corpus row (file-knowledge). `null` for
   * ordinary single-endpoint servers (e.g. web search). Many corpus rows share
   * one `endpointUrl`; the Host groups by endpoint and binds the granted corpora
   * out-of-band so the multi-corpus server is connected exactly once.
   */
  corpus: string | null
}

/**
 * Make a registered endpoint reachable from the current process. The registry
 * stores compose-internal hostnames (e.g. `http://mcp-websearch:3010/mcp`),
 * which only resolve for a containerized Host on the compose network. When the
 * Host runs on the *host* (local `pnpm dev`), those names don't resolve, so set
 * `MCP_HOST_LOOPBACK=1` to rewrite each endpoint's host to `localhost` — the
 * loopback-published compose port. No-op in production (containerized Host),
 * where the service names resolve directly.
 */
function toReachableEndpoint(url: string): string {
  if (!process.env.MCP_HOST_LOOPBACK) {
    return url
  }
  try {
    const parsed = new URL(url)
    parsed.hostname = 'localhost'
    return parsed.toString()
  } catch {
    return url
  }
}

/**
 * Load every active MCP server from the central registry (`public.tools`
 * where `is_active = true`). The caller supplies the Supabase client so the
 * query runs under the caller's own RLS context (an `aal2` session or the
 * service-role admin client), keeping this module side-effect free and testable.
 *
 * Throws on a query error so the caller can fail closed rather than silently
 * proceeding with a partial/empty tool surface.
 */
export async function loadActiveServers(
  supabase: SupabaseClient<Database>,
): Promise<McpServer[]> {
  const { data, error } = await supabase
    .from('tools')
    .select('id, name, description, endpoint_url, root_folder_path, corpus')
    .eq('is_active', true)

  if (error) {
    throw new Error(`Failed to load MCP registry: ${error.message}`)
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    endpointUrl: toReachableEndpoint(row.endpoint_url),
    rootFolderPath: row.root_folder_path,
    corpus: row.corpus,
  }))
}
