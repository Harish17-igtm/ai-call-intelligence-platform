ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET legacy_manager_employee_id = 999999 WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
