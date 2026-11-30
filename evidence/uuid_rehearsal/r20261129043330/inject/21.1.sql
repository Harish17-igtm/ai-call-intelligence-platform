ALTER TABLE public.employees DROP CONSTRAINT fk_employees_department_same_org;
ALTER TABLE public.employees ADD CONSTRAINT fk_employees_department_same_org FOREIGN KEY (department_id, organization_id) REFERENCES public.departments (department_id, organization_id) ON DELETE RESTRICT NOT VALID;
