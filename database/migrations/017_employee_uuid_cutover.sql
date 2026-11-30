-- =============================================================================
-- 017_employee_uuid_cutover.sql  -  CUTOVER phase of the employee BIGINT -> UUID migration
--
-- Makes the UUID the employee identity. REQUIRES 015 and 016, and REQUIRES THE APPLICATION TO BE
-- STOPPED (its SQL must switch to UUID ids at the same moment: after this file the column named
-- employee_id is a UUID). Run it only in a maintenance window.
--
-- Result (names after the cutover):
--   employees.employee_id                 UUID  PRIMARY KEY            (was employee_uuid)
--   employees.manager_employee_id         UUID, nullable               (was manager_employee_uuid)
--   call_recordings.employee_id           UUID  NOT NULL               (was employee_uuid)
--   employees.legacy_employee_id          BIGINT NOT NULL, UNIQUE, still GENERATED ALWAYS AS IDENTITY
--   employees.legacy_manager_employee_id  BIGINT, nullable
--   call_recordings.legacy_employee_id    BIGINT NOT NULL
-- Unchanged: users.user_id, employees.user_id, organizations.organization_id, call_recordings.recording_id,
-- employees.employee_code, every department / category / product key, RLS, grants, ownership.
--
-- WHY THE LEGACY COLUMNS STAY (purpose and removal conditions): they keep the original BIGINT
-- relationships, still enforced by foreign keys and still filled (derived from the UUID) for
-- everything created after the cutover, so rollback_017.sql can restore the BIGINT schema without
-- losing a single employee, manager link or recording created in the rollback window. Remove them
-- ONLY in a later, separately approved migration, after (1) the rollback window has closed,
-- (2) the new application has run on production data for an agreed soak period, and (3) a verified
-- backup exists. This file does not drop them.
--
-- Every assumption is asserted first (names, key columns, referenced table and columns, validation,
-- deferrability, delete and update actions, absence of views and other dependents, the identity
-- sequence, privileges). Any mismatch raises an exception BEFORE anything changes. The final block
-- proves the renamed relationships still connect the intended columns and that data, privileges,
-- identity and RLS are intact. All of it is one transaction.
--
-- Locks: ACCESS EXCLUSIVE on employees and call_recordings for the duration of the file (renames and
-- key changes), so every other session waits; lock_timeout makes the file fail rather than queue.
--
-- Run ONCE, as the OWNER of both tables, with the application stopped:
--   psql -X -v ON_ERROR_STOP=1 --single-transaction -v expected_database=<database> \
--        -h localhost -p 5432 -U <owner> -d <database> -f database/migrations/017_employee_uuid_cutover.sql
-- Roll back with database/uuid_migration/rollback_017.sql (application stopped).
-- =============================================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
SELECT set_config('uuid_migration.expected_database', :'expected_database', true) AS expected_database;

-- Privileges, counts and the sequence ACL as they are BEFORE the cutover (compared at the end).
SELECT set_config('uuid_migration.acl_before',
       (SELECT string_agg(c.oid::regclass::text || '=' || coalesce(c.relacl::text, '<default>'), '|' ORDER BY c.oid::regclass::text)
          FROM pg_class c
         WHERE c.oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass, 'public.employees_employee_id_seq'::regclass)),
       true) AS acl_captured;

ALTER TABLE public.employees       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings NO FORCE ROW LEVEL SECURITY;

SELECT set_config('uuid_migration.employees_before',  (SELECT count(*)::text FROM public.employees), true),
       set_config('uuid_migration.recordings_before', (SELECT count(*)::text FROM public.call_recordings), true),
       set_config('uuid_migration.managers_before',   (SELECT count(*)::text FROM public.employees WHERE manager_employee_id IS NOT NULL), true);

-- -----------------------------------------------------------------------------
-- 0. DEPENDENCY GATE (nothing has changed yet)
-- -----------------------------------------------------------------------------
DO $gate$
DECLARE
    v record; v_found record; v_list name[]; v_cons name[]; v_problems text[] := ARRAY[]::text[];
