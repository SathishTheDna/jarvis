import 'server-only'

import type { MCPClient } from '@ai-sdk/mcp'
import type { ToolSet } from 'ai'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

import { authorizeServers } from './authorize'
import { connectServer } from './client'
import { loadActiveServers } from './registry'
import type { McpServer } from './registry'
import { wrap } from './resilience'

/**
 * A request-scoped bundle of MCP tools gathered from every server the user is
 * authorized for, plus an idempotent `close()` that tears down all underlying
 * clients. The Host MUST call `close()` once the chat stream finishes (§5.2) so
 * no Streamable-HTTP transport is leaked.
 */
export type McpToolBundle = {
  tools: ToolSet
  close: () => Promise<void>
}

/** An MCP tool whose `execute` we can re-wrap for host-side resilience. */
type ExecutableTool = {
  execute?: (args: unknown, options: { abortSignal?: AbortSignal }) => Promise<unknown>
}

/**
 * Wrap every tool's `execute` with the resilience timeout/guard (§12.1) so a
 * slow or throwing MCP call degrades to a controlled `{ status: 'unavailable' }`
 * result the model can read — instead of throwing into the chat stream. The MCP
 * server may also return its own structured "unavailable" payload (e.g. SearXNG
 * down); either way the model is handed data, never a raw error.
 */
function wrapTools(serverTools: ToolSet): ToolSet {
  const wrapped: Record<string, unknown> = {}

  for (const [name, tool] of Object.entries(serverTools)) {
    const executable = tool as ExecutableTool
    if (typeof executable.execute !== 'function') {
      wrapped[name] = tool
      continue
    }

    const runTool = executable.execute.bind(executable)
    wrapped[name] = {
      ...tool,
      execute: (args: unknown, options: { abortSignal?: AbortSignal }) =>
        wrap(name, (signal) => runTool(args, { ...options, abortSignal: signal })),
    }
  }

  return wrapped as ToolSet
}

/**
 * Connect to one authorized endpoint and adapt its MCP tools. Optional
 * `headers` are sent on every request to that endpoint — used to bind the
 * caller's authorized corpora out-of-band (`x-jarvis-corpora`) so the LLM never
 * sees or controls which folders are searched. A server that is
 * offline/unreachable at connect time is skipped (logged) rather than failing
 * the whole chat — the model simply proceeds without that server's tools.
 */
async function connectServerTools(
  server: McpServer,
  headers?: Record<string, string>,
): Promise<{ client: MCPClient; tools: ToolSet } | null> {
  try {
    const client = await connectServer(server, { headers })
    try {
      const tools = await client.tools()
      return { client, tools: wrapTools(tools) }
    } catch (error) {
      // Handshake connected but tool discovery failed — release the client.
      await client.close()
      throw error
    }
  } catch (error) {
    console.error(`[api/chat] MCP server "${server.name}" unavailable at connect`, error)
    return null
  }
}

/**
 * Base64-encode the granted corpora as the `x-jarvis-corpora` header value the
 * file-knowledge server decodes (base64 → JSON array). Kept byte-for-byte
 * compatible with `decodeCorporaHeader` on the server.
 */
function encodeCorporaHeader(corpora: string[]): string {
  return Buffer.from(JSON.stringify(corpora)).toString('base64')
}

/**
 * Discover, RBAC-filter, and connect the MCP tools available to `userId`.
 * Returns the merged tool surface plus an idempotent `close()`. Fail-closed:
 * an unconfigured user — or any RBAC failure upstream — yields zero tools, so
 * the model is handed no tool surface at all (least privilege, §5.5).
 *
 * Granted servers are **grouped by endpoint** so a multi-corpus server (many
 * `public.tools` rows sharing one `endpointUrl`) is connected exactly once. For
 * such an endpoint the caller's granted corpora are bound out-of-band via the
 * `x-jarvis-corpora` header, so the LLM sees a single `search` tool and can
 * never widen the folder set. Zero granted corpora ⇒ that endpoint is not
 * connected at all (no `search` tool).
 */
export async function gatherAuthorizedTools(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<McpToolBundle> {
  const servers = await loadActiveServers(supabase)
  const granted = await authorizeServers(supabase, userId, servers)

  // Group granted servers by endpoint (connect-once per physical server).
  const groups = new Map<string, McpServer[]>()
  for (const server of granted) {
    const members = groups.get(server.endpointUrl)
    if (members) members.push(server)
    else groups.set(server.endpointUrl, [server])
  }

  const clients: MCPClient[] = []
  let tools: ToolSet = {}

  for (const members of groups.values()) {
    // Corpora granted on this endpoint (deduped). Non-corpus servers → none.
    const corpora = [
      ...new Set(
        members
          .map((server) => server.corpus)
          .filter((corpus): corpus is string => corpus !== null),
      ),
    ]
    const headers =
      corpora.length > 0
        ? { 'x-jarvis-corpora': encodeCorporaHeader(corpora) }
        : undefined

    const connected = await connectServerTools(members[0], headers)
    if (!connected) {
      continue
    }
    clients.push(connected.client)
    tools = { ...tools, ...connected.tools }
  }

  let closed = false
  const close = async () => {
    if (closed) {
      return
    }
    closed = true
    await Promise.allSettled(clients.map((client) => client.close()))
  }

  return { tools, close }
}
