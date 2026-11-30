CREATE OR REPLACE FUNCTION public.employees_protect_uuid() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$ BEGIN RETURN NEW; END $fn$;
