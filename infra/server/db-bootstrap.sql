-- Generated, do not edit: node apps/api/scripts/db-bootstrap.ts --sql > infra/server/db-bootstrap.sql
DO $ws$
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true);
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'db:bootstrap runs once per database as a superuser';
  END IF;
END $ws$;

    DO $ws$
    DECLARE f regprocedure;
    BEGIN
      PERFORM pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true);
      FOR f IN SELECT q.oid::regprocedure FROM (SELECT p.oid FROM pg_proc p
  WHERE p.pronamespace = 'pg_catalog'::regnamespace AND p.proname ~ '^(lo_|loread$|lowrite$)') q
                WHERE has_function_privilege('public', q.oid, 'EXECUTE') LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
      END LOOP;
    END $ws$;
    
    CREATE SCHEMA IF NOT EXISTS platform_guard;
    REVOKE ALL ON SCHEMA platform_guard FROM PUBLIC;
    GRANT USAGE ON SCHEMA platform_guard TO PUBLIC;
    CREATE OR REPLACE FUNCTION platform_guard.module_problems(p_schema text) RETURNS SETOF text
      LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
      AS $$
      WITH ns AS (SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = p_schema),
      -- Expression trees: catalog objects are pinned, so pg_depend does not list pg_catalog functions; the
      -- function and operator ids are read from the stored trees instead.
      expr AS (
        SELECT con.conname::text AS obj, con.conbin::text AS tree
          FROM pg_catalog.pg_constraint con
          LEFT JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
          LEFT JOIN pg_catalog.pg_type ty ON ty.oid = con.contypid
         WHERE con.conbin IS NOT NULL AND (c.relnamespace = (SELECT oid FROM ns) OR ty.typnamespace = (SELECT oid FROM ns))
        UNION ALL
        SELECT ic.relname::text, COALESCE(i.indexprs::text, '') || ' ' || COALESCE(i.indpred::text, '')
          FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
         WHERE ic.relnamespace = (SELECT oid FROM ns)
        UNION ALL
        SELECT s.stxname::text, s.stxexprs::text
          FROM pg_catalog.pg_statistic_ext s JOIN pg_catalog.pg_class c ON c.oid = s.stxrelid
         WHERE s.stxexprs IS NOT NULL AND (s.stxnamespace = (SELECT oid FROM ns) OR c.relnamespace = (SELECT oid FROM ns))
        UNION ALL
        SELECT c.relname || '.' || a.attname, ad.adbin::text
          FROM pg_catalog.pg_attrdef ad
          JOIN pg_catalog.pg_class c ON c.oid = ad.adrelid
          JOIN pg_catalog.pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
         WHERE c.relnamespace = (SELECT oid FROM ns) AND a.attgenerated <> ''),
      refs AS (
        SELECT e.obj, m[1] AS kind, m[2]::oid AS id
          FROM expr e, pg_catalog.regexp_matches(e.tree, ':(funcid|opfuncid|opno) (\d+)', 'g') AS m)
      SELECT DISTINCT problem FROM (
        SELECT pg_catalog.format('%I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid))
                 || ': only trigger functions without SECURITY DEFINER may live in a module schema' AS problem
          FROM pg_catalog.pg_proc p
         WHERE p.pronamespace = (SELECT oid FROM ns)
           AND NOT (p.prokind = 'f' AND p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype AND NOT p.prosecdef)
           AND NOT (p.proname = 'ws_run_migration' AND p.prosecdef AND p.prosrc = ' BEGIN EXECUTE sql; END '
                    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'sql text')
        UNION ALL
        SELECT o.oid::pg_catalog.regoperator::text || ': operators are not allowed in a module schema'
          FROM pg_catalog.pg_operator o WHERE o.oprnamespace = (SELECT oid FROM ns)
        UNION ALL
        SELECT 'cast (' || c.castsource::pg_catalog.regtype::text || ' AS ' || c.casttarget::pg_catalog.regtype::text
                 || '): casts are not allowed in a module schema'
          FROM pg_catalog.pg_cast c
          JOIN pg_catalog.pg_type st ON st.oid = c.castsource JOIN pg_catalog.pg_type tt ON tt.oid = c.casttarget
         WHERE st.typnamespace = (SELECT oid FROM ns) OR tt.typnamespace = (SELECT oid FROM ns)
        UNION ALL
        SELECT ch.oid::pg_catalog.regclass::text || ' inherits ' || pa.oid::pg_catalog.regclass::text
                 || ': table inheritance is not allowed (declarative partitions only)'
          FROM pg_catalog.pg_inherits i
          JOIN pg_catalog.pg_class ch ON ch.oid = i.inhrelid JOIN pg_catalog.pg_class pa ON pa.oid = i.inhparent
         WHERE (ch.relnamespace = (SELECT oid FROM ns) OR pa.relnamespace = (SELECT oid FROM ns)) AND pa.relkind <> 'p'
        UNION ALL
        SELECT c.relname || ': a partitioned table must be a customer table (household_id)'
          FROM pg_catalog.pg_class c
         WHERE c.relnamespace = (SELECT oid FROM ns) AND c.relkind = 'p'
           AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                            WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped)
        UNION ALL
        SELECT r.obj || ': expressions on module tables may call only immutable pg_catalog functions'
          FROM refs r
         WHERE (r.kind IN ('funcid', 'opfuncid') AND r.id <> 0
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = r.id
                                 AND p.pronamespace = 'pg_catalog'::pg_catalog.regnamespace AND p.provolatile = 'i'))
            OR (r.kind = 'opno'
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_operator o JOIN pg_catalog.pg_proc p ON p.oid = o.oprcode
                                 WHERE o.oid = r.id AND p.pronamespace = 'pg_catalog'::pg_catalog.regnamespace
                                   AND p.provolatile = 'i'))
      ) found $$;
    CREATE OR REPLACE FUNCTION platform_guard.guard_rewrite() RETURNS event_trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
      AS $$
      BEGIN
        -- Reason bit 4: a column is rewritten (ALTER COLUMN … TYPE, with or without USING). The rewrite
        -- evaluates an expression over every row of every household; type changes go through a new column.
        IF pg_catalog.left(current_user, 7) = 'ws_own_' AND (pg_catalog.pg_event_trigger_table_rewrite_reason() & 4) <> 0 THEN
          RAISE EXCEPTION 'ARC-03 guard: changing the type of a column rewrites every row of every household; add a new column instead (expand, migrate, contract)'
            USING ERRCODE = '42501';
        END IF;
      END $$;
    CREATE OR REPLACE FUNCTION platform_guard.check_module(p_schema text) RETURNS void
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
      AS $$
      DECLARE
        ns oid;
        t record;
        bad text;
        ctx text;
        expected constant text := '(household_id=(SELECTplatform_context.current_household()))';
      BEGIN
        -- Only the event trigger may call this (it runs as the superuser): not module code at runtime.
        -- Three gates; the last two rest on server state, not on text the caller can write.
        -- 1. Call stack: the two frames right above this one must be guard_ddl's call statement and its own
        --    frame (guard_ddl runs with search_path = pg_catalog, pg_temp, so it prints with its schema; a
        --    module function named guard_ddl prints without). This is a coarse filter only: PostgreSQL prints
        --    statement text unescaped, so a caller can end line 2 itself (e.g. after a quoted column alias)
        --    and forge line 3.
        -- 2. Event-trigger state: pg_event_trigger_ddl_commands() fails outside a DDL command. It does not
        --    prove that guard_ddl is the caller: code run inside some other DDL command (a function called by
        --    CREATE TABLE AS) also has that state.
        -- 3. The connection's login role (session_user, unchanged by SECURITY DEFINER and SET ROLE) can act
        --    as the module's owner role (SET). That is the migration runner (or a superuser): it can run the
        --    module's DDL, and so the guard's checks, anyway. Module, context and probe roles cannot.
        --    Migration code on the runner's connection can still reach this function (e.g. a trigger fired by
        --    CREATE TABLE … AS WITH … INSERT); that is accepted: it only isolates and refuses, never weakens.
        GET DIAGNOSTICS ctx = PG_CONTEXT;
        IF pg_catalog.split_part(ctx, E'\n', 2) IS DISTINCT FROM 'SQL statement "SELECT platform_guard.check_module(pg_catalog.substr(current_user, 8))"'
           OR pg_catalog.split_part(ctx, E'\n', 3) !~ '^PL/pgSQL function platform_guard\.guard_ddl\(\) line [0-9]+ at PERFORM$' THEN
          RAISE EXCEPTION 'check_module runs only from the isolation guard' USING ERRCODE = '42501';
        END IF;
        BEGIN
          PERFORM pg_catalog.pg_event_trigger_ddl_commands();
        EXCEPTION WHEN event_trigger_protocol_violated THEN
          RAISE EXCEPTION 'check_module runs only from the isolation guard' USING ERRCODE = '42501';
        END;
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r
                        WHERE r.rolname = 'ws_own_' || p_schema
                          AND pg_catalog.pg_has_role(session_user, r.oid, 'SET')) THEN
          RAISE EXCEPTION 'check_module runs only from the isolation guard' USING ERRCODE = '42501';
        END IF;
        SELECT n.oid INTO ns FROM pg_catalog.pg_namespace n
         WHERE n.nspname = p_schema
           AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'ws_own_' || p_schema);
        IF ns IS NULL THEN RETURN; END IF;
        FOR t IN
          SELECT c.relname, a.atttypid = 'uuid'::pg_catalog.regtype AND a.attnotnull AS valid
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped
           WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
             AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)
        LOOP
          IF NOT t.valid THEN
            RAISE EXCEPTION '%.%: household_id must be uuid NOT NULL', p_schema, t.relname USING ERRCODE = '42501';
          END IF;
          EXECUTE pg_catalog.format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', p_schema, t.relname);
          EXECUTE pg_catalog.format(
            'CREATE POLICY household_isolation ON %I.%I AS PERMISSIVE FOR ALL TO PUBLIC '
            'USING (household_id = (SELECT platform_context.current_household())) '
            'WITH CHECK (household_id = (SELECT platform_context.current_household()))', p_schema, t.relname);
        END LOOP;
        SELECT pg_catalog.string_agg(problem, '; ' ORDER BY problem) INTO bad FROM (
          SELECT c.relname || ': household_id must be uuid NOT NULL' AS problem
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped
           WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p')
             AND NOT (a.atttypid = 'uuid'::pg_catalog.regtype AND a.attnotnull)
          UNION ALL
          SELECT c.relname || ': row security must stay enabled and forced'
            FROM pg_catalog.pg_class c
           WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
             AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped)
          UNION ALL
          SELECT c.relname || ': row security or policies without household_id'
            FROM pg_catalog.pg_class c
           WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p')
             AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped)
             AND (c.relrowsecurity OR c.relforcerowsecurity OR EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid))
          UNION ALL
          SELECT c.relname || ': only the household_isolation policy, as the platform defines it'
            FROM pg_catalog.pg_class c
           WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p')
             AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'household_id' AND NOT a.attisdropped)
             AND NOT (
               (SELECT pg_catalog.count(*) FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid) = 1
               AND EXISTS (SELECT 1 FROM pg_catalog.pg_policy p
                            WHERE p.polrelid = c.oid AND p.polname = 'household_isolation' AND p.polpermissive
                              AND p.polcmd = '*' AND p.polroles = '{0}'
                              AND pg_catalog.regexp_replace(pg_catalog.replace(pg_catalog.pg_get_expr(p.polqual, p.polrelid), ' AS current_household', ''), '\s', '', 'g') = expected
                              AND pg_catalog.regexp_replace(pg_catalog.replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), ' AS current_household', ''), '\s', '', 'g') = expected))
          UNION ALL
          SELECT c.relname || ': materialized views cannot carry row policies'
            FROM pg_catalog.pg_class c WHERE c.relnamespace = ns AND c.relkind = 'm'
          UNION ALL
          SELECT c.relname || ': a view must be WITH (security_invoker = true)'
            FROM pg_catalog.pg_class c
           WHERE c.relnamespace = ns AND c.relkind = 'v'
             AND NOT COALESCE(pg_catalog.array_to_string(c.reloptions, ',') ~* 'security_invoker=(true|on|1)', false)
          UNION ALL
          SELECT 'rule ' || w.rulename || ' on ' || c.relname || ': rewrite rules run with the owner''s rights'
            FROM pg_catalog.pg_rewrite w JOIN pg_catalog.pg_class c ON c.oid = w.ev_class
           WHERE c.relnamespace = ns AND NOT (w.rulename = '_RETURN' AND c.relkind IN ('v', 'm'))
          UNION ALL
          SELECT m.problem FROM platform_guard.module_problems(p_schema) AS m(problem)
        ) found;
        IF bad IS NOT NULL THEN
          RAISE EXCEPTION 'ARC-03 guard: %', bad USING ERRCODE = '42501';
        END IF;
      END $$;
    CREATE OR REPLACE FUNCTION platform_guard.guard_ddl() RETURNS event_trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
      AS $$
      BEGIN
        IF pg_catalog.left(current_user, 7) = 'ws_own_' THEN
          PERFORM platform_guard.check_module(pg_catalog.substr(current_user, 8));
        END IF;
      END $$;
    REVOKE ALL ON FUNCTION platform_guard.check_module(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION platform_guard.check_module(text) TO PUBLIC;
    DROP EVENT TRIGGER IF EXISTS ws_module_guard;
    CREATE EVENT TRIGGER ws_module_guard ON ddl_command_end EXECUTE FUNCTION platform_guard.guard_ddl();
    DROP EVENT TRIGGER IF EXISTS ws_module_rewrite_guard;
    CREATE EVENT TRIGGER ws_module_rewrite_guard ON table_rewrite EXECUTE FUNCTION platform_guard.guard_rewrite();
  
-- CICD-05@cloud FR 2: the migration role makes the restore point of each release (restore-point.ts).

  DO $ws$
  DECLARE owner name;
  BEGIN
    PERFORM pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true);
    SELECT pg_get_userbyid(datdba) INTO STRICT owner FROM pg_database WHERE datname = current_database();
    EXECUTE format('GRANT EXECUTE ON FUNCTION pg_catalog.pg_create_restore_point(text) TO %I', owner);
  END $ws$;
