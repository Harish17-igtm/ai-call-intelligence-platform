-- =============================================================================
-- d3_test_lookups.sql  -  Day 3 TEST call categories and products/services
--                          (SCRATCH database ai_call_m1_scratch only)
--
-- Adds clearly labelled TEST values to Rizz Tech (h2h001) so that recording uploads can be tested
-- (owner decision D3-2). The real Rizz Tech categories and products stay deferred (C4 decision).
--   call_categories:  D3V Test Category A (active), D3V Test Category B (active),
--                     D3V Test Category Inactive (inactive)
--   product_services: D3V Test Product A (active), D3V Test Product B (active),
--                     D3V Test Product Inactive (inactive)
--
-- Run ONCE, by the owner, from the project root, as the application login m1s_app, and only after
-- the separate database approval (Day 3 gate G2):
--   psql -X -v ON_ERROR_STOP=1 -P pager=off -h localhost -p 5432 -U m1s_app -d ai_call_m1_scratch -f database/seeds/d3_test_lookups.sql
-- Exit code 0: DONE. Exit code 3: refused or failed; the transaction is discarded and nothing is
-- saved. A second run is refused ("D3V test data already present").
--
-- Protection: the guards check the database, the exact login (no superuser, no BYPASSRLS, no
-- SET ROLE) and that h2h001 exists and is active. The tenant setting is transaction-local, so
-- Row-Level Security applies to every statement. Only these 6 rows are added: no schema,
-- privilege, role, organization, user, employee, Y4 or D2V row is changed.
-- =============================================================================
\set ON_ERROR_STOP on

BEGIN;
SET LOCAL search_path = pg_catalog;

-- -----------------------------------------------------------------------------
-- 1. Guards: database, exact login, no superuser / BYPASSRLS / SET ROLE
-- -----------------------------------------------------------------------------
DO $guard$
BEGIN
    IF pg_catalog.current_database() <> 'ai_call_m1_scratch' THEN
        RAISE EXCEPTION 'D3 SEED REFUSED: wrong database - nothing was changed';
    END IF;
    IF session_user::text <> 'm1s_app' OR current_user::text <> session_user::text THEN
        RAISE EXCEPTION 'D3 SEED REFUSED: must run as m1s_app without SET ROLE - nothing was changed';
    END IF;
    IF (SELECT r.rolsuper OR r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = session_user) THEN
        RAISE EXCEPTION 'D3 SEED REFUSED: superuser or BYPASSRLS login - nothing was changed';
    END IF;
END
$guard$;

-- -----------------------------------------------------------------------------
-- 2. Tenant setting for THIS transaction only (Row-Level Security applies)
-- -----------------------------------------------------------------------------
SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS d3_tenant \gset

-- -----------------------------------------------------------------------------
-- 3. Rizz Tech must exist and be active; refuse a second run
-- -----------------------------------------------------------------------------
DO $checks$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE organization_id = 'h2h001' AND status = 'active') THEN
        RAISE EXCEPTION 'D3 SEED REFUSED: organization h2h001 is missing or not active - nothing was changed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.call_categories WHERE organization_id = 'h2h001' AND category_name LIKE 'D3V %')
       OR EXISTS (SELECT 1 FROM public.product_services WHERE organization_id = 'h2h001' AND product_service_name LIKE 'D3V %') THEN
        RAISE EXCEPTION 'D3 SEED REFUSED: D3V test data already present - nothing was changed';
    END IF;
END
$checks$;

-- -----------------------------------------------------------------------------
-- 4. The 6 test rows
-- -----------------------------------------------------------------------------
INSERT INTO public.call_categories (organization_id, category_name, description, status)
VALUES
    ('h2h001', 'D3V Test Category A', 'Day 3 test record (synthetic)', 'active'),
    ('h2h001', 'D3V Test Category B', 'Day 3 test record (synthetic)', 'active'),
    ('h2h001', 'D3V Test Category Inactive', 'Day 3 test record (synthetic)', 'inactive');

INSERT INTO public.product_services (organization_id, product_service_name, description, status)
VALUES
    ('h2h001', 'D3V Test Product A', 'Day 3 test record (synthetic)', 'active'),
    ('h2h001', 'D3V Test Product B', 'Day 3 test record (synthetic)', 'active'),
    ('h2h001', 'D3V Test Product Inactive', 'Day 3 test record (synthetic)', 'inactive');

-- -----------------------------------------------------------------------------
-- 5. Post-checks: exactly 3 + 3 D3V rows, 2 + 2 of them active
-- -----------------------------------------------------------------------------
DO $post$
BEGIN
    IF (SELECT count(*) FROM public.call_categories WHERE organization_id = 'h2h001' AND category_name LIKE 'D3V %') <> 3
       OR (SELECT count(*) FROM public.call_categories WHERE organization_id = 'h2h001' AND category_name LIKE 'D3V %' AND status = 'active') <> 2
       OR (SELECT count(*) FROM public.product_services WHERE organization_id = 'h2h001' AND product_service_name LIKE 'D3V %') <> 3
       OR (SELECT count(*) FROM public.product_services WHERE organization_id = 'h2h001' AND product_service_name LIKE 'D3V %' AND status = 'active') <> 2 THEN
        RAISE EXCEPTION 'D3 SEED FAILED: post-check did not match - nothing was changed';
    END IF;
END
$post$;

\echo '=== D3V test rows to be saved ==='
SELECT 'call category' AS list, category_name AS name, status
FROM public.call_categories WHERE organization_id = 'h2h001' AND category_name LIKE 'D3V %'
UNION ALL
SELECT 'product/service', product_service_name, status
FROM public.product_services WHERE organization_id = 'h2h001' AND product_service_name LIKE 'D3V %'
ORDER BY 1, 2;

COMMIT;
\echo '=== DONE: 3 D3V test categories and 3 D3V test products/services saved for h2h001 ==='