BEGIN
    IF current_database() <> current_setting('uuid_migration.expected_database') THEN
        RAISE EXCEPTION '017 REFUSED: connected to %, expected %', current_database(), current_setting('uuid_migration.expected_database');
    END IF;
    IF NOT (pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.employees'::regclass), 'USAGE')
        AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'public.call_recordings'::regclass), 'USAGE')) THEN
        RAISE EXCEPTION '017 REFUSED: run as the owner of employees and call_recordings';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id' AND NOT attisdropped) THEN
        RAISE EXCEPTION '017 REFUSED: already applied';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass) AND relforcerowsecurity) THEN
        RAISE EXCEPTION '017 REFUSED: row-level security is still forced; counts would be empty';
    END IF;
    -- 016 must have been applied
    IF (SELECT count(*) FROM pg_attribute WHERE attnotnull AND NOT attisdropped
          AND ((attrelid = 'public.employees'::regclass AND attname = 'employee_uuid')
            OR (attrelid = 'public.call_recordings'::regclass AND attname = 'employee_uuid'))) <> 2
       OR (SELECT count(*) FROM pg_constraint WHERE convalidated
             AND conname IN ('fk_employees_manager_uuid_same_org', 'fk_call_recordings_employee_uuid_same_org')) <> 2 THEN
        RAISE EXCEPTION '017 REFUSED: 016 has not been applied (UUID columns not NOT NULL, or UUID foreign keys not validated)';
    END IF;
    -- every constraint this file touches or relies on: kind, key columns, referenced table and columns,
    -- validation, deferrability and the delete/update/match actions (names alone are not trusted)
    FOR v IN SELECT * FROM (VALUES
        ('employees',       'employees_pkey',                              'p', ARRAY['employee_id'],                          NULL,            NULL::text[]),
        ('employees',       'uq_employees_id_org',                         'u', ARRAY['employee_id', 'organization_id'],       NULL,            NULL),
        ('employees',       'uq_employees_user_id',                        'u', ARRAY['user_id'],                              NULL,            NULL),
        ('employees',       'uq_employees_uuid',                           'u', ARRAY['employee_uuid'],                        NULL,            NULL),
        ('employees',       'uq_employees_uuid_org',                       'u', ARRAY['employee_uuid', 'organization_id'],     NULL,            NULL),
        ('employees',       'fk_employees_organization',                   'f', ARRAY['organization_id'],                      'organizations', ARRAY['organization_id']),
        ('employees',       'fk_employees_department_same_org',            'f', ARRAY['department_id', 'organization_id'],     'departments',   ARRAY['department_id', 'organization_id']),
        ('employees',       'fk_employees_user_same_org',                  'f', ARRAY['user_id', 'organization_id'],           'users',         ARRAY['user_id', 'organization_id']),
        ('employees',       'fk_employees_manager_same_org',               'f', ARRAY['manager_employee_id', 'organization_id'],      'employees', ARRAY['employee_id', 'organization_id']),
        ('employees',       'fk_employees_manager_uuid_same_org',          'f', ARRAY['manager_employee_uuid', 'organization_id'],    'employees', ARRAY['employee_uuid', 'organization_id']),
        ('call_recordings', 'fk_call_recordings_employee_same_org',        'f', ARRAY['employee_id', 'organization_id'],      'employees', ARRAY['employee_id', 'organization_id']),
        ('call_recordings', 'fk_call_recordings_employee_uuid_same_org',   'f', ARRAY['employee_uuid', 'organization_id'],    'employees', ARRAY['employee_uuid', 'organization_id'])
      ) AS t(rel, name, kind, cols, refrel, refcols)
    LOOP
        SELECT c.contype::text AS kind, c.convalidated AS validated, c.condeferrable AS is_deferrable, c.condeferred AS is_deferred,
               c.confdeltype::text AS deltype, c.confupdtype::text AS updtype, c.confmatchtype::text AS matchtype,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
               (SELECT r.relname::text FROM pg_class r WHERE r.oid = c.confrelid) AS refrel,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS refcols
          INTO v_found
          FROM pg_constraint c
         WHERE c.conrelid = ('public.' || v.rel)::regclass AND c.conname = v.name;
        IF NOT FOUND THEN
            v_problems := v_problems || format('%s.%s is missing', v.rel, v.name);
        ELSIF v_found.kind <> v.kind OR v_found.cols IS DISTINCT FROM v.cols OR v_found.is_deferrable OR v_found.is_deferred OR NOT v_found.validated THEN
            v_problems := v_problems || format('%s.%s has kind %s on %s (expected %s on %s), deferrable=%s deferred=%s validated=%s',
                v.rel, v.name, v_found.kind, v_found.cols, v.kind, v.cols, v_found.is_deferrable, v_found.is_deferred, v_found.validated);
        ELSIF v.kind = 'f' AND (v_found.refrel IS DISTINCT FROM v.refrel OR v_found.refcols IS DISTINCT FROM v.refcols
                                OR v_found.deltype <> 'r' OR v_found.updtype <> 'a' OR v_found.matchtype <> 's') THEN
            v_problems := v_problems || format('%s.%s references %s%s with ON DELETE %s / ON UPDATE %s / match %s (expected %s%s, RESTRICT / NO ACTION / SIMPLE)',
                v.rel, v.name, v_found.refrel, v_found.refcols, v_found.deltype, v_found.updtype, v_found.matchtype, v.refrel, v.refcols);
        END IF;
    END LOOP;
    -- the two check constraints and the four indexes this file renames
    IF (SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND conrelid = 'public.employees'::regclass
          AND conname IN ('chk_employees_not_own_manager', 'chk_employees_not_own_manager_uuid')) <> 2 THEN
        v_problems := v_problems || 'a self-manager check constraint is missing';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE relkind = 'i' AND relname IN
          ('idx_employees_org_manager', 'idx_employees_org_manager_uuid',
           'idx_call_recordings_org_employee_date', 'idx_call_recordings_org_employee_uuid_date')) <> 4 THEN
        v_problems := v_problems || 'an expected index is missing';
    END IF;
    IF cardinality(v_problems) > 0 THEN
        RAISE EXCEPTION '017 REFUSED - nothing was changed: %', array_to_string(v_problems, '; ');
    END IF;
    -- nothing else may depend on the employee id columns
    SELECT array_agg(conname) INTO v_cons FROM pg_constraint WHERE confrelid = 'public.employees'::regclass;
    IF NOT (v_cons @> ARRAY['fk_employees_manager_same_org', 'fk_employees_manager_uuid_same_org', 'fk_call_recordings_employee_same_org', 'fk_call_recordings_employee_uuid_same_org']::name[]
        AND v_cons <@ ARRAY['fk_employees_manager_same_org', 'fk_employees_manager_uuid_same_org', 'fk_call_recordings_employee_same_org', 'fk_call_recordings_employee_uuid_same_org']::name[]) THEN
        RAISE EXCEPTION '017 REFUSED: a different foreign key references employees: %', v_cons;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid
                WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
                  AND d.refobjid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
                  AND rw.ev_class NOT IN ('public.employees'::regclass, 'public.call_recordings'::regclass)) THEN
        RAISE EXCEPTION '017 REFUSED: a view or rule depends on employees or call_recordings';
    END IF;
    SELECT array_agg(p.proname ORDER BY p.proname) INTO v_list
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') AND p.prosrc ~* '(employee_id|manager_employee_id)';
    IF v_list IS DISTINCT FROM ARRAY['call_recordings_sync_employee_link', 'employees_sync_manager_link']::name[] THEN
        RAISE EXCEPTION '017 REFUSED: unexpected functions or procedures use the employee id columns: %', v_list;
    END IF;
    -- identity, sequence, roles
    IF pg_get_serial_sequence('public.employees', 'employee_id') IS DISTINCT FROM 'public.employees_employee_id_seq'
       OR (SELECT attidentity FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_id') <> 'a' THEN
        RAISE EXCEPTION '017 REFUSED: employee_id is not GENERATED ALWAYS AS IDENTITY on employees_employee_id_seq';
    END IF;
    IF to_regrole('ai_call_app') IS NULL OR to_regrole('ai_call_platform') IS NULL THEN
        RAISE EXCEPTION '017 REFUSED: the application roles ai_call_app / ai_call_platform do not exist';
    END IF;
    IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
          AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at', 'trg_employees_protect_uuid',
                         'trg_employees_sync_manager_link', 'trg_call_recordings_sync_employee_link')) <> 5
       OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)) <> 5 THEN
        RAISE EXCEPTION '017 REFUSED: the trigger set is not the expected five';
    END IF;
    -- the data must still be consistent (exact counts; RLS is bypassed for this transaction)
    IF EXISTS (SELECT 1 FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id
                WHERE r.employee_uuid IS DISTINCT FROM e.employee_uuid)
       OR EXISTS (SELECT 1 FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id
                WHERE e.manager_employee_uuid IS DISTINCT FROM m.employee_uuid)
       OR EXISTS (SELECT 1 FROM public.employees WHERE (manager_employee_id IS NULL) <> (manager_employee_uuid IS NULL)) THEN
        RAISE EXCEPTION '017 REFUSED: legacy ids and UUIDs disagree; run 016 again';
    END IF;
