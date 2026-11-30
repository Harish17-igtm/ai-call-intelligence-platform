CREATE UNIQUE INDEX CONCURRENTLY uq_employees_org_code ON public.employees (organization_id, lower(employee_code));
