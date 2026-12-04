-- Read-only role for the AI Data Visualizer.
--
-- Run as a superuser, connected to the target database, AFTER loading the sample data:
--   psql -U postgres -d ai_visualizer -v ro_password='choose-a-password' -f db/setup/readonly-role.sql
--
-- Then point DATABASE_URL in server/.env at this role:
--   postgres://ai_readonly:<password>@localhost:5432/ai_visualizer
--
-- Safe to re-run: the role is only created if it does not exist; grants are idempotent.

\set ON_ERROR_STOP on

-- 1. Login role, no special powers (NOSUPERUSER/NOCREATEDB/NOCREATEROLE are defaults, stated for clarity).
SELECT format(
  'CREATE ROLE ai_readonly LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
  :'ro_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_readonly')
\gexec

-- 2. Defence in depth: even if a write grant slips through, every transaction starts read-only,
--    and runaway queries are killed by the server.
ALTER ROLE ai_readonly SET default_transaction_read_only = on;
ALTER ROLE ai_readonly SET statement_timeout = '5s';
ALTER ROLE ai_readonly SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE ai_readonly CONNECTION LIMIT 10;

-- 3. Access: connect to this database, see the public schema, SELECT only.
SELECT format('GRANT CONNECT ON DATABASE %I TO ai_readonly', current_database())
\gexec

GRANT USAGE ON SCHEMA public TO ai_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ai_readonly;

-- Tables the current user (postgres) creates later are readable too.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ai_readonly;

-- 4. Sanity check: should print t, f, f.
SELECT
  has_table_privilege('ai_readonly', c.oid, 'SELECT') AS can_select,
  has_table_privilege('ai_readonly', c.oid, 'INSERT') AS can_insert,
  has_table_privilege('ai_readonly', c.oid, 'DELETE') AS can_delete
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
LIMIT 1;
