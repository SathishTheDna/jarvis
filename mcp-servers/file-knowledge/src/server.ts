import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

import { config, DEFAULT_SEARCH_TOP_K } from './config.js'
import { countDocuments } from './db.js'

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    isError,
  }
}

/**
 * Build the File-Knowledge MCP server. In this scaffold checkpoint (CP15) the
 * single `search` tool is registered but returns no matches — text ingestion
 * (CP16), media cataloguing (CP17) and real pgvector retrieval (CP18) are added
 * next. The tool shape and instructions are final so the Host contract — and
 * the row registered in `public.tools` — do not change later.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'file-knowledge', version: '1.0.0' },
    {
      instructions:
        'Semantic search over a private local knowledge corpus (files placed in ' +
        'the Root Folder). Call search with a natural-language query to retrieve ' +
        'the most relevant text chunks; media files (image/audio/video) are ' +
        'catalogued as metadata-only pointers you can surface to the user. Prefer ' +
        'this authorized local knowledge over external web search when it can ' +
        'answer the question.',
    },
  )

  server.registerTool(
    'search',
    {
      title: 'Search local knowledge',
      description:
        'Semantically search the private local knowledge corpus and return the ' +
        'top-k most relevant items as JSON ({ results: [{ content, metadata, ' +
        'score }] }). Text files return matching chunks; media files return a ' +
        'metadata-only pointer ({ filename, subfolder, mime, kind: "media" }). ' +
        'Use for any question that may be answered by internal documents.',
      inputSchema: {
        query: z.string().min(1).describe('The natural-language search query.'),
        top_k: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe(`Maximum items to return (1-20, default ${DEFAULT_SEARCH_TOP_K}).`),
      },
    },
    async () => {
      // CP15 scaffold: retrieval is wired in CP18 and the corpus is empty until
      // ingestion (CP16/CP17). Touch the DB so connectivity is exercised, then
      // return a well-formed empty result set matching the final contract.
      const total = await countDocuments()
      console.log(`[file-knowledge] search called; corpus size ${total} (retrieval pending CP18)`)
      return jsonResult({ results: [] })
    },
  )

  return server
}

export { config }
