-- 0006: table privileges for the Supabase API roles.
--
-- Migrations 0001-0005 relied on Supabase's old default privileges, which granted
-- SELECT/INSERT/UPDATE/DELETE on new public tables to anon, authenticated and
-- service_role. Newer Supabase projects no longer do that, so every query from the
-- app failed with "permission denied for table ..." (SQLSTATE 42501).
--
-- Grants decide WHETHER a role may touch a table at all; Row Level Security (0002,
-- 0005) still decides WHICH rows. So:
--   * authenticated: full DML, always filtered by RLS (the app uses the user's JWT).
--   * service_role:  full DML (bypasses RLS; server-only, used for deliberate
--                    cross-tenant work such as the demo seed and invitations).
--   * anon:          nothing. No page or action reads tables before sign-in, and no
--                    policy targets anon.
-- Immutability (posted entries, append-only audit log) is enforced by the 0003
-- triggers and by the absence of UPDATE/DELETE policies, not by withholding grants.

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

-- Tables added by later migrations get the same privileges automatically.
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated, service_role;
