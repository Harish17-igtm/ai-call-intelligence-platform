/**
 * Source-boundary regression test for the platform database primitives (design D10).
 *
 *   withPlatformTransaction             - arbitrary SQL on the platform pool WITHOUT an actor; only the platform authentication
 *                                         middleware (account re-check of a presented token) may use it.
 *   withPlatformActorTransaction        - arbitrary SQL under BYPASSRLS with a verified actor; only the platform repository may use it.
 *   platformActorFromVerifiedUserId     - the only way to mint a PlatformActorId; only the platform authentication middleware.
 *   PlatformActorId (type)              - may appear only where an actor id is passed along (middleware, platform module).
 *
 * Every TypeScript file under backend/src is parsed with the TypeScript compiler API and its syntax tree searched, so comments and
 * JSDoc never cause failures. A file that is ALLOWED must really use the name (otherwise the test would pass vacuously).
 * LIMITATION: a regression test against accidental architectural violations, not a runtime security boundary; deliberately
 * obfuscated or dynamically constructed access is not detectable this way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_ROOT = path.join(BACKEND_ROOT, 'src');
const toRelative = (absolute: string): string => path.relative(BACKEND_ROOT, absolute).split(path.sep).join('/');

const CONNECTION = 'src/database/connection.ts';
const MIDDLEWARE = 'src/middleware/platform-authentication.middleware.ts';
const REPOSITORY = 'src/modules/platform/platform.repository.ts';

/** name -> files that may mention it (the defining file is always allowed). */
const RULES: Readonly<Record<string, readonly string[]>> = {
  withPlatformTransaction: [CONNECTION, MIDDLEWARE],
  withPlatformActorTransaction: [CONNECTION, REPOSITORY],
  platformActorFromVerifiedUserId: [CONNECTION, MIDDLEWARE],
};
/** Files that must really use each name (no vacuous pass). */
const MUST_USE: Readonly<Record<string, readonly string[]>> = {
  withPlatformTransaction: [MIDDLEWARE],
  withPlatformActorTransaction: [REPOSITORY],
  platformActorFromVerifiedUserId: [MIDDLEWARE],
};
const ACTOR_TYPE = 'PlatformActorId';
const isActorTypeFileAllowed = (file: string): boolean =>
  file === CONNECTION || file === MIDDLEWARE || file.startsWith('src/modules/platform/');

function listSourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist') files.push(...listSourceFiles(absolute));
    } else if (entry.isFile() && /\.(ts|tsx|mts|cts)$/.test(entry.name)) {
      files.push(absolute);
    }
  }
  return files;
}

/** Every Identifier node text in the file (declarations, imports, calls, property accesses). Comments are not nodes. */
function identifiersOf(absolute: string): Set<string> {
  const source = ts.createSourceFile(absolute, fs.readFileSync(absolute, 'utf8'), ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const files = listSourceFiles(SOURCE_ROOT).map((absolute) => ({ file: toRelative(absolute), ids: identifiersOf(absolute) }));

describe('platform database primitives: import boundary (D10)', () => {
  it('finds the source tree', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.file === CONNECTION)).toBe(true);
  });

  for (const [name, allowed] of Object.entries(RULES)) {
    it(`${name} is referenced only by: ${allowed.join(', ')}`, () => {
      const offenders = files.filter((f) => f.ids.has(name) && !allowed.includes(f.file)).map((f) => f.file);
      expect(offenders).toEqual([]);
    });
  }

  for (const [name, required] of Object.entries(MUST_USE)) {
    it(`${name} is really used by ${required.join(', ')} (the boundary test is not vacuous)`, () => {
      for (const file of required) {
        expect(files.find((f) => f.file === file)?.ids.has(name), `${file} should use ${name}`).toBe(true);
      }
    });
  }

  it('the PlatformActorId type appears only in the connection module, the platform middleware and src/modules/platform', () => {
    const offenders = files.filter((f) => f.ids.has(ACTOR_TYPE) && !isActorTypeFileAllowed(f.file)).map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it('only the platform repository and the middleware import from the connection module what the platform needs; the controller never imports a transaction helper', () => {
    const controller = files.find((f) => f.file === 'src/modules/platform/platform.controller.ts');
    expect(controller).toBeDefined();
    for (const name of Object.keys(RULES)) expect(controller?.ids.has(name)).toBe(false);
  });

  it('the tenant pool helpers are never used by the platform module and the platform helpers never by tenant modules', () => {
    const platformFiles = files.filter((f) => f.file.startsWith('src/modules/platform/'));
    for (const f of platformFiles) {
      expect(f.ids.has('withTenantTransaction'), f.file).toBe(false);
      expect(f.ids.has('withOrganizationSetupTransaction'), f.file).toBe(false);
    }
    const tenantModules = files.filter((f) => /^src\/modules\/(employees|recordings|dashboard|lookups|auth)\//.test(f.file));
    for (const f of tenantModules) for (const name of Object.keys(RULES)) expect(f.ids.has(name), `${f.file} uses ${name}`).toBe(false);
  });
});
