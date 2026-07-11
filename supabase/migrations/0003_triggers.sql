-- 0003_triggers.sql — identity sync + default-tool grant (supabase-description §7).

-- ── Identity sync: auth.users → public.users ────────────────────────────────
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
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ── Idempotent grant of default (active) tools to every admin ───────────────
-- The first admin is promoted manually in Studio (Q10); running this grants all
-- active tools to all admins without duplicates, so default tools are available
-- immediately after promotion. Non-admins get zero tools (least privilege).
CREATE OR REPLACE FUNCTION public.grant_default_tools_to_admins()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.user_tool_access (user_id, tool_id)
  SELECT u.id, t.id
  FROM public.users u
  CROSS JOIN public.tools t
  WHERE u.role = 'admin'
    AND t.is_active = true
  ON CONFLICT DO NOTHING;
$$;

-- ── Grant trigger: fire the idempotent grant whenever a user becomes admin ───
CREATE OR REPLACE FUNCTION public.handle_admin_grant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.grant_default_tools_to_admins();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_user_role_admin ON public.users;
CREATE TRIGGER on_user_role_admin
  AFTER INSERT OR UPDATE OF role ON public.users
  FOR EACH ROW
  WHEN (NEW.role = 'admin')
  EXECUTE FUNCTION public.handle_admin_grant();
