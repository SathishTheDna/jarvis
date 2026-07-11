import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

import { config, DEFAULT_SEARCH_RESULTS } from './config.js'
import { searchWeb } from './searxng.js'
import { fetchPageContent } from './fetch.js'
import { auditSearch } from './db.js'
import { SsrfError } from './ssrf.js'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    isError,
  }
}

/**
 * Build the Web Search MCP server with two narrowly-scoped tools. The precise
 * descriptions tell the model exactly WHEN to search vs. read, preventing
 * context bloat: `search_web` returns compact snippets only; `fetch_page_content`
 * reads one chosen URL in full.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'web-search', version: '1.0.0' },
    {
      instructions:
        'Private web search over a self-hosted SearXNG instance. Call search_web ' +
        'first to discover relevant pages (compact snippets only), then ' +
        'fetch_page_content on the single most relevant URL to read it in full. ' +
        'Prefer authorized local knowledge tools when available; use web search ' +
        'for current or external information.',
    },
  )

  server.registerTool(
    'search_web',
    {
      title: 'Search the web',
      description:
        'Discover relevant web pages for a query via a private search engine. ' +
        'Returns a compact JSON array of { title, url, snippet } — snippets only, ' +
        'NOT full page bodies. Use this first, then call fetch_page_content on a ' +
        'chosen url to read that page.',
      inputSchema: {
        query: z.string().min(1).describe('The web search query.'),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe(`Maximum results to return (1-10, default ${DEFAULT_SEARCH_RESULTS}).`),
      },
    },
    async ({ query, max_results }) => {
      try {
        const results = await searchWeb(query, max_results)
        void auditSearch(query, results.length)
        return jsonResult(results)
      } catch (error) {
        // Graceful internal handling: SearXNG down ⇒ structured error, not a throw.
        return jsonResult(
          {
            status: 'unavailable',
            tool: 'search_web',
            reason: 'offline',
            message: `Web search is currently unavailable: ${errorMessage(error)}`,
          },
          true,
        )
      }
    },
  )

  server.registerTool(
    'fetch_page_content',
    {
      title: 'Read a web page',
      description:
        'Fetch ONE web page by URL and return its main content as clean Markdown ' +
        '({ url, markdown }). Use only after search_web, on a specific result url. ' +
        'http/https only; internal, private, and metadata addresses are refused.',
      inputSchema: {
        url: z.string().min(1).describe('The absolute http(s) URL of the page to read.'),
      },
    },
    async ({ url }) => {
      try {
        const page = await fetchPageContent(url)
        return jsonResult(page)
      } catch (error) {
        if (error instanceof SsrfError) {
          return jsonResult(
            { status: 'error', tool: 'fetch_page_content', reason: 'blocked', error: error.message },
            true,
          )
        }
        return jsonResult(
          {
            status: 'unavailable',
            tool: 'fetch_page_content',
            reason: 'offline',
            error: `Could not read the page: ${errorMessage(error)}`,
          },
          true,
        )
      }
    },
  )

  return server
}

export { config }
