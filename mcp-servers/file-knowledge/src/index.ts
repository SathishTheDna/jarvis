import { randomUUID } from 'node:crypto'

import express, { type Request, type Response } from 'express'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'

import { config } from './config.js'
import { createMcpServer } from './server.js'
import { closeDb } from './db.js'
import { startWatcher } from './watcher.js'

/**
 * Streamable-HTTP entrypoint for the File-Knowledge MCP server. Each client
 * session gets its own transport (keyed by the `mcp-session-id` header); a fresh
 * initialize request mints a new session/transport, and GET/DELETE reuse it.
 */
const app = express()
app.use(express.json({ limit: '4mb' }))

const transports = new Map<string, StreamableHTTPServerTransport>()

app.post('/mcp', async (req: Request, res: Response) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined
  let transport = sessionId ? transports.get(sessionId) : undefined

  if (!transport && isInitializeRequest(req.body)) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        transports.set(id, transport as StreamableHTTPServerTransport)
      },
    })
    transport.onclose = () => {
      if (transport?.sessionId) transports.delete(transport.sessionId)
    }
    await createMcpServer().connect(transport)
  }

  if (!transport) {
    res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: no valid session' },
      id: null,
    })
    return
  }

  try {
    await transport.handleRequest(req, res, req.body)
  } catch (error) {
    // Never leak a raw stack trace to the caller; log server-side only (§12).
    console.error('[file-knowledge] transport error on POST /mcp:', error)
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      })
    }
  }
})

async function handleSessionRequest(req: Request, res: Response): Promise<void> {
  const sessionId = req.headers['mcp-session-id'] as string | undefined
  const transport = sessionId ? transports.get(sessionId) : undefined
  if (!transport) {
    res.status(400).send('Invalid or missing session ID')
    return
  }
  try {
    await transport.handleRequest(req, res)
  } catch (error) {
    console.error('[file-knowledge] transport error on session request:', error)
    if (!res.headersSent) res.status(500).send('Internal server error')
  }
}

app.get('/mcp', handleSessionRequest)
app.delete('/mcp', handleSessionRequest)

app.get('/healthz', (_req, res) => {
  res.json({ status: 'ok' })
})

const server = app.listen(config.port, () => {
  console.log(`[file-knowledge] MCP server listening on :${config.port}/mcp`)
  console.log(`[file-knowledge] watching Root Folder: ${config.filesRoot}`)
})

// Start ingesting the Root Folder (chokidar → extract → chunk → embed → upsert).
const watcher = startWatcher()

async function shutdown(signal: string): Promise<void> {
  console.log(`[file-knowledge] received ${signal}, shutting down…`)
  server.close()
  await watcher.close().catch(() => {})
  for (const transport of transports.values()) {
    await transport.close().catch(() => {})
  }
  await closeDb()
  process.exit(0)
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
