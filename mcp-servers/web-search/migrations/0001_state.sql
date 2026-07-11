-- =============================================================================
-- Jarvis Web Search MCP server — operational state (NOT a vector corpus).
-- Lives in this server's OWN Postgres container, never the central Jarvis DB.
-- Auto-applied on first boot via /docker-entrypoint-initdb.d (see compose).
-- The server is fully functional with these tables empty (cache is best-effort).
-- =============================================================================

-- Short-lived cache of cleaned page markdown to avoid re-scraping (24h TTL).
CREATE TABLE IF NOT EXISTS fetch_cache (
  url         text PRIMARY KEY,
  markdown    text NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);

CREATE INDEX IF NOT EXISTS fetch_cache_expires_at_idx ON fetch_cache (expires_at);

-- Audit trail of searches (no PII beyond the query itself).
CREATE TABLE IF NOT EXISTS search_audit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query         text NOT NULL,
  result_count  int,
  created_at    timestamptz NOT NULL DEFAULT now()
);