END
$gate$;

-- -----------------------------------------------------------------------------
-- 1. Remove the expand-phase synchronization (its function bodies name the old columns)
-- -----------------------------------------------------------------------------
DROP TRIGGER trg_employees_protect_uuid             ON public.employees;
DROP TRIGGER trg_employees_sync_manager_link        ON public.employees;
DROP TRIGGER trg_call_recordings_sync_employee_link ON public.call_recordings;
DROP FUNCTION public.employees_protect_uuid();
DROP FUNCTION public.employees_sync_manager_link();
DROP FUNCTION public.call_recordings_sync_employee_link();

-- -----------------------------------------------------------------------------
-- 2. Rename the columns (metadata only). Constraints and indexes follow their columns by number,
--    so every relationship keeps connecting the same data; the proof block at the end checks it.
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees RENAME COLUMN employee_id           TO legacy_employee_id;
ALTER TABLE public.employees RENAME COLUMN manager_employee_id   TO legacy_manager_employee_id;
ALTER TABLE public.employees RENAME COLUMN employee_uuid         TO employee_id;
ALTER TABLE public.employees RENAME COLUMN manager_employee_uuid TO manager_employee_id;
ALTER TABLE public.call_recordings RENAME COLUMN employee_id     TO legacy_employee_id;
ALTER TABLE public.call_recordings RENAME COLUMN employee_uuid   TO employee_id;

