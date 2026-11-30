// cases.mjs - the negative-test matrix as DATA. EXPECTED results below are derived from the migrations and the script logic;
// OBSERVED results come only from the harness run. A case passes only if every check id matches (never just Z99).
import { BL, F, INFO, NA, P0 } from './lib.mjs';

const range = (p, a, b) => Array.from({ length: b - a + 1 }, (_, i) => p + String(a + i).padStart(2, '0'));

export const CONTROL_A = Object.fromEntries([...range('C', 0, 25).map((id) => [id, P0]), ['C26', INFO], ['C27', INFO], ['Z00', INFO]]);
const B_IDS = ['I01', 'I02', 'I03', 'D00', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D11',
  ...range('D', 12, 17), ...range('D', 20, 28), ...range('D', 30, 35), 'D40', 'D41', 'D42'];
export const CONTROL_B_FINAL = { ...Object.fromEntries(B_IDS.map((id) => [id, P0])), D10: INFO, D43: INFO };
export const CONTROL_B_DATAONLY = { ...CONTROL_B_FINAL, D02: NA, D03: NA, D04: NA };
export const CONTROL_A_CLONE = { ...CONTROL_A, C19: NA, C24: NA, C25: NA, C26: NA, C27: NA };

// every data check that is gated by D01 (visibility)
export const GATED = ['D05', 'D06', 'D07', 'D08', 'D09', 'D11', ...range('D', 12, 17), ...range('D', 20, 28), ...range('D', 30, 35), 'D41'];
const blocked = (ids) => Object.fromEntries(ids.map((id) => [id, BL]));

const ZERO64 = '0'.repeat(64);
const SEQ_GRANT = `DO $g$ BEGIN EXECUTE format('GRANT SELECT ON SEQUENCE %s TO %s', pg_get_serial_sequence('public.employees','legacy_employee_id'), 'ROLE_X'); END $g$;`;
const grantsTo = (role) => `GRANT USAGE ON SCHEMA public TO ${role};
GRANT SELECT ON public.employees, public.call_recordings, public.organizations, public.users, public.departments TO ${role};
${SEQ_GRANT.replace('ROLE_X', role)}`;

const A_A004 = `organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-004'`;
const REC1 = `storage_bucket = 'uuid-test-bucket' AND storage_key = 'uuidtest_org_a/UT-A-001/1.mp3'`;

export const cases = [];
const add = (c) => cases.push({ template: 'baseline', A: { overrides: {} }, B: { overrides: {} }, ...c });

// ---- controls ---------------------------------------------------------------------------------------------------------
add({ id: '0', desc: 'control on a fresh copy of the baseline' });
add({ id: '0b', desc: 'control, data-only stage (pre-data + data restored, no post-data)', template: 'dataonly_tpl', A: null,
  B: { stage: 'data-only', control: 'dataonly', overrides: {} } });
add({ id: '0c', desc: 'control on a clone restored in three sections from a dump of the baseline', kind: 'clone' });

// ---- FK / uniqueness bound cases (exact constraints removed, exact triggers disabled; copy is single-use) ----------------
add({ id: '1a', desc: 'duplicate employee UUID, different organizations (violates employees_pkey only)', srcCounts: 'post',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
INSERT INTO public.employees (organization_id, employee_code, full_name, employee_id)
SELECT 'uuidtest_org_b', 'UT-DUP-1', 'Dup', employee_id FROM public.employees WHERE ${A_A004};`],
  // observed in run 2: the two recordings of the duplicated employee also resolve to an employee of ANOTHER organization -> D32 = 2 (expectation corrected)
  A: { overrides: { C07: F(1), C13: F(1) } }, B: { overrides: { D14: F(1), D32: F(2) } } });
add({ id: '1b', desc: 'duplicate employee UUID, same organization (violates employees_pkey and uq_employees_id_org)', srcCounts: 'post',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_id_org;
ALTER TABLE public.employees DROP CONSTRAINT employees_pkey;
INSERT INTO public.employees (organization_id, employee_code, full_name, employee_id)
SELECT 'uuidtest_org_a', 'UT-DUP-2', 'Dup', employee_id FROM public.employees WHERE ${A_A004};`],
  A: { overrides: { C07: F(4), C13: F(2) } }, B: { overrides: { D14: F(1), D16: F(1) } } });
