/**
 * Import boundary for object storage (Day 3, C9; Day 4, C14): only the storage connection
 * (src/config/storage.ts), the storage service (src/storage/s3.service.ts) and the playback link
 * signer (src/storage/signed-url.service.ts) may import the AWS SDK. Everything else must go
 * through them; each checks the organization of every key before any request. Reads the source
 * files only.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = join(import.meta.dirname, '..', '..', 'src');
const ALLOWED: ReadonlySet<string> = new Set(['config/storage.ts', 'storage/s3.service.ts', 'storage/signed-url.service.ts']);
const AWS_SDK_IMPORT = /from\s+['"]@aws-sdk\/|import\(\s*['"]@aws-sdk\/|require\(\s*['"]@aws-sdk\//;

const sourceFiles = (): string[] =>
  readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => relative(SOURCE_ROOT, join(SOURCE_ROOT, name)).split(sep).join('/'));

describe('AWS SDK import boundary', () => {
  it('finds the source files', () => {
    const files = sourceFiles();
    expect(files).toContain('storage/s3.service.ts');
    expect(files).toContain('modules/recordings/recordings.service.ts');
  });

  it('allows @aws-sdk imports only in the storage connection, the storage service and the link signer', () => {
    const importing = sourceFiles().filter((file) => AWS_SDK_IMPORT.test(readFileSync(join(SOURCE_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !ALLOWED.has(file))).toEqual([]);
    expect(importing.sort()).toEqual([...ALLOWED].sort());
  });
});
