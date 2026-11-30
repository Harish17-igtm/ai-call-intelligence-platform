ALTER TABLE public.employees DROP CONSTRAINT fk_employees_organization;
INSERT INTO public.employees (organization_id, employee_code, full_name) VALUES ('uuidtest_org_ghost', 'UT-GHOST-1', 'Ghost');