add({ id: '2a', desc: 'duplicate legacy id, different organizations (violates uq_employees_legacy_employee_id only)', srcCounts: 'post',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_employee_id;
INSERT INTO public.employees (organization_id, employee_code, full_name, legacy_employee_id) OVERRIDING SYSTEM VALUE
SELECT 'uuidtest_org_b', 'UT-DUP-3', 'Dup', legacy_employee_id FROM public.employees WHERE ${A_A004};`],
  // same reasoning for the legacy id: D33 = 2 (expectation corrected after observing run 2)
  A: { overrides: { C07: F(1), C13: F(1) } }, B: { overrides: { D15: F(1), D33: F(2) } } });
add({ id: '2b', desc: 'duplicate legacy id, same organization (violates both legacy uniques)', srcCounts: 'post',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_id_org;
ALTER TABLE public.employees DROP CONSTRAINT uq_employees_legacy_employee_id;
INSERT INTO public.employees (organization_id, employee_code, full_name, legacy_employee_id) OVERRIDING SYSTEM VALUE
SELECT 'uuidtest_org_a', 'UT-DUP-4', 'Dup', legacy_employee_id FROM public.employees WHERE ${A_A004};`],
  A: { overrides: { C07: F(4), C13: F(2) } }, B: { overrides: { D15: F(1), D16: F(1) } } });
add({ id: '3', desc: 'manager UUID points at no employee',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET manager_employee_id = gen_random_uuid() WHERE ${A_A004};`],
  A: { overrides: { C07: F(1), C20: F(1) } }, B: { overrides: { D21: F(1), D28: F(1) } } });
add({ id: '4', desc: 'legacy manager id points at no employee',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET legacy_manager_employee_id = 999999 WHERE ${A_A004};`],
  A: { overrides: { C07: F(1), C20: F(1) } }, B: { overrides: { D22: F(1), D28: F(1) } } });
add({ id: '5', desc: 'UUID and legacy manager are different employees of the same organization (no constraint removed)',
  inject: [`ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET
  manager_employee_id = (SELECT employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-001'),
  legacy_manager_employee_id = (SELECT legacy_employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-002')
 WHERE organization_id = 'uuidtest_org_a' AND employee_code = 'UT-A-007';`],
  A: { overrides: { C20: F(1) } }, B: { overrides: { D25: F(1), D28: F(1) } } });
add({ id: '6', desc: 'manager in another organization (both ids consistent)',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.employees DROP CONSTRAINT fk_employees_legacy_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees x SET manager_employee_id = m.employee_id, legacy_manager_employee_id = m.legacy_employee_id
  FROM public.employees m WHERE x.organization_id = 'uuidtest_org_a' AND x.employee_code = 'UT-A-004'
   AND m.organization_id = 'uuidtest_org_b' AND m.employee_code = 'UT-B-001';`],
  A: { overrides: { C07: F(2), C20: F(1) } }, B: { overrides: { D23: F(1), D24: F(1), D28: F(1) } } });
add({ id: '6a', desc: 'only the manager UUID crosses organizations',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_manager_same_org;
ALTER TABLE public.employees DISABLE TRIGGER trg_employees_sync_manager_link;
UPDATE public.employees SET manager_employee_id = (SELECT employee_id FROM public.employees WHERE organization_id = 'uuidtest_org_b' AND employee_code = 'UT-B-001')
 WHERE ${A_A004};`],
  A: { overrides: { C07: F(1), C20: F(1) } }, B: { overrides: { D23: F(1), D25: F(1), D28: F(1) } } });
add({ id: '7', desc: 'employee is their own manager (FKs satisfied; only the two self-manager CHECKs block it)',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT chk_employees_not_own_manager, DROP CONSTRAINT chk_employees_not_own_legacy_manager;
UPDATE public.employees SET manager_employee_id = employee_id WHERE ${A_A004};`],
  A: { overrides: { C08: F(2) } }, B: { overrides: { D26: F(1), D27: F(1) } } });
add({ id: '8', desc: 'recording employee UUID points at no employee',
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_sync_employee_link;
UPDATE public.call_recordings SET employee_id = gen_random_uuid() WHERE ${REC1};`],
  A: { overrides: { C07: F(1), C20: F(1) } }, B: { overrides: { D30: F(1), D35: F(1) } } });
