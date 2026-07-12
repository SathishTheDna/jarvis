-- 0007_default_tool_access.sql — "default-on" tools (web search enabled for all users).
-- Idempotent and safe to re-run.
--
-- The RBAC model in 0001 is a pure grant table (`public.user_tool_access`): a row's
-- presence == access, and the default is deny (least privilege). This migration adds
-- a per-tool `default_access` flag so a tool can be granted to **every** user by
-- default. An admin can still revoke it for an individual (delete the grant row) —
-- and because the grant is only ever issued once (at user creation / backfill), a
-- revoked user stays revoked ("enabled by default, unless explicitly disabled").

-- 1. Per-tool flag: should this tool be auto-granted to every user?
ALTER TABLE public.tools
  ADD COLUMN IF NOT EXISTS default_access boolean NOT NULL DEFAULT false;

-- 2. Web Search is a default-on tool for everyone.
UPDATE public.tools SET default_access = true WHERE name = 'Web Search';

-- 3. Grant every active default-access tool to a single user (idempotent).
CREATE OR REPLACE FUNCTION public.grant_default_tools_to_user(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.user_tool_access (user_id, tool_id)
  SELECT p_user_id, t.id
  FROM public.tools t
  WHERE t.default_access = true
    AND t.is_active = true
  ON CONFLICT DO NOTHING;
$$;

-- 4. Extend the identity-sync trigger so every newly provisioned user is granted the
--    active default-access tools right after their public.users row is mirrored.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, email)
  VALUES (NEW.id, NEW.email)
  ON CONFLICT (id) DO NOTHING;

  -- Default-on tools (e.g. Web Search) are enabled for everyone by default; an
  -- admin may later revoke a user's grant, which is never re-issued.
  PERFORM public.grant_default_tools_to_user(NEW.id);

  RETURN NEW;
END;
$$;

-- 5. Backfill: grant active default-access tools to every EXISTING user. Idempotent
--    via ON CONFLICT DO NOTHING. Safe because the feature is new, so no user has yet
--    been "explicitly disabled".
INSERT INTO public.user_tool_access (user_id, tool_id)
SELECT u.id, t.id
FROM public.users u
CROSS JOIN public.tools t
WHERE t.default_access = true
  AND t.is_active = true
ON CONFLICT DO NOTHING;
