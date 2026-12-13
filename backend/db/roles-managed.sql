-- The app_owner / app_rw roles on a MANAGED Postgres without superuser access (Render, Neon, ...).
-- Idempotent. Use db/roles.sql wherever a superuser is available (local, VPS); use this file
-- only when roles.sql is refused with "permission denied" / "must be superuser".
--
-- Run as the provider's default database user, which must have CREATEROLE and CREATEDB:
--   psql "<external database URL>" --no-psqlrc \
--     --set dbname=<database> --set owner_password=... --set rw_password=... \
--     --file db/roles-managed.sql
--
-- The roles end up with the same security properties as roles.sql gives them: neither is a
-- superuser, neither bypasses row-level security, neither can create roles or replicate, and
-- app_rw is a member of nothing. Non-superusers may not even mention those attributes in
-- CREATE/ALTER ROLE, so instead of setting them this file relies on the PostgreSQL defaults and
-- then VERIFIES them, failing if any is wrong. app_owner gets no CREATEDB (only the local test
-- runner needs that).

\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_owner LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_owner')
\gexec

SELECT 'CREATE ROLE app_rw LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw')
\gexec

SELECT format('ALTER ROLE app_owner WITH LOGIN PASSWORD %L', :'owner_password')
\gexec

SELECT format('ALTER ROLE app_rw WITH LOGIN PASSWORD %L', :'rw_password')
\gexec

-- Verify instead of set (see above).
DO $$
BEGIN
    IF EXISTS (
        SELECT FROM pg_roles
        WHERE rolname IN ('app_owner', 'app_rw')
          AND (rolsuper OR rolbypassrls OR rolreplication OR rolcreaterole)
    ) THEN
        RAISE EXCEPTION 'app_owner/app_rw must not be superuser, bypass RLS, replicate or create roles';
    END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw' AND rolcreatedb) THEN
        RAISE EXCEPTION 'app_rw must not have CREATEDB';
    END IF;
    IF EXISTS (
        SELECT FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = 'app_rw'
    ) THEN
        RAISE EXCEPTION 'app_rw must not be a member of any role';
    END IF;
END
$$;

-- Handing the database to app_owner needs the current user to be able to SET ROLE app_owner
-- (PostgreSQL 16+). It does not inherit app_owner's privileges.
GRANT app_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

-- app_owner owns the application database, so it also owns its public schema
-- (PostgreSQL 15+: public is owned by pg_database_owner).
SELECT format('ALTER DATABASE %I OWNER TO app_owner', :'dbname')
\gexec

-- Tables made earlier by the default user go to app_owner (none on a fresh database).
DO $$
DECLARE
    rel record;
BEGIN
    FOR rel IN
        SELECT c.relname, c.relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm')
          AND pg_get_userbyid(c.relowner) <> 'app_owner'
    LOOP
        EXECUTE format(
            'ALTER %s public.%I OWNER TO app_owner',
            CASE rel.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
            rel.relname
        );
    END LOOP;
END
$$;
