-- Realtime keeps its own bookkeeping in the `_realtime` schema. Create it up
-- front so the Realtime service (connecting as the superuser supabase_admin)
-- can run its migrations cleanly.
CREATE SCHEMA IF NOT EXISTS _realtime;
GRANT ALL ON SCHEMA _realtime TO supabase_admin;
