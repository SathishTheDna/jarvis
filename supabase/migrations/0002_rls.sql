-- 0002_rls.sql — Row Level Security policy model (supabase-description §8).
-- Fail-closed: RLS is ENABLED on every table before any policy is written.
-- A `restrictive` aal2 gate is AND-combined with the permissive access policies,
-- so the aal2 requirement can never be bypassed by a permissive policy, and
-- nothing is readable at aal1. Writes are only possible via the service-role key
-- (service_role has BYPASSRLS), so no write policies are granted to `authenticated`.

ALTER TABLE public.users            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tools            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_tool_access ENABLE ROW LEVEL SECURITY;

-- ── Restrictive aal2 gate on every table ────────────────────────────────────
CREATE POLICY require_aal2 ON public.users
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((auth.jwt() ->> 'aal') = 'aal2');

CREATE POLICY require_aal2 ON public.tools
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((auth.jwt() ->> 'aal') = 'aal2');

CREATE POLICY require_aal2 ON public.user_tool_access
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((auth.jwt() ->> 'aal') = 'aal2');

-- ── Permissive access policies (self-access / read) ─────────────────────────
-- users: a user may SELECT only their own row (role changes only via service-role).
CREATE POLICY users_select_self ON public.users
  FOR SELECT TO authenticated
  USING (id = auth.uid());

-- tools: readable by any authenticated user (writes only via service-role/admin).
CREATE POLICY tools_select_authenticated ON public.tools
  FOR SELECT TO authenticated
  USING (true);

-- user_tool_access: a user may read only their own grants (writes only via service-role/admin).
CREATE POLICY uta_select_self ON public.user_tool_access
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());
