-- 0010_web_search_state.sql — Web Search MCP server operational state (§9), consolidated
-- into the CENTRAL Jarvis DB under a dedicated `websearch` schema (no separate Postgres
-- container). Holds only lightweight operational state — a best-effort page cache and a
-- search audit log — never a searchable vector corpus. Idempotent and safe to re-run.
-- The server remains fully functional with these tables empty (cache is best-effort).

-- Dedicated schema so web-search state is namespaced away from public.* (identity/RBAC).
CREATE SCHEMA IF NOT EXISTS websearch;

-- Short-lived cache of cleaned page markdown to avoid re-scraping (24h TTL).
CREATE TABLE IF NOT EXISTS websearch.fetch_cache (
  url         text PRIMARY KEY,
  markdown    text NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);

CREATE INDEX IF NOT EXISTS fetch_cache_expires_at_idx
  ON websearch.fetch_cache (expires_at);

-- Audit trail of searches (no PII beyond the query itself).
CREATE TABLE IF NOT EXISTS websearch.search_audit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query         text NOT NULL,
  result_count  int,
  created_at    timestamptz NOT NULL DEFAULT now()
);