add({ id: '9', desc: 'recording legacy employee id points at no employee',
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_sync_employee_link;
UPDATE public.call_recordings SET legacy_employee_id = 999999 WHERE ${REC1};`],
  A: { overrides: { C07: F(1), C20: F(1) } }, B: { overrides: { D31: F(1), D35: F(1) } } });
add({ id: '10', desc: 'recording references an employee of another organization (both ids consistent)',
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DISABLE TRIGGER trg_call_recordings_sync_employee_link;
UPDATE public.call_recordings r SET employee_id = e.employee_id, legacy_employee_id = e.legacy_employee_id
  FROM public.employees e WHERE e.organization_id = 'uuidtest_org_b' AND e.employee_code = 'UT-B-001' AND r.${REC1.replace(/ AND /, ' AND r.')};`],
  A: { overrides: { C07: F(2), C20: F(1) } }, B: { overrides: { D32: F(1), D33: F(1), D35: F(1) } } });
add({ id: '11', desc: 'employee organization does not exist', srcCounts: 'post',
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_organization;
INSERT INTO public.employees (organization_id, employee_code, full_name) VALUES ('uuidtest_org_ghost', 'UT-GHOST-1', 'Ghost');`],
  A: { overrides: { C07: F(1) } }, B: { overrides: { D08: F(1) } } });
add({ id: '12', desc: 'recording organization does not exist',
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_organization;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_legacy_employee_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_category_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_product_service_same_org;
ALTER TABLE public.call_recordings DROP CONSTRAINT fk_call_recordings_uploader_same_org;
UPDATE public.call_recordings SET organization_id = 'uuidtest_org_ghost' WHERE ${REC1};`],
  A: { overrides: { C07: F(6) } }, B: { overrides: { D09: F(1), D32: F(1), D33: F(1), D35: F(1) } } });

// ---- visibility / RLS-state cases (case 13 exact and unique) ------------------------------------------------------------
add({ id: '13', desc: 'RLS hides rows: run as the table owner under FORCE RLS (no bypass)', A: null,
  B: { user: 'm1s_migrator', overrides: { D01: F(1), ...blocked(GATED) } } });
add({ id: '14', desc: 'RLS disabled on employees, run as superuser', inject: [`ALTER TABLE public.employees DISABLE ROW LEVEL SECURITY;`],
  A: { overrides: { C02: F(1) } }, B: { overrides: { D01: F(1), D02: F(1), ...blocked(GATED) } } });
add({ id: '14b', desc: 'mixed RLS state at the data-only stage (employees enabled only)', template: 'dataonly_tpl', A: null,
  inject: [`ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;`],
  B: { stage: 'data-only', control: 'dataonly', overrides: { D01: F(1), ...blocked(GATED) } } });
add({ id: '15', desc: 'RLS enabled but FORCE RLS disabled on employees', inject: [`ALTER TABLE public.employees NO FORCE ROW LEVEL SECURITY;`],
  A: { overrides: { C03: F(1) } }, B: { overrides: { D01: F(1), D03: F(1), ...blocked(GATED) } } });
add({ id: '15b', desc: 'RLS enabled everywhere, FORCE missing on employees, data-only stage', template: 'dataonly_tpl', A: null,
  inject: [['employees', 'call_recordings', 'organizations', 'users', 'departments'].map((t) => `ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY; ALTER TABLE public.${t} FORCE ROW LEVEL SECURITY;`).join('\n')
    + '\nALTER TABLE public.employees NO FORCE ROW LEVEL SECURITY;'],
  B: { stage: 'data-only', control: 'dataonly', overrides: { D01: F(1), ...blocked(GATED) } } });
add({ id: '16', desc: 'identity without direct BYPASSRLS and not superuser (data-only stage, no RLS yet)', template: 'dataonly_tpl', A: null,
  inject: [grantsTo('verifier_nb')],
  B: { user: 'verifier_nb', stage: 'data-only', control: 'dataonly', overrides: { D01: F(1), ...blocked(GATED) } } });
add({ id: '16b', desc: 'identity that only inherits a BYPASSRLS role (membership is not a direct attribute)', template: 'dataonly_tpl', A: null,
  inject: [grantsTo('verifier_inh')],
  B: { user: 'verifier_inh', stage: 'data-only', control: 'dataonly', overrides: { D01: F(1), ...blocked(GATED) } } });

