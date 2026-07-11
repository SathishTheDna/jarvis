import pg from 'pg'

import { config } from './config.js'

/**
 * Best-effort access to this server's own Postgres (operational state only:
 * `fetch_cache` + `search_audit`). Every call is wrapped so the server stays
 * fully functional if the DB is unset or unreachable — a cache miss simply
 * triggers a live scrape, and audit failures are swallowed.
 */

const pool: pg.Pool | null = config.databaseUrl
  ? new pg.Pool({ connectionString: config.databaseUrl, max: 4 })
  : null

if (pool) {
  // Never let a background pool error crash the process.
  pool.on('error', (err) => console.error('[db] pool error:', err.message))
}

/** Return cached, non-expired markdown for a URL, or null on miss/error. */
export async function getCachedPage(url: string): Promise<string | null> {
  if (!pool) return null
  try {
    const { rows } = await pool.query<{ markdown: string }>(
      'SELECT markdown FROM fetch_cache WHERE url = $1 AND expires_at > now()',
      [url],
    )
    return rows[0]?.markdown ?? null
  } catch (err) {
    console.error('[db] getCachedPage failed:', (err as Error).message)
    return null
  }
}

/** Upsert cleaned page markdown into the cache (best-effort). */
export async function putCachedPage(url: string, markdown: string): Promise<void> {
  if (!pool) return
  try {
    await pool.query(
      `INSERT INTO fetch_cache (url, markdown, fetched_at, expires_at)
       VALUES ($1, $2, now(), now() + interval '24 hours')
       ON CONFLICT (url) DO UPDATE
         SET markdown = EXCLUDED.markdown,
             fetched_at = EXCLUDED.fetched_at,
             expires_at = EXCLUDED.expires_at`,
      [url, markdown],
    )
  } catch (err) {
    console.error('[db] putCachedPage failed:', (err as Error).message)
  }
}

/** Record a search in the audit log (best-effort). */
export async function auditSearch(query: string, resultCount: number): Promise<void> {
  if (!pool) return
  try {
    await pool.query('INSERT INTO search_audit (query, result_count) VALUES ($1, $2)', [
      query,
      resultCount,
    ])
  } catch (err) {
    console.error('[db] auditSearch failed:', (err as Error).message)
  }
}

/** Close the pool on shutdown. */
export async function closeDb(): Promise<void> {
  if (pool) await pool.end().catch(() => {})
}
