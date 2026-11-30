ALTER TABLE public.employees DROP CONSTRAINT chk_employees_status;
ALTER TABLE public.employees ADD CONSTRAINT chk_employees_status CHECK (true);
