import pg from 'pg'

import { config } from './config.js'

/**
 * Access to this server's OWN Postgres + pgvector container, which holds the
 * `documents` corpus (chunk embeddings + media metadata). Calls are wrapped so
 * the server still boots and answers /healthz if the DB is briefly unreachable.
 */

const pool: pg.Pool | null = config.databaseUrl
  ? new pg.Pool({ connectionString: config.databaseUrl, max: 4 })
  : null

if (pool) {
  // Never let a background pool error crash the process.
  pool.on('error', (err) => console.error('[db] pool error:', err.message))
}

/** Number of rows currently in the `documents` corpus (0 until ingestion). */
export async function countDocuments(): Promise<number> {
  if (!pool) return 0
  try {
    const { rows } = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM documents',
    )
    return rows[0]?.count ?? 0
  } catch (err) {
    console.error('[db] countDocuments failed:', (err as Error).message)
    return 0
  }
}

/** Close the pool on shutdown. */
export async function closeDb(): Promise<void> {
  if (pool) await pool.end().catch(() => {})
}

export { pool }
