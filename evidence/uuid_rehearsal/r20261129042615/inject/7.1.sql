ALTER TABLE public.employees DROP CONSTRAINT chk_employees_not_own_manager, DROP CONSTRAINT chk_employees_not_own_legacy_manager;
UPDATE public.employees SET manager_employee_id = employee_id WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
