ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_employee_id;
INSERT INTO public.employees (organization_id, employee_code, full_name, legacy_employee_id) OVERRIDING SYSTEM VALUE
SELECT 'uuidtest_org_b', 'UT-DUP-3', 'Dup', legacy_employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
