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

function bool(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase()
  if (value === undefined || value === '') return fallback
  return value === '1' || value === 'true' || value === 'yes' || value === 'on'
}

export const config = {
  /** Streamable-HTTP listen port. */
  port: int('PORT', 3020),
  /**
   * Central Jarvis Postgres (`jarvis-db`) reached as the least-privilege
   * `corpora_worker` role, e.g. `postgres://corpora_worker:…@db:5432/postgres`.
   * The role's search_path resolves `documents` → `corpora.documents` and the
   * `vector`/`halfvec` types + operators from the `extensions` schema. Empty ⇒
   * DB disabled (server still serves /healthz).
   */
  databaseUrl: process.env.DATABASE_URL ?? '',
  /** Root Folder watched for ingestion (container path of the host bind-mount). */
  filesRoot: str('FILES_ROOT', '/data/files'),
  /** Embedding model + dimensions (retrieval wired in CP16/CP18). */
  embeddingModelId: str('EMBEDDING_MODEL_ID', 'openai/text-embedding-3-large'),
  embeddingDimensions: int('EMBEDDING_DIMENSIONS', 3072),
  /** OpenRouter key for embeddings; empty ⇒ ingestion disabled (server still serves). */
  openrouterApiKey: process.env.OPENROUTER_API_KEY ?? '',
  /** OpenRouter API base (OpenAI-compatible `/embeddings` endpoint). */
  openrouterBaseUrl: str('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
  /** Chunks embedded per OpenRouter request (batched to limit round-trips). */
  embeddingBatchSize: int('EMBEDDING_BATCH_SIZE', 64),
  /** Text chunking parameters (CP16). */
  chunkSize: int('CHUNK_SIZE', 512),
  chunkOverlap: int('CHUNK_OVERLAP', 50),
  /**
   * Poll the Root Folder instead of relying on inotify. Required on Docker
   * Desktop (Windows/macOS) bind-mounts, where host-side file changes do NOT
   * propagate inotify events into the Linux container — so the default is on.
   */
  watchUsePolling: bool('WATCH_USE_POLLING', true),
  /** Polling interval in ms when WATCH_USE_POLLING is on. */
  watchPollInterval: int('WATCH_POLL_INTERVAL', 1000),
  /**
   * Shared secret gating the internal, Host-only endpoints (`GET
   * /internal/corpora`). The Host sends it as `x-internal-token`; empty ⇒ the
   * endpoint is disabled (401). Never exposed to the LLM or the browser.
   */
  internalApiToken: process.env.INTERNAL_API_TOKEN ?? '',
} as const

/** Default number of items returned by `search` when the caller omits top_k. */
export const DEFAULT_SEARCH_TOP_K = 5
