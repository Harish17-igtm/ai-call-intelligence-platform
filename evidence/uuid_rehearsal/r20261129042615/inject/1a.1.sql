ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
INSERT INTO public.employees (organization_id, employee_code, full_name, employee_id)
SELECT 'uuidtest_org_b', 'UT-DUP-1', 'Dup', employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
