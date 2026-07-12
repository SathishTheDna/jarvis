-- 0011_users_name_not_null.sql — Data-validation hardening for the identity/registry
-- tables. Makes the columns that always carry a value NOT NULL (they were previously
-- created nullable). Chief fix: `public.users.name` is a REQUIRED field. Idempotent
-- and safe to re-run.

-- 1. Populate `name` at INSERT time in the identity-sync trigger, so the NOT NULL
--    constraint below can never be violated by the auth.users → public.users mirror.
--    The display name comes from the GoTrue `user_metadata.name`; it falls back to the
--    email address for raw-API/legacy accounts that carry no name.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, email, name)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'name'), ''), NEW.email)
  )
  ON CONFLICT (id) DO NOTHING;

  -- Default-on tools (e.g. Web Search) are enabled for everyone by default; an
  -- admin may later revoke a user's grant, which is never re-issued.
  PERFORM public.grant_default_tools_to_user(NEW.id);

  RETURN NEW;
END;
$$;

-- 2. Backfill any pre-existing NULLs so the columns can be tightened. Each uses the
--    same value the column default / trigger would have supplied.
UPDATE public.users SET name        = email  WHERE name IS NULL;
UPDATE public.users SET role        = 'user' WHERE role IS NULL;
UPDATE public.users SET mfa_enabled = true   WHERE mfa_enabled IS NULL;
UPDATE public.users SET created_at  = now()  WHERE created_at IS NULL;
UPDATE public.tools SET is_active   = true   WHERE is_active IS NULL;

-- 3. Enforce NOT NULL on every column that must always carry a value.
ALTER TABLE public.users ALTER COLUMN name        SET NOT NULL;  -- required display name
ALTER TABLE public.users ALTER COLUMN role        SET NOT NULL;  -- RBAC role (default 'user')
ALTER TABLE public.users ALTER COLUMN mfa_enabled SET NOT NULL;  -- MFA flag (default true)
ALTER TABLE public.users ALTER COLUMN created_at  SET NOT NULL;  -- audit timestamp
ALTER TABLE public.tools ALTER COLUMN is_active   SET NOT NULL;  -- registry active flag