// ---- identity-field cases -----------------------------------------------------------------------------------------------
add({ id: '17', desc: 'clone_source missing', A: null, B: { omit: ['clone_source'], overrides: { I02: F(1) } } });
add({ id: '18', desc: 'dump_sha256 missing', A: null, B: { omit: ['dump_sha256'], overrides: { I03: F(1) } } });
add({ id: '18b-1', desc: 'dump_sha256 63 characters', A: null, B: { vars: { dump_sha256: '0'.repeat(63) }, overrides: { I03: F(1) } } });
add({ id: '18b-2', desc: 'dump_sha256 65 characters', A: null, B: { vars: { dump_sha256: '0'.repeat(65) }, overrides: { I03: F(1) } } });
add({ id: '18b-3', desc: 'dump_sha256 64 characters with a non-hex character', A: null, B: { vars: { dump_sha256: 'g' + '0'.repeat(63) }, overrides: { I03: F(1) } } });
add({ id: '19a', desc: 'invalid stage "Final"', A: null, B: { vars: { stage: 'Final' }, overrides: { I01: F(1) } } });
add({ id: '19b', desc: 'invalid stage "predata"', A: null, B: { vars: { stage: 'predata' }, overrides: { I01: F(1) } } });
add({ id: '19c', desc: 'empty stage', A: null, B: { vars: { stage: '' }, overrides: { I01: F(1) } } });
add({ id: '19d', desc: 'stage omitted', A: null, B: { omit: ['stage'], overrides: { I01: F(1) } } });

// ---- catalog cases ------------------------------------------------------------------------------------------------------
add({ id: '20', desc: 'required FK missing', B: null, inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_department_same_org;`],
  A: { overrides: { C07: F(1) } } });
add({ id: '21', desc: 'FK exists but NOT VALID', B: null,
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT fk_employees_department_same_org;
ALTER TABLE public.employees ADD CONSTRAINT fk_employees_department_same_org FOREIGN KEY (department_id, organization_id) REFERENCES public.departments (department_id, organization_id) ON DELETE RESTRICT NOT VALID;`],
  A: { overrides: { C07: F(1), C12: F(1) } } });
const REC_CHECKS = ['filename_not_empty', 'customer_ref_not_blank', 'outcome_not_blank', 'consent_version_not_empty', 'storage_provider', 'bucket_not_empty',
  'storage_key_is_key', 'mime_type_audio', 'file_extension', 'file_size_positive', 'sha256_format', 'duration_positive', 'upload_status',
  'recording_status', 'upload_lifecycle', 'upload_failure_reason', 'soft_delete'];
REC_CHECKS.forEach((n, i) => add({ id: `22-${String(i + 1).padStart(2, '0')}`, desc: `recording CHECK ${n} replaced by CHECK (true)`, B: null,
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_${n};
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_${n} CHECK (true);`], A: { overrides: { C09: F(1), C10: F(1) } } }));
['code_not_empty', 'name_not_empty', 'designation_not_blank', 'status'].forEach((n, i) => add({ id: `22b-0${i + 1}`, desc: `employees CHECK ${n} replaced by CHECK (true)`, B: null,
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT chk_employees_${n};
ALTER TABLE public.employees ADD CONSTRAINT chk_employees_${n} CHECK (true);`], A: { overrides: { C09: F(1), C10: F(1) } } }));
['chk_employees_not_own_manager', 'chk_employees_not_own_legacy_manager'].forEach((n, i) => add({ id: `22c-0${i + 1}`, desc: `self-manager CHECK ${n} weakened`, B: null,
  inject: [`ALTER TABLE public.employees DROP CONSTRAINT ${n};
ALTER TABLE public.employees ADD CONSTRAINT ${n} CHECK (true);`], A: { overrides: { C08: F(1) } } }));
add({ id: '22d', desc: 'CHECK weakened but every required token kept (OR true): only the golden hash catches it', B: null,
  inject: [`ALTER TABLE public.call_recordings DROP CONSTRAINT chk_call_recordings_filename_not_empty;
ALTER TABLE public.call_recordings ADD CONSTRAINT chk_call_recordings_filename_not_empty CHECK (LENGTH(TRIM(original_filename)) > 0 OR true);`],
  A: { overrides: { C10: F(1) } } });
