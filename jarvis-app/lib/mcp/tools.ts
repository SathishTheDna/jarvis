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
 * Connect to one authorized server and adapt its MCP tools. A server that is
 * offline/unreachable at connect time is skipped (logged) rather than failing
 * the whole chat — the model simply proceeds without that server's tools.
 */
async function connectServerTools(
  server: McpServer,
): Promise<{ client: MCPClient; tools: ToolSet } | null> {
  try {
    const client = await connectServer(server)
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
 * Discover, RBAC-filter, and connect the MCP tools available to `userId`.
 * Returns the merged tool surface plus an idempotent `close()`. Fail-closed:
 * an unconfigured user — or any RBAC failure upstream — yields zero tools, so
 * the model is handed no tool surface at all (least privilege, §5.5).
 */
export async function gatherAuthorizedTools(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<McpToolBundle> {
  const servers = await loadActiveServers(supabase)
  const granted = await authorizeServers(supabase, userId, servers)

  const clients: MCPClient[] = []
  let tools: ToolSet = {}

  for (const server of granted) {
    const connected = await connectServerTools(server)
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
