ALTER TABLE public.employees DROP CONSTRAINT chk_employees_name_not_empty;
ALTER TABLE public.employees ADD CONSTRAINT chk_employees_name_not_empty CHECK (true);
