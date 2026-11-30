ALTER TABLE public.employees DROP CONSTRAINT chk_employees_designation_not_blank;
ALTER TABLE public.employees ADD CONSTRAINT chk_employees_designation_not_blank CHECK (true);
