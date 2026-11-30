ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees x SET manager_employee_id = m.employee_id, legacy_manager_employee_id = m.legacy_employee_id
  FROM public.employees m WHERE x.organization_id = 'uuidtest_org_a' AND x.employee_code = 'UT-A-004'
   AND m.organization_id = 'uuidtest_org_b' AND m.employee_code = 'UT-B-001';