-- -----------------------------------------------------------------------------
-- 3. The legacy objects take legacy names FIRST (this frees the original names)
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees       RENAME CONSTRAINT uq_employees_id_org                  TO uq_employees_legacy_id_org;
ALTER TABLE public.employees       RENAME CONSTRAINT fk_employees_manager_same_org        TO fk_employees_legacy_manager_same_org;
ALTER TABLE public.employees       RENAME CONSTRAINT chk_employees_not_own_manager        TO chk_employees_not_own_legacy_manager;
ALTER TABLE public.call_recordings RENAME CONSTRAINT fk_call_recordings_employee_same_org TO fk_call_recordings_legacy_employee_same_org;
ALTER INDEX public.idx_employees_org_manager             RENAME TO idx_employees_org_legacy_manager;
ALTER INDEX public.idx_call_recordings_org_employee_date RENAME TO idx_call_recordings_org_legacy_employee_date;

-- -----------------------------------------------------------------------------
-- 4. The primary key moves to the UUID. The identity column keeps NOT NULL (re-asserted, not assumed)
--    and stays UNIQUE, because the legacy foreign keys reference it through uq_employees_legacy_id_org.
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
ALTER TABLE public.employees ALTER COLUMN legacy_employee_id SET NOT NULL;
ALTER TABLE public.employees ADD CONSTRAINT uq_employees_legacy_employee_id UNIQUE (legacy_employee_id);
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_uuid;
ALTER TABLE public.employees ADD CONSTRAINT employees_pkey PRIMARY KEY (employee_id);

