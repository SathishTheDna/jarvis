import 'server-only'

import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'

import type { McpServer } from './registry'

/**
 * The embedded MCP Client (§5.2). One `createMCPClient` per authorized server
 * per request-scope, speaking **Streamable HTTP** (`transport.type: 'http'`).
 * The Client performs the initialize handshake and adapts the server's MCP
 * tools into AI SDK tools; it MUST be `close()`d when the stream finishes to
 * avoid leaking transports.
 */

/** Default retry budget; overridable via `MCP_MAX_RETRIES`. */
const DEFAULT_MAX_RETRIES = 0

function maxRetries(): number {
  const parsed = Number.parseInt(process.env.MCP_MAX_RETRIES ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MAX_RETRIES
}

/**
 * Open a Streamable-HTTP MCP client to a single registered server. Retries are
 * off by default (`0`) and should only be raised for safe/idempotent read tools
 * (§12.1). The caller owns the returned client and MUST `close()` it.
 */
export async function connectServer(
  server: McpServer,
  options: { headers?: Record<string, string> } = {},
): Promise<MCPClient> {
  return createMCPClient({
    transport: {
      type: 'http',
      url: server.endpointUrl,
      headers: options.headers,
    },
    clientName: 'jarvis-host',
    version: '1.0.0',
    maxRetries: maxRetries(),
  })
}

/**
 * Connect to a server, run `fn` with the client, and **always** close the
 * client in `finally` (§5.2) — even if `fn` throws — so no transport is leaked.
 * Combine with `wrap()` from `resilience.ts` to convert connect/call failures
 * into a controlled "unavailable" status instead of throwing into the chat.
 */
export async function withServerClient<T>(
  server: McpServer,
  fn: (client: MCPClient) => Promise<T>,
  options: { headers?: Record<string, string> } = {},
): Promise<T> {
  const client = await connectServer(server, options)
  try {
    return await fn(client)
  } finally {
    await client.close()
  }
}
