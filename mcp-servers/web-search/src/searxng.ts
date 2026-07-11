import { config, DEFAULT_SEARCH_RESULTS } from './config.js'

/** A single compact search result — snippets only, never page bodies. */
export type SearchResult = {
  title: string
  url: string
  snippet: string
}

type SearxngJson = {
  results?: Array<{
    title?: string
    url?: string
    content?: string
  }>
}

/**
 * Query the private SearXNG instance (`format=json`) and return compact
 * `{ title, url, snippet }` results, capped by both the caller's `maxResults`
 * and the server-wide `SEARCH_MAX_RESULTS`. Throws on a network/HTTP failure so
 * the tool handler can convert it into a controlled "offline" status.
 */
export async function searchWeb(query: string, maxResults?: number): Promise<SearchResult[]> {
  const cap = Math.max(
    1,
    Math.min(config.searchMaxResults, maxResults ?? DEFAULT_SEARCH_RESULTS),
  )

  const endpoint = new URL(`${config.searxngUrl}/search`)
  endpoint.searchParams.set('q', query)
  endpoint.searchParams.set('format', 'json')
  endpoint.searchParams.set('safesearch', '1')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.fetchTimeoutMs)
  let response: Response
  try {
    response = await fetch(endpoint, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    throw new Error(`SearXNG returned HTTP ${response.status}`)
  }

  const body = (await response.json()) as SearxngJson
  const results = body.results ?? []

  return results
    .filter((r): r is Required<Pick<typeof r, 'url'>> & typeof r => typeof r.url === 'string')
    .slice(0, cap)
    .map((r) => ({
      title: (r.title ?? '').trim(),
      url: r.url as string,
      snippet: (r.content ?? '').trim(),
    }))
}
