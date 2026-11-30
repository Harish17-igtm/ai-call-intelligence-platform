ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_id_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_employee_id;
INSERT INTO public.employees (organization_id, employee_code, full_name, legacy_employee_id) OVERRIDING SYSTEM VALUE
SELECT 'uuidtest_org_a', 'UT-DUP-4', 'Dup', legacy_employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004';
