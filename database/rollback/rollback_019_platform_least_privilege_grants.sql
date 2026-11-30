-- ============================================================================
-- rollback_019_platform_least_privilege_grants.sql
-- Removes every grant 019 gave ai_call_platform and re-applies the ORIGINAL migration-012 platform grants (copied verbatim
-- from 012 lines 381-393 and 402-416). The broad grants are NOT recommended; use this only if the D10 platform module is
-- not deployed. ai_call_app is not touched.
-- Run with: psql -v ON_ERROR_STOP=1 --single-transaction -f <this file>
-- ============================================================================
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM ai_call_platform;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ai_call_platform;
GRANT USAGE ON SCHEMA public TO ai_call_platform;

GRANT SELECT, INSERT, UPDATE
    ON organizations, roles, permissions, subscription_plans,
       organization_subscriptions, users, departments, employees,
       call_categories, product_services,
       call_recordings, recording_metadata, notifications
    TO ai_call_platform;

GRANT SELECT, INSERT, DELETE ON role_permissions TO ai_call_platform;

-- Append-only logs.
GRANT SELECT, INSERT ON audit_logs, usage_logs TO ai_call_platform;

GRANT USAGE ON SEQUENCE
    audit_logs_audit_log_id_seq,
    call_categories_category_id_seq,
    call_recordings_recording_id_seq,
    departments_department_id_seq,
    employees_employee_id_seq,
    notifications_notification_id_seq,
    organization_subscriptions_subscription_id_seq,
    permissions_permission_id_seq,
    product_services_product_service_id_seq,
    roles_role_id_seq,
    subscription_plans_plan_id_seq,
    usage_logs_usage_log_id_seq,
    users_user_id_seq
TO ai_call_platform;
