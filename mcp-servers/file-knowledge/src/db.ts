import pg from 'pg'

import { config } from './config.js'

/**
 * Access to the central Jarvis Postgres (`jarvis-db`) as the least-privilege
 * `corpora_worker` role, which holds `corpora.documents` (chunk embeddings +
 * media metadata for every corpus). Calls are wrapped so the server still boots
 * and answers /healthz if the DB is briefly unreachable.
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

/** One `documents` row to write: chunk text + its metadata + embedding. */
export interface DocumentChunkRow {
  content: string
  metadata: Record<string, unknown>
  embedding: number[]
}

/** pgvector text literal for a `vector`/`halfvec` column, e.g. `[0.1,0.2,…]`. */
function vectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`
}

/** One retrieval hit: the stored chunk/pointer text, its metadata and a score. */
export interface SearchResult {
  content: string
  metadata: Record<string, unknown>
  /** Cosine similarity in [0,1] (1 = identical direction); higher is closer. */
  score: number
}

/**
 * Semantic nearest-neighbour retrieval over the caller's authorized corpora.
 * Both the stored column and the query are cast to `halfvec(3072)` because the
 * HNSW index is built on `((embedding)::halfvec(3072)) halfvec_cosine_ops`
 * (pgvector caps `vector` indexes at 2000 dims) — casting the query too is what
 * lets the planner use the index instead of a full scan. Distance `<=>` is
 * cosine distance, so the returned score is `1 - distance`. Results are confined
 * to `corpus = ANY(corpora)`; an empty corpora list short-circuits to no results
 * (fail-closed). Throws on error so the caller can surface a failed search
 * rather than an empty one.
 */
export async function searchDocuments(
  corpora: string[],
  embedding: number[],
  topK: number,
): Promise<SearchResult[]> {
  if (!pool || corpora.length === 0) return []
  const query = vectorLiteral(embedding)
  const { rows } = await pool.query<{
    content: string
    metadata: Record<string, unknown>
    score: number | string
  }>(
    `SELECT content,
            metadata,
            1 - ((embedding)::halfvec(3072) <=> ($1)::halfvec(3072)) AS score
       FROM documents
      WHERE corpus = ANY($2)
      ORDER BY (embedding)::halfvec(3072) <=> ($1)::halfvec(3072)
      LIMIT $3`,
    [query, corpora, topK],
  )
  return rows.map((row) => ({
    content: row.content,
    metadata: row.metadata,
    score: typeof row.score === 'number' ? row.score : Number(row.score),
  }))
}

/**
 * The `sha` recorded for a file's chunks (the hash of the source bytes at last
 * ingest), or null if the file is not yet in the corpus. Used to skip
 * re-embedding unchanged files. Keyed by `(corpus, subPath, filename)`.
 */
export async function getDocumentSha(
  corpus: string,
  subPath: string,
  filename: string,
): Promise<string | null> {
  if (!pool) return null
  try {
    const { rows } = await pool.query<{ sha: string | null }>(
      `SELECT metadata->>'sha' AS sha FROM documents
        WHERE corpus = $1 AND metadata->>'subPath' = $2 AND metadata->>'filename' = $3
        LIMIT 1`,
      [corpus, subPath, filename],
    )
    return rows[0]?.sha ?? null
  } catch (err) {
    console.error('[db] getDocumentSha failed:', (err as Error).message)
    return null
  }
}

/**
 * Atomically replace all rows for one file: delete the file's existing chunks
 * and insert the new ones in a single transaction, so a search never sees a
 * partially-updated document. Passing an empty array simply clears the file.
 */
export async function replaceDocumentChunks(
  corpus: string,
  subPath: string,
  filename: string,
  chunks: DocumentChunkRow[],
): Promise<void> {
  if (!pool) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `DELETE FROM documents
        WHERE corpus = $1 AND metadata->>'subPath' = $2 AND metadata->>'filename' = $3`,
      [corpus, subPath, filename],
    )
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO documents (corpus, content, metadata, embedding)
         VALUES ($1, $2, $3::jsonb, $4::vector)`,
        [corpus, chunk.content, JSON.stringify(chunk.metadata), vectorLiteral(chunk.embedding)],
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Delete all chunks for a file that was removed from the Root Folder. */
export async function deleteDocument(
  corpus: string,
  subPath: string,
  filename: string,
): Promise<void> {
  if (!pool) return
  try {
    await pool.query(
      `DELETE FROM documents
        WHERE corpus = $1 AND metadata->>'subPath' = $2 AND metadata->>'filename' = $3`,
      [corpus, subPath, filename],
    )
  } catch (err) {
    console.error('[db] deleteDocument failed:', (err as Error).message)
  }
}

/** Close the pool on shutdown. */
export async function closeDb(): Promise<void> {
  if (pool) await pool.end().catch(() => {})
}

export { pool }
