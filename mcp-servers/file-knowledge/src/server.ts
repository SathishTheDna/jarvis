import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

import { config, DEFAULT_SEARCH_TOP_K } from './config.js'
import { currentCorpora } from './context.js'
import { searchDocuments } from './db.js'
import { embedTexts } from './embeddings.js'

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    isError,
  }
}

/**
 * Build the File-Knowledge MCP server. The single `search` tool embeds the
 * caller's query and runs pgvector nearest-neighbour retrieval over the ingested
 * corpus (text chunks from CP16 + media pointers from CP17), returning the
 * top-k matches. The tool shape and instructions match the row registered in
 * `public.tools`, so the Host contract does not change later.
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
        'metadata-only pointer ({ corpus, subPath, filename, mime, kind: "media" }). ' +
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
    async ({ query, top_k }) => {
      const topK = top_k ?? DEFAULT_SEARCH_TOP_K
      // The Host injects the caller's authorized corpora out-of-band (never via
      // the LLM). No corpora ⇒ the user may search nothing here, so the honest,
      // fail-closed answer is an empty result set.
      const corpora = currentCorpora()
      if (corpora.length === 0) {
        return jsonResult({ results: [] })
      }
      // Retrieval needs the Host embed proxy (same model used at ingest) to
      // vectorise the query. Without it the corpus was never populated, so a
      // well-formed empty result set is the honest answer.
      if (!config.hostEmbedUrl || !config.internalApiToken) {
        console.warn('[file-knowledge] search unavailable — HOST_EMBED_URL / INTERNAL_API_TOKEN not set')
        return jsonResult({ results: [] })
      }
      try {
        const [embedding] = await embedTexts([query])
        if (!embedding) return jsonResult({ results: [] })
        const results = await searchDocuments(corpora, embedding, topK)
        console.log(
          `[file-knowledge] search ${JSON.stringify(query.slice(0, 60))} in [${corpora.join(', ')}] -> ${results.length} result(s)`,
        )
        return jsonResult({ results })
      } catch (err) {
        console.error('[file-knowledge] search failed:', (err as Error).message)
        return jsonResult({ error: 'Search failed. Please try again.' }, true)
      }
    },
  )

  return server
}

export { config }
