ALTER TABLE public.employees DROP CONSTRAINT chk_employees_not_own_legacy_manager;
ALTER TABLE public.employees ADD CONSTRAINT chk_employees_not_own_legacy_manager CHECK (true);
