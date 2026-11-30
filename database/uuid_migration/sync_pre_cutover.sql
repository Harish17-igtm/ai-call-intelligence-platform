-- =============================================================================
-- sync_pre_cutover.sql  -  trigger functions and triggers for the employee BIGINT -> UUID expand phase
--
-- INCLUDED (with \ir) by 015_employee_uuid_expand.sql and by rollback_017.sql. Never run on its own.
-- It must stay identical wherever it is included, so treat it like a migration: do not edit it after
-- 015 has been applied anywhere.
--
-- Purpose: while BOTH identity columns exist (BIGINT employee_id and UUID employee_uuid), the old
-- application writes only the BIGINT and a new application may write only the UUID. These BEFORE
-- ROW triggers complete the missing half from public.employees, inside the same organization, and
-- refuse a pair that does not identify one employee.
--   employees.manager_employee_id   <->  employees.manager_employee_uuid
--   call_recordings.employee_id     <->  call_recordings.employee_uuid
-- and they make employees.employee_uuid immutable once it has a value.
--
-- PostgreSQL facts relied on: column defaults are applied before BEFORE triggers; NOT NULL is
-- checked after them (so a trigger can fill a NOT NULL column that the statement omitted); the
-- functions are SECURITY INVOKER, so their lookups obey Row-Level Security under the tenant setting.
-- =============================================================================

CREATE FUNCTION public.employees_protect_uuid()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
    RAISE EXCEPTION 'The employee UUID cannot be changed' USING ERRCODE = 'restrict_violation';
END $fn$;

CREATE FUNCTION public.employees_sync_manager_link()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
    v_id_changed boolean; v_uuid_changed boolean; v_uuid uuid; v_id bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_id_changed   := NEW.manager_employee_id   IS NOT NULL;
        v_uuid_changed := NEW.manager_employee_uuid IS NOT NULL;
    ELSE
        v_id_changed   := NEW.manager_employee_id   IS DISTINCT FROM OLD.manager_employee_id;
        v_uuid_changed := NEW.manager_employee_uuid IS DISTINCT FROM OLD.manager_employee_uuid;
    END IF;
    IF v_id_changed AND NOT v_uuid_changed THEN            -- old application wrote the BIGINT only
        IF NEW.manager_employee_id IS NULL THEN
            NEW.manager_employee_uuid := NULL;
        ELSE
            SELECT m.employee_uuid INTO v_uuid FROM public.employees m
             WHERE m.employee_id = NEW.manager_employee_id AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
            END IF;
            NEW.manager_employee_uuid := v_uuid;
        END IF;
    ELSIF v_uuid_changed AND NOT v_id_changed THEN         -- a new application wrote the UUID only
        IF NEW.manager_employee_uuid IS NULL THEN
            NEW.manager_employee_id := NULL;
        ELSE
            SELECT m.employee_id INTO v_id FROM public.employees m
             WHERE m.employee_uuid = NEW.manager_employee_uuid AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
            END IF;
            NEW.manager_employee_id := v_id;
        END IF;
    ELSIF v_id_changed AND v_uuid_changed THEN             -- both written: they must agree
        IF (NEW.manager_employee_id IS NULL) <> (NEW.manager_employee_uuid IS NULL) THEN
            RAISE EXCEPTION 'The manager id and UUID must both be set or both be empty' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.manager_employee_id IS NOT NULL THEN
            PERFORM 1 FROM public.employees m
             WHERE m.employee_id = NEW.manager_employee_id AND m.employee_uuid = NEW.manager_employee_uuid
               AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager id and UUID do not identify the same employee' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END $fn$;

CREATE FUNCTION public.call_recordings_sync_employee_link()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
    v_id_changed boolean; v_uuid_changed boolean; v_uuid uuid; v_id bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_id_changed   := NEW.employee_id   IS NOT NULL;
        v_uuid_changed := NEW.employee_uuid IS NOT NULL;
        IF NOT v_id_changed AND NOT v_uuid_changed THEN
            RAISE EXCEPTION 'A recording needs an employee' USING ERRCODE = 'not_null_violation';
        END IF;
    ELSE
        v_id_changed   := NEW.employee_id   IS DISTINCT FROM OLD.employee_id;
        v_uuid_changed := NEW.employee_uuid IS DISTINCT FROM OLD.employee_uuid;
    END IF;
    IF v_id_changed AND NOT v_uuid_changed THEN            -- old application: employee_id only
        SELECT e.employee_uuid INTO v_uuid FROM public.employees e
         WHERE e.employee_id = NEW.employee_id AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
        END IF;
        NEW.employee_uuid := v_uuid;
    ELSIF v_uuid_changed AND NOT v_id_changed THEN         -- new application: UUID only
        SELECT e.employee_id INTO v_id FROM public.employees e
         WHERE e.employee_uuid = NEW.employee_uuid AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
        END IF;
        NEW.employee_id := v_id;
    ELSIF v_id_changed AND v_uuid_changed THEN
        PERFORM 1 FROM public.employees e
         WHERE e.employee_id = NEW.employee_id AND e.employee_uuid = NEW.employee_uuid
           AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee id and UUID do not identify the same employee' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.employees_protect_uuid()             FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employees_sync_manager_link()        FROM PUBLIC;
REVOKE ALL ON FUNCTION public.call_recordings_sync_employee_link() FROM PUBLIC;

-- The UUID may be set once (NULL -> value, during the 016 backfill) but never changed or cleared.
CREATE TRIGGER trg_employees_protect_uuid
    BEFORE UPDATE OF employee_uuid ON public.employees
    FOR EACH ROW WHEN (OLD.employee_uuid IS NOT NULL AND NEW.employee_uuid IS DISTINCT FROM OLD.employee_uuid)
    EXECUTE FUNCTION public.employees_protect_uuid();
CREATE TRIGGER trg_employees_sync_manager_link
    BEFORE INSERT OR UPDATE OF manager_employee_id, manager_employee_uuid ON public.employees
    FOR EACH ROW EXECUTE FUNCTION public.employees_sync_manager_link();
CREATE TRIGGER trg_call_recordings_sync_employee_link
    BEFORE INSERT OR UPDATE OF employee_id, employee_uuid ON public.call_recordings
    FOR EACH ROW EXECUTE FUNCTION public.call_recordings_sync_employee_link();
