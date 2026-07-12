-- 0013_tools_corpus.sql — Folder-as-a-Corpus registry support (Phase 3).
-- Idempotent and safe to re-run.
--
-- Phase 3 replaces the single "File Knowledge" server (one row, whole watched root)
-- with ONE registry row per top-level corpus folder. Each row carries a `corpus`
-- tag = the folder name; the Host reconciles these rows from the server's read-only
-- `GET /internal/corpora` endpoint (see jarvis-app/lib/mcp/reconcile.ts). Non-corpus
-- tools (e.g. Web Search) keep `corpus = NULL` and are unaffected.

-- 1. Per-tool corpus tag. NULL for ordinary (non-file-knowledge) tools.
ALTER TABLE public.tools
  ADD COLUMN IF NOT EXISTS corpus text;

-- 2. A folder maps to at most one registry row. Partial unique index so the many
--    corpus=NULL rows (web search, future servers) are never constrained.
CREATE UNIQUE INDEX IF NOT EXISTS tools_corpus_key
  ON public.tools (corpus)
  WHERE corpus IS NOT NULL;

-- 3. Retire the CP18/0009 singleton "File Knowledge" row — the per-corpus rows
--    replace it. Its `user_tool_access` grants cascade away (FK ON DELETE CASCADE
--    from 0001). Guarded to only touch the legacy non-corpus row.
DELETE FROM public.tools
WHERE name = 'File Knowledge'
  AND corpus IS NULL;
