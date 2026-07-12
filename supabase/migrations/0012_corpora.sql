-- 0012_corpora.sql — Phase 3: "Folder-as-a-Corpus" storage tier (master plan §1–§2).
-- Idempotent and safe to re-run.
--
-- Supersedes the Phase-2 dedicated pgvector container: all file-knowledge vectors now live in
-- jarvis-db under a dedicated `corpora` schema, in ONE hash-partitioned `documents` table keyed by
-- `corpus` (= the top-level folder name under the server's Root Folder). A least-privilege
-- `corpora_worker` login role is the ONLY credential the MCP server uses — it can read/write
-- `corpora.documents` and nothing else (assume-breach posture).
--
-- APPLY (the role password comes from a psql variable, NOT the environment, and must be supplied):
--   Get-Content supabase\migrations\0012_corpora.sql -Raw |
--     docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 -v corpora_pw="$env:CORPORA_WORKER_PASSWORD" `
--       -U postgres -d postgres
-- NOTE: this migration uses the `\gexec` meta-command + `:'corpora_pw'` interpolation, so it MUST be
-- fed to psql over stdin (as above) — a bulk apply that omits `-v corpora_pw` will fail fast.

-- 1. pgvector lives in the Supabase `extensions` schema; the type/operators are therefore
--    `extensions.vector` / `extensions.halfvec` (verified: pgvector 0.8.2 in this image).
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- 2. Dedicated schema (owned by the migration role `postgres`, NOT by the worker).
CREATE SCHEMA IF NOT EXISTS corpora;

-- 3. Single shared, HASH-partitioned corpus table. HASH on `corpus` caps the number of HNSW indexes
--    (one per partition) and needs ZERO runtime DDL as corpora come and go — new folders simply hash
--    into an existing partition, so the CREATE-less worker role never has to build a partition.
--    The partition key MUST be part of the primary key, hence PK (corpus, id).
--    `embedding` stays vector(3072) (the Host embedding contract); the HNSW index uses the
--    halfvec cast because pgvector caps `vector` indexes at 2000 dims (see index below).
CREATE TABLE IF NOT EXISTS corpora.documents (
  id        bigint GENERATED ALWAYS AS IDENTITY,
  corpus    text  NOT NULL,
  content   text,
  metadata  jsonb,
  embedding extensions.vector(3072),
  PRIMARY KEY (corpus, id)
) PARTITION BY HASH (corpus);

-- 4. Sixteen hash partitions (fixed). A loop keeps it terse and idempotent.
DO $$
BEGIN
  FOR i IN 0..15 LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS corpora.documents_p%s '
      || 'PARTITION OF corpora.documents FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
      lpad(i::text, 2, '0'), i
    );
  END LOOP;
END $$;

-- 5. Indexes on the PARENT propagate to every partition (incl. any future ATTACH). The HNSW index is
--    built on the halfvec cast so it is usable for 3072-dim vectors; retrieval MUST cast the query to
--    halfvec(3072) too (CP21) for the planner to choose it. A btree on `corpus` speeds partition-local
--    filtering for the `corpus = ANY($1)` search.
CREATE INDEX IF NOT EXISTS documents_embedding_hnsw
  ON corpora.documents
  USING hnsw ((embedding::extensions.halfvec(3072)) extensions.halfvec_cosine_ops);
CREATE INDEX IF NOT EXISTS documents_corpus_idx
  ON corpora.documents (corpus);

-- 6. Least-privilege worker role (assume-breach). Created once (attributes are the safe defaults:
--    NOSUPERUSER is implicit — the non-superuser `postgres` migration role may not set the SUPERUSER
--    attribute — while NOCREATEDB/NOCREATEROLE/NOBYPASSRLS are stated explicitly). The password is then
--    (re)applied from the psql variable on every run so rotating it is just a re-apply.
SELECT 'CREATE ROLE corpora_worker LOGIN NOCREATEDB NOCREATEROLE NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'corpora_worker')
\gexec

ALTER ROLE corpora_worker WITH PASSWORD :'corpora_pw';
-- Resolve unqualified `documents`/`halfvec` for the worker's own sessions.
ALTER ROLE corpora_worker SET search_path = corpora, extensions;

-- 7. Grants: the worker may USE the corpora schema (+ extensions, for the halfvec operator — a fresh
--    role does NOT inherit USAGE on `extensions`) and run DML on `corpora.documents` ONLY. Privileges
--    on the partitioned parent are what get checked for access through the parent, so no per-partition
--    grants are needed.
GRANT USAGE ON SCHEMA corpora     TO corpora_worker;
GRANT USAGE ON SCHEMA extensions  TO corpora_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON corpora.documents TO corpora_worker;

-- 8. Explicit deny on `public` and `auth` (assume-breach intent). NOTE: `public` USAGE is granted to
--    PUBLIC by Supabase and PUBLIC grants cannot be revoked from a single role — so the REAL isolation
--    from `public.tools` / `auth.users` is the ABSENCE of any table privileges (Supabase grants tables
--    to anon/authenticated/service_role, never to this worker or to PUBLIC). These REVOKEs cut any
--    direct schema grant and document the boundary; the `auth` revoke is a harmless no-op (the worker
--    was never granted anything there).
REVOKE ALL ON SCHEMA public FROM corpora_worker;
REVOKE ALL ON SCHEMA auth   FROM corpora_worker;
