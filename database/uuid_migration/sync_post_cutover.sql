-- =============================================================================
-- sync_post_cutover.sql  -  trigger functions and triggers after the employee UUID cutover
--
-- INCLUDED (with \ir) by 017_employee_uuid_cutover.sql. Never run on its own.
--
-- After 017 the UUID columns carry the names employee_id / manager_employee_id (UUID) and the old
-- BIGINT columns are legacy_employee_id / legacy_manager_employee_id. The UUID is authoritative:
-- the application writes UUIDs, and these BEFORE ROW triggers keep the legacy BIGINT columns filled
-- (derived from the UUID) so that the legacy relationships stay complete and a rollback to the
-- BIGINT schema loses nothing that was created after the cutover.
-- A write that supplies only a legacy value is completed the other way; a pair that does not
-- identify one employee in the same organization is refused.
-- =============================================================================

CREATE FUNCTION public.employees_protect_uuid()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
    RAISE EXCEPTION 'The employee id cannot be changed' USING ERRCODE = 'restrict_violation';
END $fn$;

CREATE FUNCTION public.employees_sync_manager_link()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
    v_new_changed boolean; v_legacy_changed boolean; v_uuid uuid; v_legacy bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_new_changed    := NEW.manager_employee_id        IS NOT NULL;   -- UUID
        v_legacy_changed := NEW.legacy_manager_employee_id IS NOT NULL;   -- BIGINT
    ELSE
        v_new_changed    := NEW.manager_employee_id        IS DISTINCT FROM OLD.manager_employee_id;
        v_legacy_changed := NEW.legacy_manager_employee_id IS DISTINCT FROM OLD.legacy_manager_employee_id;
    END IF;
    IF v_new_changed AND NOT v_legacy_changed THEN          -- the application wrote the UUID
        IF NEW.manager_employee_id IS NULL THEN
            NEW.legacy_manager_employee_id := NULL;
        ELSE
            SELECT m.legacy_employee_id INTO v_legacy FROM public.employees m
             WHERE m.employee_id = NEW.manager_employee_id AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
            END IF;
            NEW.legacy_manager_employee_id := v_legacy;
        END IF;
    ELSIF v_legacy_changed AND NOT v_new_changed THEN       -- a stray legacy-style write
        IF NEW.legacy_manager_employee_id IS NULL THEN
            NEW.manager_employee_id := NULL;
        ELSE
            SELECT m.employee_id INTO v_uuid FROM public.employees m
             WHERE m.legacy_employee_id = NEW.legacy_manager_employee_id AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
            END IF;
            NEW.manager_employee_id := v_uuid;
        END IF;
    ELSIF v_new_changed AND v_legacy_changed THEN
        IF (NEW.manager_employee_id IS NULL) <> (NEW.legacy_manager_employee_id IS NULL) THEN
            RAISE EXCEPTION 'The manager id and legacy id must both be set or both be empty' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.manager_employee_id IS NOT NULL THEN
            PERFORM 1 FROM public.employees m
             WHERE m.employee_id = NEW.manager_employee_id AND m.legacy_employee_id = NEW.legacy_manager_employee_id
               AND m.organization_id = NEW.organization_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'The manager ids do not identify the same employee' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END $fn$;

CREATE FUNCTION public.call_recordings_sync_employee_link()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
    v_new_changed boolean; v_legacy_changed boolean; v_uuid uuid; v_legacy bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_new_changed    := NEW.employee_id        IS NOT NULL;           -- UUID
        v_legacy_changed := NEW.legacy_employee_id IS NOT NULL;           -- BIGINT
        IF NOT v_new_changed AND NOT v_legacy_changed THEN
            RAISE EXCEPTION 'A recording needs an employee' USING ERRCODE = 'not_null_violation';
        END IF;
    ELSE
        v_new_changed    := NEW.employee_id        IS DISTINCT FROM OLD.employee_id;
        v_legacy_changed := NEW.legacy_employee_id IS DISTINCT FROM OLD.legacy_employee_id;
    END IF;
    IF v_new_changed AND NOT v_legacy_changed THEN
        SELECT e.legacy_employee_id INTO v_legacy FROM public.employees e
         WHERE e.employee_id = NEW.employee_id AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
        END IF;
        NEW.legacy_employee_id := v_legacy;
    ELSIF v_legacy_changed AND NOT v_new_changed THEN
        SELECT e.employee_id INTO v_uuid FROM public.employees e
         WHERE e.legacy_employee_id = NEW.legacy_employee_id AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee does not exist in this organization' USING ERRCODE = 'foreign_key_violation';
        END IF;
        NEW.employee_id := v_uuid;
    ELSIF v_new_changed AND v_legacy_changed THEN
        PERFORM 1 FROM public.employees e
         WHERE e.employee_id = NEW.employee_id AND e.legacy_employee_id = NEW.legacy_employee_id
           AND e.organization_id = NEW.organization_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'The employee ids do not identify the same employee' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.employees_protect_uuid()             FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employees_sync_manager_link()        FROM PUBLIC;
REVOKE ALL ON FUNCTION public.call_recordings_sync_employee_link() FROM PUBLIC;

CREATE TRIGGER trg_employees_protect_uuid
    BEFORE UPDATE OF employee_id ON public.employees
    FOR EACH ROW WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id)
    EXECUTE FUNCTION public.employees_protect_uuid();
CREATE TRIGGER trg_employees_sync_manager_link
    BEFORE INSERT OR UPDATE OF manager_employee_id, legacy_manager_employee_id ON public.employees
    FOR EACH ROW EXECUTE FUNCTION public.employees_sync_manager_link();
CREATE TRIGGER trg_call_recordings_sync_employee_link
    BEFORE INSERT OR UPDATE OF employee_id, legacy_employee_id ON public.call_recordings
    FOR EACH ROW EXECUTE FUNCTION public.call_recordings_sync_employee_link();
