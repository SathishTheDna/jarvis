/**
 * Environment-driven configuration for the File-Knowledge MCP server. All values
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
  port: int('PORT', 3020),
  /** This server's own Postgres + pgvector (the `documents` corpus); empty ⇒ disabled. */
  databaseUrl: process.env.DATABASE_URL ?? '',
  /** Root Folder watched for ingestion (container path of the host bind-mount). */
  filesRoot: str('FILES_ROOT', '/data/files'),
  /** Embedding model + dimensions (retrieval wired in CP16/CP18). */
  embeddingModelId: str('EMBEDDING_MODEL_ID', 'openai/text-embedding-3-large'),
  embeddingDimensions: int('EMBEDDING_DIMENSIONS', 3072),
  /** OpenRouter key for embeddings; empty until CP16 wires ingestion. */
  openrouterApiKey: process.env.OPENROUTER_API_KEY ?? '',
  /** Text chunking parameters (CP16). */
  chunkSize: int('CHUNK_SIZE', 512),
  chunkOverlap: int('CHUNK_OVERLAP', 50),
} as const

/** Default number of items returned by `search` when the caller omits top_k. */
export const DEFAULT_SEARCH_TOP_K = 5
