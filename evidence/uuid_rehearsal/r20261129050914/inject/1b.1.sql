ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_id_org;
ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
INSERT INTO public.employees (organization_id, employee_code, full_name, employee_id)
SELECT 'uuidtest_org_a', 'UT-DUP-2', 'Dup', employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
