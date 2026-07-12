-- 0005_requires_password_change.sql — Forced password change for OOB provisioning.
-- Part of the Zero-Email pivot: admins create/reset accounts with a temporary
-- password shared out-of-band. `requires_password_change` gates a user into the
-- set-password flow (and then mandatory TOTP MFA) before any app access.
--
-- New accounts default to true. Already-provisioned users are exempted at
-- migration time (they set their own passwords). The whole block is guarded so
-- re-running the migration never re-flags existing users.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'requires_password_change'
  ) THEN
    ALTER TABLE public.users
      ADD COLUMN requires_password_change boolean NOT NULL DEFAULT true;

    -- Exempt accounts that already exist; only newly created or admin-reset
    -- accounts are forced through the set-password + MFA flow.
    UPDATE public.users SET requires_password_change = false;
  END IF;
END $$;
