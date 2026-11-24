/**
 * One-time C4 tool: creates the FIRST COMPANY_ADMIN of an organization in the SCRATCH database
 * (ai_call_m1_scratch). Owner-approved design P4-A..P4-E. Run it only with the separate database
 * approval (B2), from the backend folder:
 *
 *   npm run provision:c4-admin
 *
 * The future administrator types the full name, email address and password (twice, hidden)
 * directly into the terminal. Never pass a password as an argument, an environment variable, or
 * through a pipe or a file: the tool refuses redirected input and output, and any argument other
 * than --organization-id and --confirm-database.
 *
 * It prints exactly one RESULT line and exits with 0 (created), 1 (refused), 2 (stopped) or
 * 3 (failed). The logic lives in src/modules/provisioning/company-admin.provisioning.ts; this file
 * only connects the real terminal, Argon2id hashing and database helper. It is the only file
 * allowed to use withOrganizationSetupTransaction (tests/unit/provisioning-import-boundary.test.ts).
 */
import { createTerminalPrompter, isInteractiveTerminal } from '../common/terminal-prompt.js';
import { getEnvironment } from '../config/environment.js';
import { closeDatabasePools, withOrganizationSetupTransaction } from '../database/connection.js';
import { hashPassword } from '../modules/auth/password.service.js';
import {
  describeOutcome,
  exitCodeOf,
  provisionFirstCompanyAdmin,
  type ProvisioningOutcome,
} from '../modules/provisioning/company-admin.provisioning.js';

async function run(): Promise<ProvisioningOutcome> {
  let databaseName: string;
  let isProduction: boolean;
  try {
    const environment = getEnvironment();
    databaseName = environment.database.name;
    isProduction = environment.isProduction;
  } catch {
    return { kind: 'stopped', reason: 'configuration' };
  }

  try {
    return await provisionFirstCompanyAdmin(process.argv.slice(2), {
      environment: { databaseName, isProduction },
      interactiveTerminal: isInteractiveTerminal(process.stdin, process.stdout),
      prompter: createTerminalPrompter(process.stdin, process.stdout),
      hashPassword,
      runSetupTransaction: withOrganizationSetupTransaction,
    });
  } catch {
    return { kind: 'failed' };
  }
}

const outcome = await run();
try {
  await closeDatabasePools();
} catch {
  // The outcome above stands; connection.ts already logged the failure as an error type only.
}
process.stdout.write(`${describeOutcome(outcome)}\n`);
process.exitCode = exitCodeOf(outcome);
