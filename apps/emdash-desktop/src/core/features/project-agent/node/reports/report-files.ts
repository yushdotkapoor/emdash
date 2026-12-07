import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReportDoc } from './report-markdown';

/** The folder of one Project Agent's report files, under the folder of the slice's store. */
export function reportsDirectory(root: string, projectId: string, projectAgentId: string): string {
  return join(root, projectId, projectAgentId);
}

/**
 * Makes `directory` hold exactly `docs`: writes the files whose text changed and removes the
 * markdown files that no longer belong. Names come from `buildReports`, which only produces
 * plain file names.
 */
export function writeReports(directory: string, docs: readonly ReportDoc[]): void {
  if (docs.length === 0 && !existsSync(directory)) return;
  mkdirSync(directory, { recursive: true });
  const wanted = new Set(docs.map((doc) => doc.name));
  for (const entry of readdirSync(directory)) {
    if (entry.endsWith('.md') && !wanted.has(entry))
      rmSync(join(directory, entry), { force: true });
  }
  for (const doc of docs) {
    const file = join(directory, doc.name);
    if (existsSync(file) && readFileSync(file, 'utf8') === doc.markdown) continue;
    writeFileSync(file, doc.markdown, 'utf8');
  }
}
