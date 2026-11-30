DROP TRIGGER trg_employees_protect_uuid ON public.employees;
CREATE TRIGGER trg_employees_protect_uuid BEFORE UPDATE OF employee_id, manager_employee_id ON public.employees FOR EACH ROW WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id) EXECUTE FUNCTION public.employees_protect_uuid();
