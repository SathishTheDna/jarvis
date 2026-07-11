import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

import type { McpServer } from './registry'

/**
 * Binary RBAC gate for MCP tools (§5.5). Resolves the set of `tool_id`s a user
 * is authorized to call from `public.user_tool_access`.
 *
 * **Fail-closed / least privilege:** on a missing user id, a query error, or no
 * rows, this returns an EMPTY set. Authorization is never *widened* on failure —
 * an unverifiable or unconfigured user is granted zero tools, so the model is
 * handed no tool surface at all.
 */
export async function authorizedToolIds(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<Set<string>> {
  if (!userId) {
    return new Set()
  }

  const { data, error } = await supabase
    .from('user_tool_access')
    .select('tool_id')
    .eq('user_id', userId)

  if (error || !data) {
    // Fail closed: an authorization error must never grant access.
    return new Set()
  }

  return new Set(data.map((row) => row.tool_id))
}

/**
 * Filter a set of active MCP servers down to only those the user is authorized
 * for. Default access is zero (least privilege), so an unconfigured user — or
 * any failure resolving grants — yields `[]` and therefore no connected servers.
 */
export async function authorizeServers(
  supabase: SupabaseClient<Database>,
  userId: string,
  servers: McpServer[],
): Promise<McpServer[]> {
  const allowed = await authorizedToolIds(supabase, userId)
  if (allowed.size === 0) {
    return []
  }

  return servers.filter((server) => allowed.has(server.id))
}
