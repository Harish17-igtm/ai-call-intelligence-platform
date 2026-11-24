/**
 * Source-boundary regression test for the pre-login lookup operation (Phase 2.4, L-2 Option A).
 *
 * Intended architecture:
 *   src/modules/auth/account-lookup.service.ts -> queryLoginAccountRows() (src/database/connection.ts)
 *   -> private appPool
 *
 * queryLoginAccountRows() returns UNVALIDATED rows including password hashes. Only the account
 * lookup service may use it; every other backend source file must go through that service.
 *
 * How: every TypeScript file under backend/src is parsed with the TypeScript compiler API
 * (already a dev dependency) and its syntax tree is searched. Comments and JSDoc are not part
 * of the syntax tree, so they never cause failures.
 *
 * LIMITATION: this is a regression test against ACCIDENTAL architectural violations, not a
 * runtime security boundary. Deliberately obfuscated or dynamically constructed access
 * (for example a property name assembled from pieces at runtime) is not detectable this way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FUNCTION_NAME = 'queryLoginAccountRows';

/** backend/ resolved from this file's own location, independent of the working directory. */
const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_ROOT = path.join(BACKEND_ROOT, 'src');

/** Repository-relative (backend/) paths, always with forward slashes. */
const DEFINING_FILE = 'src/database/connection.ts';
const CONSUMER_FILE = 'src/modules/auth/account-lookup.service.ts';
const ALLOWED_FILES: ReadonlySet<string> = new Set([DEFINING_FILE, CONSUMER_FILE]);

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', 'dist']);

const toRelative = (absolute: string): string => path.relative(BACKEND_ROOT, absolute).split(path.sep).join('/');

// ---------------------------------------------------------------------------
// File discovery (errors are thrown, never swallowed)
// ---------------------------------------------------------------------------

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
      // Symbolic links and other entry types are not expected in src: fail loudly rather than skip.
      throw new Error(`Unexpected non-regular entry in backend/src: ${toRelative(absolute)}`);
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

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

/**
 * Finds every syntactic use of the function name in one source text:
 * - any identifier named queryLoginAccountRows (named and aliased imports, namespace property
 *   access, destructuring of dynamic imports, re-exports, declarations, plain references);
 * - any string or template literal containing the name (computed access such as
 *   module['queryLoginAccountRows'] or dynamic-import strings);
 * - wholesale re-exports of the connection module (`export * from` / `export * as`), which
 *   would expose the function without naming it.
 */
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

// ---------------------------------------------------------------------------
// The boundary check against the real source tree
// ---------------------------------------------------------------------------

describe('queryLoginAccountRows import boundary (backend/src)', () => {
  const sourceFiles = listSourceFiles(SOURCE_ROOT);
  const relativeFiles = sourceFiles.map(toRelative);

  it('discovers the backend source tree, including both allowed files', () => {
    expect(fs.statSync(SOURCE_ROOT).isDirectory()).toBe(true);
    expect(sourceFiles.length).toBeGreaterThan(2);
    expect(relativeFiles).toContain(DEFINING_FILE);
    expect(relativeFiles).toContain(CONSUMER_FILE);
    expect(relativeFiles.every((file) => file.startsWith('src/'))).toBe(true);
  });

  it('no source file other than connection.ts and account-lookup.service.ts references the function', () => {
    const violations = sourceFiles
      .filter((absolute) => !ALLOWED_FILES.has(toRelative(absolute)))
      .flatMap((absolute) => findReferences(toRelative(absolute), fs.readFileSync(absolute, 'utf8')));
    expect(
      violations.map(describeFinding),
      `Only ${CONSUMER_FILE} may use ${FUNCTION_NAME}; use the account lookup service instead.`,
    ).toEqual([]);
  });

  it('connection.ts declares the function', () => {
    const findings = findReferences(DEFINING_FILE, fs.readFileSync(path.join(BACKEND_ROOT, DEFINING_FILE), 'utf8'));
    expect(findings.some((finding) => finding.kind === 'declaration')).toBe(true);
  });

  it('account-lookup.service.ts is the consumer and imports it directly from connection.ts', () => {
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
    const calls = findReferences(CONSUMER_FILE, text).filter((finding) => finding.kind === 'reference');
    expect(calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Detector self-checks on in-memory fixtures (no files are written)
// ---------------------------------------------------------------------------

describe('detector self-checks', () => {
  const OTHER = 'src/modules/other/other.service.ts';

  const mustDetect: [string, string, string][] = [
    ['named import', `import { queryLoginAccountRows } from '../../database/connection.js';`, 'named import'],
    ['aliased import', `import { queryLoginAccountRows as lookup } from '../../database/connection.js';`, 'named import'],
    [
      'namespace import + property access',
      `import * as db from '../../database/connection.js';\nawait db.queryLoginAccountRows('a', null);`,
      'property access',
    ],
    ['named re-export', `export { queryLoginAccountRows } from '../../database/connection.js';`, 're-export'],
    ['aliased re-export', `export { queryLoginAccountRows as q } from '../../database/connection.js';`, 're-export'],
    ['export * re-export', `export * from '../../database/connection.js';`, 'wholesale re-export of connection module'],
    ['export * as re-export', `export * as db from '../../database/connection.js';`, 'wholesale re-export of connection module'],
    [
      'dynamic import + property access',
      `const rows = await (await import('../../database/connection.js')).queryLoginAccountRows('a', null);`,
      'property access',
    ],
    [
      'dynamic import + destructuring',
      `const { queryLoginAccountRows: q } = await import('../../database/connection.js');`,
      'destructuring',
    ],
    ['computed property access', `import * as db from '../../database/connection.js';\ndb['queryLoginAccountRows'];`, 'string literal'],
    ['template-literal access', 'db[`queryLoginAccountRows`];', 'string literal'],
    ['plain reference', 'const f = queryLoginAccountRows;', 'reference'],
  ];

  for (const [label, code, kind] of mustDetect) {
    it(`detects: ${label}`, () => {
      const findings = findReferences(OTHER, code);
      expect(findings.map((finding) => finding.kind)).toContain(kind);
      expect(findings.every((finding) => finding.file === OTHER && finding.line >= 1)).toBe(true);
    });
  }

  const mustIgnore: [string, string][] = [
    ['line comment', '// queryLoginAccountRows must not be used here\nconst a = 1;'],
    ['block comment', '/* queryLoginAccountRows */ const a = 1;'],
    ['JSDoc', '/**\n * Do not call queryLoginAccountRows; use findLoginAccounts.\n */\nexport function f(): void {}'],
    ['allowed service usage', `import { findLoginAccounts } from '../auth/account-lookup.service.js';\nawait findLoginAccounts({ loginIdentifier: 'x' });`],
    ['other connection exports', `import { withTenantTransaction, closeDatabasePools } from '../../database/connection.js';`],
    ['re-export of other names', `export { withTenantTransaction } from '../../database/connection.js';`],
    ['export * from another module', `export * from './other.js';`],
    ['similar identifier', 'const queryLoginAccountRowsCount = 1;'],
  ];

  for (const [label, code] of mustIgnore) {
    it(`ignores: ${label}`, () => {
      expect(findReferences(OTHER, code)).toEqual([]);
    });
  }

  it('reports the violating file, line, column and offending text', () => {
    const [finding] = findReferences(OTHER, `const a = 1;\nimport { queryLoginAccountRows as x } from '../../database/connection.js';`);
    expect(finding).toBeDefined();
    expect(describeFinding(finding as Finding)).toBe(`${OTHER}:2:10 [named import] queryLoginAccountRows`);
  });
});
