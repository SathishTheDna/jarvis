-- 0001_schema.sql — Central Jarvis schema (master spec §4.1–4.3).
-- NOTE: there is intentionally NO central `documents` table; each MCP server owns
-- its own pgvector database (Q4 = A). Only identity + registry + RBAC live here.

-- 4.1 — Jarvis-specific identity records (1:1 with auth.users).
CREATE TABLE IF NOT EXISTS public.users (
  id         uuid REFERENCES auth.users NOT NULL PRIMARY KEY,
  email      text UNIQUE NOT NULL,
  role       text DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  mfa_enabled boolean DEFAULT true,          -- enforced at the app layer
  created_at timestamptz DEFAULT now()
);

-- 4.2 — The MCP registry: active MCP servers and their physical root folders.
CREATE TABLE IF NOT EXISTS public.tools (
  id               uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name             text NOT NULL,            -- e.g. "Engineering Docs"
  endpoint_url     text NOT NULL,            -- internal Docker URL (e.g. http://mcp-eng:3001)
  root_folder_path text NOT NULL,            -- path on the host system
  is_active        boolean DEFAULT true,
  description      text
);

-- 4.3 — Junction table for tool-level RBAC (the admin toggle).
CREATE TABLE IF NOT EXISTS public.user_tool_access (
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  tool_id uuid REFERENCES public.tools(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, tool_id)
);
