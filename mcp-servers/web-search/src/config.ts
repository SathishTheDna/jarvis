/**
 * Environment-driven configuration for the Web Search MCP server. All values
 * have safe defaults so the server boots in the Jarvis compose stack without a
 * `.env`, while remaining overridable for standalone/local runs.
 */

function str(name: string, fallback: string): string {
  const value = process.env[name]
  return value && value.trim() !== '' ? value : fallback
}

function int(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export const config = {
  /** Streamable-HTTP listen port. */
  port: int('PORT', 3010),
  /** Private SearXNG JSON endpoint (no trailing slash). */
  searxngUrl: str('SEARXNG_URL', 'http://searxng:8080').replace(/\/+$/, ''),
  /** Central Jarvis Postgres (operational state in the `websearch` schema); empty ⇒ DB disabled. */
  databaseUrl: process.env.DATABASE_URL ?? '',
  /** Hard cap on results returned by `search_web`. */
  searchMaxResults: int('SEARCH_MAX_RESULTS', 10),
  /** Hard cap on markdown characters returned by `fetch_page_content`. */
  fetchMaxChars: int('FETCH_MAX_CHARS', 20_000),
  /** Playwright navigation timeout for `fetch_page_content`. */
  fetchTimeoutMs: int('FETCH_TIMEOUT_MS', 20_000),
} as const

/** Default `search_web` result count when the caller does not specify one. */
export const DEFAULT_SEARCH_RESULTS = 5
