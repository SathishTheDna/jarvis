-- =============================================================================
-- Jarvis File-Knowledge MCP server — the `documents` corpus (pgvector).
-- Lives in this server's OWN Postgres + pgvector container, never the central
-- Jarvis DB. Auto-applied on first boot via /docker-entrypoint-initdb.d.
-- Text files contribute one row per chunk; media files contribute a single
-- metadata-only descriptor row (see docs/jarvis-description.md §5.3).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content   text NOT NULL,          -- chunk text, or a descriptor for a media file
  metadata  jsonb,                  -- { filename, subfolder, mime, kind: 'text' | 'media' }
  embedding vector(3072)            -- text-embedding-3-large (media rows embed the descriptor)
);

-- Approximate nearest-neighbour index for cosine-similarity retrieval.
-- NOTE: pgvector's hnsw/ivfflat index a maximum of 2000 dimensions for the
-- `vector` type but up to 4000 for `halfvec`. text-embedding-3-large is 3072-dim,
-- so the column stays `vector(3072)` (the Host contract / spec §6.2) while the
-- index — and CP18's retrieval `ORDER BY` — operate on the `halfvec(3072)` cast.
CREATE INDEX IF NOT EXISTS documents_embedding_hnsw_idx
  ON documents USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);
