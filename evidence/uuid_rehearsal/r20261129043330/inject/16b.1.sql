GRANT USAGE ON SCHEMA public TO verifier_inh;
GRANT SELECT ON public.employees, public.call_recordings, public.organizations, public.users, public.departments TO verifier_inh;
DO $g$ BEGIN EXECUTE format('GRANT SELECT ON SEQUENCE %s TO %s', pg_get_serial_sequence('public.employees','legacy_employee_id'), 'verifier_inh'); END $g$;
