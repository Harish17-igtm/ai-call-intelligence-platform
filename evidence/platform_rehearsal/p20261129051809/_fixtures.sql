INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT NULL, role_id, v.n, v.e, 'FAKE-hash-not-a-real-credential', v.s FROM public.roles, (VALUES ('IT Super Admin','it.super@example.test','active'),('IT Suspended Super Admin','it.suspended@example.test','suspended')) v(n,e,s) WHERE role_code = 'SUPER_ADMIN';
INSERT INTO public.subscription_plans (plan_code, plan_name, status, max_employees, monthly_ai_analyses, retention_days) VALUES ('IT-FIXTURE', 'IT fixture plan', 'active', 20, 100, 60);
INSERT INTO public.organization_subscriptions (organization_id, plan_id, status, start_date, max_employees, monthly_ai_analyses, retention_days)
SELECT 'uuidtest_org_a', plan_id, 'active', current_date, 20, 100, 60 FROM public.subscription_plans WHERE plan_code = 'IT-FIXTURE';
