ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET
  manager_employee_id = (SELECT employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-001'),
  legacy_manager_employee_id = (SELECT legacy_employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-002')
 WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-007';
