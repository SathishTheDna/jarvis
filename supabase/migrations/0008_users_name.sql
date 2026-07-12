-- 0008_users_name.sql — per-user display name (shown in the app; used by Jarvis to
-- address the user). Set once at creation and then **immutable**. Idempotent.

-- 1. Nullable display name (existing rows / raw-API users have none → the app falls
--    back to the email address).
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS name text;

-- 2. Enforce immutability at the database level: once a name is set (non-null), it
--    can never be changed. The initial null→value assignment (at creation) is
--    allowed; any later change raises. Fires only when an UPDATE touches `name`, so
--    it never interferes with other column updates.
CREATE OR REPLACE FUNCTION public.enforce_name_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.name IS NOT NULL AND NEW.name IS DISTINCT FROM OLD.name THEN
    RAISE EXCEPTION 'public.users.name is immutable once set (user %).', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_name_immutable ON public.users;
CREATE TRIGGER users_name_immutable
  BEFORE UPDATE OF name ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_name_immutable();

-- 3. Seed the bootstrap admin's name (one-time initial set; allowed by the trigger).
UPDATE public.users SET name = 'Admin'
WHERE email = 'admin@jarvis.local' AND name IS NULL;
