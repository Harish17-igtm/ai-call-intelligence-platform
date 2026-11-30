DROP TRIGGER trg_employees_protect_uuid ON public.employees;
CREATE TRIGGER trg_employees_protect_uuid BEFORE UPDATE OF employee_id ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employees_protect_uuid();