-- -----------------------------------------------------------------------------
-- 5. The UUID objects take the original names
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees       RENAME CONSTRAINT uq_employees_uuid_org                      TO uq_employees_id_org;
ALTER TABLE public.employees       RENAME CONSTRAINT fk_employees_manager_uuid_same_org         TO fk_employees_manager_same_org;
ALTER TABLE public.employees       RENAME CONSTRAINT chk_employees_not_own_manager_uuid         TO chk_employees_not_own_manager;
ALTER TABLE public.call_recordings RENAME CONSTRAINT fk_call_recordings_employee_uuid_same_org  TO fk_call_recordings_employee_same_org;
ALTER INDEX public.idx_employees_org_manager_uuid             RENAME TO idx_employees_org_manager;
ALTER INDEX public.idx_call_recordings_org_employee_uuid_date RENAME TO idx_call_recordings_org_employee_date;

-- -----------------------------------------------------------------------------
-- 6. Post-cutover synchronization: the UUID is authoritative, the legacy BIGINT is derived
-- -----------------------------------------------------------------------------
\ir ../uuid_migration/sync_post_cutover.sql

-- -----------------------------------------------------------------------------
-- 7. PROOF (still with RLS bypassed so the counts are real). Anything wrong aborts the whole file.
-- -----------------------------------------------------------------------------
DO $proof$
DECLARE
    v record; v_found record; v_n bigint; v_seq text; v_problems text[] := ARRAY[]::text[];
