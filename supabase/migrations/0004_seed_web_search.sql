-- 0004_seed_web_search.sql — Register the web-search MCP server + default admin grant (§7).
-- Idempotent and safe to re-run. First it auto-registers the containerized web-search
-- server in the registry (public.tools); then it grants that tool to every admin that
-- already exists. Admins promoted AFTER this migration are granted automatically by the
-- on_user_role_admin trigger (0003_triggers.sql). Non-admins get zero tools (least privilege).

-- 1. Auto-register the web-search MCP server in the registry. `description` doubles as the
--    LLM-facing data manifest: it tells the model when to reach for this server.
INSERT INTO public.tools (name, endpoint_url, root_folder_path, is_active, description)
SELECT
  'Web Search',
  'http://mcp-websearch:3010/mcp',
  'web://searxng',
  true,
  'Live internet access via a private SearXNG metasearch engine. Exposes two tools: '
    || 'search_web(query, max_results) returns ranked results as [{title, url, snippet}]; '
    || 'fetch_page_content(url) returns the readable content of a page as markdown. '
    || 'Use as a FALLBACK when the answer needs current, real-time, or niche information '
    || 'not reliably in local knowledge, or when the user explicitly asks to search the web.'
WHERE NOT EXISTS (
  SELECT 1 FROM public.tools WHERE name = 'Web Search'
);

-- 2. Grant the (now-active) default tools to any admins already promoted before this ran.
--    Idempotent via ON CONFLICT DO NOTHING inside the function (0003_triggers.sql).
SELECT public.grant_default_tools_to_admins();
