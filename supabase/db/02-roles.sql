-- The supabase/postgres image pre-creates the standard Supabase roles but with
-- no usable password. Set them to POSTGRES_PASSWORD so GoTrue, PostgREST,
-- Storage, Realtime and postgres-meta can authenticate. These six roles are
-- present in every supabase/postgres 17 image (supabase_functions_admin is not
-- created here and is intentionally omitted).
\set pgpass `echo "$POSTGRES_PASSWORD"`

ALTER ROLE authenticator          WITH PASSWORD :'pgpass';
ALTER ROLE supabase_auth_admin    WITH PASSWORD :'pgpass';
ALTER ROLE supabase_storage_admin WITH PASSWORD :'pgpass';
ALTER ROLE supabase_admin         WITH PASSWORD :'pgpass';
ALTER ROLE pgbouncer              WITH PASSWORD :'pgpass';
ALTER ROLE dashboard_user         WITH PASSWORD :'pgpass';
