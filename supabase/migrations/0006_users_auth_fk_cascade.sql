-- 0006_users_auth_fk_cascade.sql — make public.users.id cascade on auth.users delete.
--
-- The original FK (0001) declared `id uuid REFERENCES auth.users` WITHOUT an
-- ON DELETE action, so deleting an auth.users row (e.g. the admin "Remove user"
-- action via GoTrue admin `deleteUser`) fails with a foreign-key violation
-- ("users_id_fkey ... is still referenced"). Recreate the constraint with
-- ON DELETE CASCADE so removing the auth identity also removes its public mirror
-- (which in turn cascades to public.user_tool_access, already ON DELETE CASCADE).
--
-- Idempotent: only rewrites the constraint when it is missing or not CASCADE.
DO $$
DECLARE
  v_delete_rule text;
BEGIN
  SELECT rc.delete_rule
    INTO v_delete_rule
    FROM information_schema.table_constraints tc
    JOIN information_schema.referential_constraints rc
      ON rc.constraint_name = tc.constraint_name
     AND rc.constraint_schema = tc.constraint_schema
   WHERE tc.constraint_schema = 'public'
     AND tc.table_name = 'users'
     AND tc.constraint_name = 'users_id_fkey'
     AND tc.constraint_type = 'FOREIGN KEY';

  IF v_delete_rule IS DISTINCT FROM 'CASCADE' THEN
    ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_id_fkey;
    ALTER TABLE public.users
      ADD CONSTRAINT users_id_fkey
      FOREIGN KEY (id) REFERENCES auth.users (id) ON DELETE CASCADE;
  END IF;
END $$;
