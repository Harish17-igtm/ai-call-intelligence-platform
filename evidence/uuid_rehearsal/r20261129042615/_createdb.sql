CREATE DATABASE ai_call_uuid_migration_test WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8';
REVOKE ALL ON DATABASE ai_call_uuid_migration_test FROM PUBLIC;
GRANT CONNECT ON DATABASE ai_call_uuid_migration_test TO m1s_app, m1s_auditor, m1s_tester, verifier_nb, verifier_inh;
