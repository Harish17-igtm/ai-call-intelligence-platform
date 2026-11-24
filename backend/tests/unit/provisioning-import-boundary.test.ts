/**
 * Source-boundary regression test for the C4 organization setup helper (owner decision P4-D).
 *
 * Intended architecture:
 *   src/scripts/provision-company-admin.ts -> withOrganizationSetupTransaction() (src/database/connection.ts)
 *   -> private appPool, organization context only (nobody is signed in yet)
 *
 * The helper runs a transaction WITHOUT an authenticated user, for the one-time creation of the
 * first COMPANY_ADMIN. Only the provisioning entry script may use it; request handlers and
 * services must keep using withTenantTransaction with the authenticated tenant context.
 *
 * How: every TypeScript file under backend/src is parsed with the TypeScript compiler API
 * (already a dev dependency) and its syntax tree is searched. Comments and JSDoc are not part of
 * the syntax tree, so they never cause failures. Same technique as
 * tests/unit/account-lookup-import-boundary.test.ts.
 *
 * LIMITATION: this is a regression test against ACCIDENTAL architectural violations, not a
 * runtime security boundary. Deliberately obfuscated or dynamically constructed access is not
 * detectable this way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FUNCTION_NAME = 'withOrganizationSetupTransaction';

/** backend/ resolved from this file's own location, independent of the working directory. */
const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_ROOT = path.join(BACKEND_ROOT, 'src');

/** Repository-relative (backend/) paths, always with forward slashes. */
const DEFINING_FILE = 'src/database/connection.ts';
const CONSUMER_FILE = 'src/scripts/provision-company-admin.ts';
const ALLOWED_FILES: ReadonlySet<string> = new Set([DEFINING_FILE, CONSUMER_FILE]);

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', 'dist']);

const toRelative = (absolute: string): string => path.relative(BACKEND_ROOT, absolute).split(path.sep).join('/');

function listSourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name)) {
        files.push(...listSourceFiles(absolute));
      }
    } else if (entry.isFile()) {
      if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
        files.push(absolute);
      }
    } else {
      throw new Error(`Unexpected non-regular entry in backend/src: ${toRelative(absolute)}`);
    }
  }
  return files;
}

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly kind: string;
  readonly text: string;
}

/** True when a module specifier written in `file` refers to src/database/connection(.js|.ts). */
function refersToConnectionModule(file: string, specifier: string): boolean {
  if (!specifier.startsWith('.')) {
    return false;
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return resolved.replace(/\.(js|ts|mjs|mts|cjs|cts)$/, '') === DEFINING_FILE.replace(/\.ts$/, '');
}

/** Every identifier or string literal naming the function, and wholesale re-exports of connection.ts. */
function findReferences(file: string, sourceText: string): Finding[] {
  const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const findings: Finding[] = [];

  const record = (node: ts.Node, kind: string): void => {
    const start = node.getStart(source);
    const { line, character } = source.getLineAndCharacterOfPosition(start);
    const statementText = node.getText(source).split('\n')[0] ?? '';
    findings.push({ file, line: line + 1, column: character + 1, kind, text: statementText.slice(0, 120) });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === FUNCTION_NAME) {
      const parent = node.parent;
      let kind = 'reference';
      if (ts.isImportSpecifier(parent)) kind = 'named import';
      else if (ts.isExportSpecifier(parent)) kind = 're-export';
      else if (ts.isPropertyAccessExpression(parent)) kind = 'property access';
      else if (ts.isBindingElement(parent)) kind = 'destructuring';
      else if (ts.isFunctionDeclaration(parent)) kind = 'declaration';
      record(node, kind);
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)) &&
      node.text.includes(FUNCTION_NAME)
    ) {
      record(node, 'string literal');
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      refersToConnectionModule(file, node.moduleSpecifier.text) &&
      (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause))
    ) {
      record(node, 'wholesale re-export of connection module');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

const describeFinding = (finding: Finding): string =>
  `${finding.file}:${finding.line}:${finding.column} [${finding.kind}] ${finding.text}`;

describe('withOrganizationSetupTransaction import boundary (backend/src)', () => {
  const sourceFiles = listSourceFiles(SOURCE_ROOT);
  const relativeFiles = sourceFiles.map(toRelative);

  it('discovers the backend source tree, including both allowed files', () => {
    expect(relativeFiles).toContain(DEFINING_FILE);
    expect(relativeFiles).toContain(CONSUMER_FILE);
    expect(relativeFiles.every((file) => file.startsWith('src/'))).toBe(true);
  });

  it('no source file other than connection.ts and the provisioning script references the helper', () => {
    const violations = sourceFiles
      .filter((absolute) => !ALLOWED_FILES.has(toRelative(absolute)))
      .flatMap((absolute) => findReferences(toRelative(absolute), fs.readFileSync(absolute, 'utf8')));
    expect(
      violations.map(describeFinding),
      `Only ${CONSUMER_FILE} may use ${FUNCTION_NAME}; request code must use withTenantTransaction.`,
    ).toEqual([]);
  });

  it('connection.ts declares the helper', () => {
    const findings = findReferences(DEFINING_FILE, fs.readFileSync(path.join(BACKEND_ROOT, DEFINING_FILE), 'utf8'));
    expect(findings.some((finding) => finding.kind === 'declaration')).toBe(true);
  });

  it('the provisioning script is the consumer and imports the helper directly from connection.ts', () => {
    const text = fs.readFileSync(path.join(BACKEND_ROOT, CONSUMER_FILE), 'utf8');
    const source = ts.createSourceFile(CONSUMER_FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const importsFromConnection = source.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        refersToConnectionModule(CONSUMER_FILE, statement.moduleSpecifier.text) &&
        statement.importClause?.namedBindings !== undefined &&
        ts.isNamedImports(statement.importClause.namedBindings) &&
        statement.importClause.namedBindings.elements.some(
          (element) => (element.propertyName ?? element.name).text === FUNCTION_NAME,
        ),
    );
    expect(importsFromConnection).toBe(true);
  });
});

describe('detector self-checks', () => {
  const OTHER = 'src/modules/other/other.service.ts';

  it.each([
    ['named import', `import { withOrganizationSetupTransaction } from '../../database/connection.js';`, 'named import'],
    ['aliased import', `import { withOrganizationSetupTransaction as setup } from '../../database/connection.js';`, 'named import'],
    [
      'namespace import + property access',
      `import * as db from '../../database/connection.js';\nawait db.withOrganizationSetupTransaction('x', f);`,
      'property access',
    ],
    ['export * re-export', `export * from '../../database/connection.js';`, 'wholesale re-export of connection module'],
    [
      'dynamic import + destructuring',
      `const { withOrganizationSetupTransaction: s } = await import('../../database/connection.js');`,
      'destructuring',
    ],
    ['computed property access', `db['withOrganizationSetupTransaction'];`, 'string literal'],
  ])('detects: %s', (_label, code, kind) => {
    expect(findReferences(OTHER, code).map((finding) => finding.kind)).toContain(kind);
  });

  it.each([
    ['a comment', '// withOrganizationSetupTransaction must not be used here\nconst a = 1;'],
    ['the tenant helper', `import { withTenantTransaction } from '../../database/connection.js';`],
  ])('ignores: %s', (_label, code) => {
    expect(findReferences(OTHER, code)).toEqual([]);
  });
});