[['employees', 'trg_employees_set_updated_at'], ['call_recordings', 'trg_call_recordings_set_updated_at'], ['employees', 'trg_employees_protect_uuid'],
  ['employees', 'trg_employees_sync_manager_link'], ['call_recordings', 'trg_call_recordings_sync_employee_link']].forEach(([t, n], i) =>
  add({ id: `23-0${i + 1}`, desc: `trigger ${n} dropped`, B: null, inject: [`DROP TRIGGER ${n} ON public.${t};`], A: { overrides: { C20: F(1) } } }));
add({ id: '24a', desc: 'trg_employees_protect_uuid recreated without its WHEN', B: null,
  inject: [`DROP TRIGGER trg_employees_protect_uuid ON public.employees;
CREATE TRIGGER trg_employees_protect_uuid BEFORE UPDATE OF employee_id ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employees_protect_uuid();`],
  A: { overrides: { C20: F(1) } } });
add({ id: '24b', desc: 'unexpected extra trigger on employees', B: null,
  inject: [`CREATE TRIGGER trg_extra BEFORE UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();`],
  A: { overrides: { C21: F(1) } } });
add({ id: '24c', desc: 'trg_employees_protect_uuid with wrong UPDATE OF columns', B: null,
  inject: [`DROP TRIGGER trg_employees_protect_uuid ON public.employees;
CREATE TRIGGER trg_employees_protect_uuid BEFORE UPDATE OF employee_id, manager_employee_id ON public.employees FOR EACH ROW WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id) EXECUTE FUNCTION public.employees_protect_uuid();`],
  A: { overrides: { C20: F(1) } } });

// ---- case 25: failed concurrent unique index (two stages; SQLSTATE 23505 only from the index build) ---------------------
add({ id: '25', desc: 'invalid index left by a failed CREATE UNIQUE INDEX CONCURRENTLY', srcCounts: 'post',
  inject: [`DROP INDEX public.uq_employees_org_code;
INSERT INTO public.employees (organization_id, employee_code, full_name)
SELECT organization_id, employee_code, 'Dup code' FROM public.employees WHERE ${A_A004};`,
  { sql: `CREATE UNIQUE INDEX CONCURRENTLY uq_employees_org_code ON public.employees (organization_id, lower(employee_code));`,
    expectedExit: 3, stderr: ['could not create unique index', '23505'], verbose: true }],
  A: { overrides: { C13: F(1), C15: F(1) } } });

// ---- sequence cases -----------------------------------------------------------------------------------------------------
add({ id: '26', desc: 'identity sequence restarted at 1 (would duplicate legacy ids)', inject: [`ALTER TABLE public.employees ALTER COLUMN legacy_employee_id RESTART WITH 1;`],
  B: { overrides: { D41: F(1) } } });
add({ id: '26b', desc: 'identity sequence set to CYCLE', inject: [`ALTER TABLE public.employees ALTER COLUMN legacy_employee_id SET CYCLE;`],
  A: { overrides: { C18: F(1) } }, B: { overrides: { D40: F(1) } } });

// ---- case 27: empty data (TRUNCATE closure: employees <- employees, call_recordings; call_recordings <- recording_metadata) ---
add({ id: '27', desc: 'clone contains no employee or recording data', srcCounts: 'baseline',
  inject: [`TRUNCATE public.employees, public.call_recordings, public.recording_metadata;`],
  B: { overrides: { ...blocked(['D05', 'D06', 'D08', 'D09', 'D12', 'D13', ...range('D', 14, 17), ...range('D', 20, 28), ...range('D', 30, 35), 'D41']), D11: F(2) } } });
add({ id: '28', desc: 'source/clone count parity fails (wrong employee count supplied)', A: null, srcCounts: 'employees+1', B: { overrides: { D11: F(1) } } });

// ---- ACL cases ----------------------------------------------------------------------------------------------------------
['employees_protect_uuid', 'employees_sync_manager_link', 'call_recordings_sync_employee_link'].forEach((f, i) =>
  add({ id: `29-0${i + 1}`, desc: `direct EXECUTE granted on ${f}()`, B: null, inject: [`GRANT EXECUTE ON FUNCTION public.${f}() TO ai_call_app;`], A: { overrides: { C24: F(1) } } }));
add({ id: '29b', desc: 'PUBLIC EXECUTE granted on a sync function', B: null, inject: [`GRANT EXECUTE ON FUNCTION public.employees_protect_uuid() TO PUBLIC;`], A: { overrides: { C24: F(1) } } });
add({ id: '29c', desc: 'set_updated_at ACL altered', B: null, inject: [`REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;`], A: { overrides: { C25: F(1) } } });

