ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET manager_employee_id = (SELECT employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_b' AND employee_code = 'UT-B-001')
 WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
