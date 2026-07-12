-- 0009_seed_file_knowledge.sql — Register the file-knowledge MCP server + default admin grant (§7).
-- Idempotent and safe to re-run. First it auto-registers the containerized file-knowledge
-- server in the registry (public.tools); then it grants that tool to every admin that already
-- exists. Admins promoted AFTER this migration are granted automatically by the
-- on_user_role_admin trigger (0003_triggers.sql). Non-admins get zero tools (least privilege) —
-- this server is admin-only by default (no default_access flag, unlike Web Search in 0007).

-- 1. Auto-register the file-knowledge MCP server in the registry. `description` doubles as the
--    LLM-facing data manifest: it tells the model when to reach for this server.
INSERT INTO public.tools (name, endpoint_url, root_folder_path, is_active, description)
SELECT
  'File Knowledge',
  'http://mcp-file-knowledge:3020/mcp',
  'file:///data/files',
  true,
  'Semantic search over a private local knowledge corpus (files dropped into the '
    || 'watched Root Folder, ingested to pgvector). Exposes one tool: '
    || 'search(query, top_k) returns the top-k most relevant items as '
    || '[{content, metadata, score}]. Text/document files return matching chunks; '
    || 'image/audio/video files return a metadata-only pointer ({filename, subfolder, '
    || 'mime, kind: "media"}). PREFER this authorized local knowledge over external web '
    || 'search when it can answer the question.'
WHERE NOT EXISTS (
  SELECT 1 FROM public.tools WHERE name = 'File Knowledge'
);

-- 2. Grant the (now-active) tool to any admins already promoted before this ran.
--    Idempotent via ON CONFLICT DO NOTHING inside the function (0003_triggers.sql).
SELECT public.grant_default_tools_to_admins();