BEGIN
    -- (a) the relationships connect the intended columns, with the same actions as before
    FOR v IN SELECT * FROM (VALUES
        ('employees',       'employees_pkey',                              'p', ARRAY['employee_id'],                                  NULL,            NULL::text[]),
        ('employees',       'uq_employees_id_org',                         'u', ARRAY['employee_id', 'organization_id'],               NULL,            NULL),
        ('employees',       'uq_employees_user_id',                        'u', ARRAY['user_id'],                                      NULL,            NULL),
        ('employees',       'uq_employees_legacy_employee_id',             'u', ARRAY['legacy_employee_id'],                           NULL,            NULL),
        ('employees',       'uq_employees_legacy_id_org',                  'u', ARRAY['legacy_employee_id', 'organization_id'],        NULL,            NULL),
        ('employees',       'fk_employees_organization',                   'f', ARRAY['organization_id'],                              'organizations', ARRAY['organization_id']),
        ('employees',       'fk_employees_department_same_org',            'f', ARRAY['department_id', 'organization_id'],             'departments',   ARRAY['department_id', 'organization_id']),
        ('employees',       'fk_employees_user_same_org',                  'f', ARRAY['user_id', 'organization_id'],                   'users',         ARRAY['user_id', 'organization_id']),
        ('employees',       'fk_employees_manager_same_org',               'f', ARRAY['manager_employee_id', 'organization_id'],       'employees',     ARRAY['employee_id', 'organization_id']),
        ('employees',       'fk_employees_legacy_manager_same_org',        'f', ARRAY['legacy_manager_employee_id', 'organization_id'],'employees',     ARRAY['legacy_employee_id', 'organization_id']),
        ('call_recordings', 'fk_call_recordings_employee_same_org',        'f', ARRAY['employee_id', 'organization_id'],               'employees',     ARRAY['employee_id', 'organization_id']),
        ('call_recordings', 'fk_call_recordings_legacy_employee_same_org', 'f', ARRAY['legacy_employee_id', 'organization_id'],        'employees',     ARRAY['legacy_employee_id', 'organization_id'])
      ) AS t(rel, name, kind, cols, refrel, refcols)
    LOOP
        SELECT c.contype::text AS kind, c.convalidated AS validated, c.condeferrable AS is_deferrable, c.condeferred AS is_deferred,
               c.confdeltype::text AS deltype, c.confupdtype::text AS updtype, c.confmatchtype::text AS matchtype,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
               (SELECT r.relname::text FROM pg_class r WHERE r.oid = c.confrelid) AS refrel,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS refcols
          INTO v_found
          FROM pg_constraint c
         WHERE c.conrelid = ('public.' || v.rel)::regclass AND c.conname = v.name;
        IF NOT FOUND THEN
            v_problems := v_problems || format('%s.%s is missing', v.rel, v.name);
        ELSIF v_found.kind <> v.kind OR v_found.cols IS DISTINCT FROM v.cols OR v_found.is_deferrable OR v_found.is_deferred OR NOT v_found.validated THEN
            v_problems := v_problems || format('%s.%s covers %s (expected %s)', v.rel, v.name, v_found.cols, v.cols);
        ELSIF v.kind = 'f' AND (v_found.refrel IS DISTINCT FROM v.refrel OR v_found.refcols IS DISTINCT FROM v.refcols
                                OR v_found.deltype <> 'r' OR v_found.updtype <> 'a' OR v_found.matchtype <> 's') THEN
            v_problems := v_problems || format('%s.%s references %s%s (expected %s%s) or its actions changed', v.rel, v.name, v_found.refrel, v_found.refcols, v.refrel, v.refcols);
        END IF;
    END LOOP;
    IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.employees'::regclass AND conname = 'chk_employees_not_own_manager') ~ 'legacy'
       OR (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.employees'::regclass AND conname = 'chk_employees_not_own_legacy_manager') !~ 'legacy_manager_employee_id'
       OR (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.employees'::regclass AND conname = 'chk_employees_not_own_manager') !~ 'manager_employee_id' THEN
        v_problems := v_problems || 'a self-manager check constraint is on the wrong columns';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE relkind = 'i' AND relname IN
          ('idx_employees_org_manager', 'idx_employees_org_legacy_manager',
           'idx_call_recordings_org_employee_date', 'idx_call_recordings_org_legacy_employee_date')) <> 4 THEN
        v_problems := v_problems || 'an index name is missing after the rename';
    END IF;
    -- (b) column types
    IF (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND
          ((attrelid = 'public.employees'::regclass AND ((attname = 'employee_id' AND atttypid = 'uuid'::regtype AND attnotnull)
                                                      OR (attname = 'manager_employee_id' AND atttypid = 'uuid'::regtype)
                                                      OR (attname = 'legacy_employee_id' AND atttypid = 'bigint'::regtype AND attnotnull)
                                                      OR (attname = 'legacy_manager_employee_id' AND atttypid = 'bigint'::regtype)
                                                      OR (attname = 'user_id' AND atttypid = 'bigint'::regtype)))
        OR (attrelid = 'public.call_recordings'::regclass AND ((attname = 'employee_id' AND atttypid = 'uuid'::regtype AND attnotnull)
                                                            OR (attname = 'legacy_employee_id' AND atttypid = 'bigint'::regtype AND attnotnull)
                                                            OR (attname = 'recording_id' AND atttypid = 'bigint'::regtype))))) <> 8 THEN
        v_problems := v_problems || 'a column type or NOT NULL is not as required';
    END IF;
    -- (c) data: the same rows, nothing orphaned, every legacy/UUID pair identifies one employee
    FOR v IN SELECT * FROM (VALUES
        ('employees count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.employees_before')::bigint) FROM public.employees$q$),
        ('recordings count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.recordings_before')::bigint) FROM public.call_recordings$q$),
        ('manager link count changed', $q$SELECT abs(count(*) - current_setting('uuid_migration.managers_before')::bigint) FROM public.employees WHERE manager_employee_id IS NOT NULL$q$),
        ('manager pair mismatch', $q$SELECT count(*) FROM public.employees e LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id WHERE (e.manager_employee_id IS NULL) <> (e.legacy_manager_employee_id IS NULL) OR (e.manager_employee_id IS NOT NULL AND m.legacy_employee_id IS DISTINCT FROM e.legacy_manager_employee_id)$q$),
        ('recording pair mismatch', $q$SELECT count(*) FROM public.call_recordings r LEFT JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id WHERE e.legacy_employee_id IS DISTINCT FROM r.legacy_employee_id$q$),
        ('duplicate employee UUIDs', $q$SELECT count(*) FROM (SELECT employee_id FROM public.employees GROUP BY employee_id HAVING count(*) > 1) d$q$),
        ('cross-organization manager or recording', $q$SELECT (SELECT count(*) FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id WHERE m.organization_id <> e.organization_id) + (SELECT count(*) FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id WHERE e.organization_id <> r.organization_id)$q$),
        ('employee managing themselves', $q$SELECT count(*) FROM public.employees WHERE manager_employee_id = employee_id OR legacy_manager_employee_id = legacy_employee_id$q$)
      ) AS t(label, query)
    LOOP
        EXECUTE v.query INTO v_n;
        RAISE NOTICE 'proof [%]: %', v.label, v_n;
        IF v_n <> 0 THEN v_problems := v_problems || format('%s (%s)', v.label, v_n); END IF;
    END LOOP;
    -- (d) identity, UUID default, sequence ownership and privileges
    v_seq := pg_get_serial_sequence('public.employees', 'legacy_employee_id');
    IF v_seq IS DISTINCT FROM 'public.employees_employee_id_seq'
       OR (SELECT attidentity FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'legacy_employee_id') <> 'a' THEN
        v_problems := v_problems || 'the identity sequence is not owned by legacy_employee_id';
    ELSIF NOT (has_sequence_privilege('ai_call_app', v_seq, 'USAGE') AND has_sequence_privilege('ai_call_platform', v_seq, 'USAGE')) THEN
        v_problems := v_problems || 'sequence USAGE was lost';
    END IF;
    IF coalesce(pg_get_expr((SELECT d.adbin FROM pg_attrdef d WHERE d.adrelid = 'public.employees'::regclass
                                AND d.adnum = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = 'public.employees'::regclass AND a.attname = 'employee_id')),
                            'public.employees'::regclass), '') !~ 'gen_random_uuid' THEN
        v_problems := v_problems || 'employees.employee_id has no gen_random_uuid() default';
    END IF;
    FOR v IN SELECT r.name AS grantee, t.rel, p.priv FROM (VALUES ('ai_call_app'), ('ai_call_platform')) AS r(name)
             CROSS JOIN (VALUES ('public.employees'), ('public.call_recordings')) AS t(rel)
             CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p(priv)
    LOOP
        IF NOT has_table_privilege(v.grantee, v.rel, v.priv) THEN
            v_problems := v_problems || format('%s lost %s on %s', v.grantee, v.priv, v.rel);
        END IF;
    END LOOP;
    IF (SELECT string_agg(c.oid::regclass::text || '=' || coalesce(c.relacl::text, '<default>'), '|' ORDER BY c.oid::regclass::text)
          FROM pg_class c
         WHERE c.oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass, 'public.employees_employee_id_seq'::regclass))
       IS DISTINCT FROM current_setting('uuid_migration.acl_before') THEN
        v_problems := v_problems || 'table or sequence privileges changed';
    END IF;
    -- (e) triggers
    IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
          AND tgname IN ('trg_employees_set_updated_at', 'trg_call_recordings_set_updated_at', 'trg_employees_protect_uuid',
                         'trg_employees_sync_manager_link', 'trg_call_recordings_sync_employee_link')) <> 5 THEN
        v_problems := v_problems || 'a trigger is missing or disabled';
    END IF;
    IF cardinality(v_problems) > 0 THEN
        RAISE EXCEPTION '017 PROOF FAILED - nothing was changed: %', array_to_string(v_problems, '; ');
    END IF;
END
$proof$;

-- -----------------------------------------------------------------------------
-- 8. Restore row-level security exactly as it was, and check it
-- -----------------------------------------------------------------------------
ALTER TABLE public.employees       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_recordings FORCE ROW LEVEL SECURITY;

DO $rls$
BEGIN
    IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)
          AND relrowsecurity AND relforcerowsecurity) <> 2 THEN
        RAISE EXCEPTION '017 FAILED: row-level security is not enabled and forced on both tables';
    END IF;
    IF (SELECT count(*) FROM pg_policy WHERE polrelid IN ('public.employees'::regclass, 'public.call_recordings'::regclass)) <> 4 THEN
        RAISE EXCEPTION '017 FAILED: the tenant policies are not the expected four';
    END IF;
END
$rls$;
