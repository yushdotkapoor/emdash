import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { writeReports } from './report-files';
import type { ReportDoc } from './report-markdown';

const doc = (name: string, markdown: string): ReportDoc => ({
  name,
  title: name,
  planItemId: null,
  workerId: 'w',
  reportCount: 1,
  markdown,
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pa-reports-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('writes the files, removes the ones that no longer belong and leaves other files alone', () => {
  const dir = join(root, 'project', 'agent');
  writeReports(dir, [doc('a.md', '# A\n'), doc('b.md', '# B\n')]);
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  writeReports(dir, [doc('a.md', '# A2\n')]);
  expect(readdirSync(dir).sort()).toEqual(['a.md', 'notes.txt']);
  expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('# A2\n');
});

it('does not rewrite a file whose text is unchanged, and makes no folder for nothing', () => {
  const dir = join(root, 'agent');
  writeReports(dir, []);
  expect(readdirSync(root)).toEqual([]);
  writeReports(dir, [doc('a.md', '# A\n')]);
  const before = statSync(join(dir, 'a.md')).mtimeMs;
  writeReports(dir, [doc('a.md', '# A\n')]);
  expect(statSync(join(dir, 'a.md')).mtimeMs).toBe(before);
});