// ---- case 30: identity dependency on the wrong column --------------------------------------------------------------------
add({ id: '30', desc: 'identity sequence attached to an unintended column',
  inject: [`TRUNCATE public.employees, public.call_recordings, public.recording_metadata;
ALTER TABLE public.employees ALTER COLUMN legacy_employee_id DROP IDENTITY;
ALTER TABLE public.employees ALTER COLUMN legacy_manager_employee_id SET NOT NULL;
ALTER TABLE public.employees ALTER COLUMN legacy_manager_employee_id ADD GENERATED ALWAYS AS IDENTITY;`],
  A: { overrides: { C16: F(2), C18: F(2), C19: { status: 'FAIL', failing_min: 1 } } },
  B: { idSet: ['D00', 'Z99'], overrides: { D00: F(1) } }, srcCounts: 'post' });

// ---- function body / hash-input cases -----------------------------------------------------------------------------------
add({ id: '31', desc: 'trigger function body replaced', B: null,
  inject: [`CREATE OR REPLACE FUNCTION public.employees_protect_uuid() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$ BEGIN RETURN NEW; END $fn$;`],
  A: { overrides: { C23: F(1) } } });
add({ id: '32', desc: 'function-body hashes not supplied', B: null, A: { omitMd5: true, overrides: { C23: BL } } });
add({ id: '33', desc: 'golden CHECK hashes not supplied', B: null, A: { omit: ['golden_chk'], overrides: { C10: BL } } });

// ---- golden parser cases G01-G14 ----------------------------------------------------------------------------------------
const goldenCases = [
  ['G01', 'golden_chk omitted', { omit: ['golden_chk'] }, BL],
  ['G02', 'golden_chk empty string', { golden: () => '' }, F(22)],
  ['G03', 'one entry removed (20)', { golden: (e) => e.slice(1).join(';') }, F(2)],
  ['G04', 'extra valid-shape entry with an unexpected name (22)', { golden: (e) => [...e, 'chk_extra_unexpected=' + 'a'.repeat(32)].join(';') }, F(2)],
  ['G05', 'one entry duplicated, same hash (22)', { golden: (e) => [...e, e[0]].join(';') }, F(2)],
  ['G06', 'one entry duplicated with a different hash (22)', { golden: (e) => [...e, e[0].split('=')[0] + '=' + 'b'.repeat(32)].join(';') }, F(3)],
  ['G07', 'trailing semicolon', { golden: (e) => e.join(';') + ';' }, F(2)],
  ['G08', 'empty segment in the middle', { golden: (e) => [...e.slice(0, 5), '', ...e.slice(5)].join(';') }, F(2)],
  ['G09', 'leading space in a name', { golden: (e) => [' ' + e[0], ...e.slice(1)].join(';') }, F(2)],
  ['G10', 'uppercase hash', { golden: (e) => [e[0].split('=')[0] + '=' + e[0].split('=')[1].toUpperCase(), ...e.slice(1)].join(';') }, F(2)],
  ['G11', '31-character hash', { golden: (e) => [e[0].split('=')[0] + '=' + e[0].split('=')[1].slice(0, 31), ...e.slice(1)].join(';') }, F(2)],
  ['G12', 'extra "=" component', { golden: (e) => [e[0] + '=extra', ...e.slice(1)].join(';') }, F(2)],
  ['G13', 'empty name', { golden: (e) => ['=' + e[0].split('=')[1], ...e.slice(1)].join(';') }, F(2)],
  ['G14', 'valid shape, wrong md5', { golden: (e) => [e[0].split('=')[0] + '=' + 'c'.repeat(32), ...e.slice(1)].join(';') }, F(1)],
];
for (const [id, desc, a, ov] of goldenCases) add({ id, desc: 'golden parser: ' + desc, B: null, A: { ...a, overrides: { C10: ov } } });

// ---- case 34: restore failure (validator must REJECT) -----------------------------------------------------------------------
add({ id: '34a', desc: 'post-data restore collides with a pre-created index name', kind: 'restore-fail', mode: 'conflict' });
add({ id: '34b', desc: 'post-data restore run twice on the same target (every object already exists)', kind: 'restore-fail', mode: 'twice' });

export { ZERO64 };
