DROP INDEX public.uq_employees_org_code;
INSERT INTO public.employees (organization_id, employee_code, full_name)
SELECT organization_id, employee_code, 'Dup code' FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
