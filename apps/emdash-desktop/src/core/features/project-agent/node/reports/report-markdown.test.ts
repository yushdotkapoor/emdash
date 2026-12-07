import { describe, expect, it } from 'vitest';
import type { Finding, PlanItem, Worker } from '@core/primitives/project-agent/api/types';
import { buildReports } from './report-markdown';

const worker = (id: string, title: string): Worker =>
  ({ id, title, role: 'investigator', tier: 'light', createdAt: 1 }) as Worker;

const item = (id: string, title: string, workerIds: string[], position: number): PlanItem => ({
  id,
  projectAgentId: 'agent',
  title,
  detail: 'Find out why.',
  status: 'in-progress',
  position,
  workerIds,
  note: 'Half way.',
  createdAt: 1,
  updatedAt: 2,
});

const finding = (id: string, workerId: string, summary: string): Finding => ({
  id,
  workerId,
  summary,
  outcome: 'done',
  evidence: [{ claim: 'It sleeps 50ms', source: 'src/retry.test.ts:41' }],
  openQuestions: ['Make the timeout configurable?'],
  artifacts: { branch: 'fix/retry', commits: ['abc123'] },
  source: 'reported',
  createdAt: Date.UTC(2026, 11, 6, 17, 54),
});

describe('buildReports', () => {
  it('writes one file per task item, with a section per report of its workers', () => {
    const docs = buildReports({
      plan: [item('item-aaaaaaaa1', 'Fix the Flaky test!', ['w1', 'w2'], 0)],
      workers: [worker('w1', 'Investigate'), worker('w2', 'Second look')],
      findings: new Map([
        ['w1', [finding('f1', 'w1', 'The test is **flaky**.')]],
        ['w2', [finding('f2', 'w2', 'Confirmed.')]],
      ]),
    });
    expect(docs).toHaveLength(1);
    const [doc] = docs;
    expect(doc).toMatchObject({
      name: 'task-fix-the-flaky-test-item-aaa.md',
      title: 'Fix the Flaky test!',
      planItemId: 'item-aaaaaaaa1',
      workerId: null,
      reportCount: 2,
    });
    expect(doc?.markdown).toContain('# Fix the Flaky test!');
    expect(doc?.markdown).toContain('**Status:** In progress');
    expect(doc?.markdown).toContain('Find out why.');
    expect(doc?.markdown).toContain('## Investigate');
    expect(doc?.markdown).toContain('The test is **flaky**.');
    expect(doc?.markdown).toContain('- It sleeps 50ms (`src/retry.test.ts:41`)');
    expect(doc?.markdown).toContain('- Make the timeout configurable?');
    expect(doc?.markdown).toContain('Branch `fix/retry`');
    expect(doc?.markdown.indexOf('## Investigate')).toBeLessThan(
      doc?.markdown.indexOf('## Second look') ?? -1
    );
  });

  it('gives a worker outside every task item a file of its own, once it has reported', () => {
    const docs = buildReports({
      plan: [],
      workers: [worker('worker-1234567', 'What is the app'), worker('quiet', 'Nothing yet')],
      findings: new Map([['worker-1234567', [finding('f1', 'worker-1234567', 'An iPhone app.')]]]),
    });
    expect(docs.map((doc) => doc.name)).toEqual(['worker-what-is-the-app-worker-1.md']);
    expect(docs[0]).toMatchObject({ planItemId: null, workerId: 'worker-1234567', reportCount: 1 });
    expect(docs[0]?.markdown).toContain('## Report\n');
    expect(docs[0]?.markdown).toContain('### Evidence\n');
  });

  it('keeps a task item without reports as a file that says so', () => {
    const docs = buildReports({
      plan: [item('i1', 'Later', [], 0)],
      workers: [],
      findings: new Map(),
    });
    expect(docs[0]?.reportCount).toBe(0);
    expect(docs[0]?.markdown).toContain('No reports yet.');
  });

  it('cannot be steered out of its folder by a title', () => {
    const docs = buildReports({
      plan: [item('../../x', '../../etc/passwd', [], 0)],
      workers: [],
      findings: new Map(),
    });
    expect(docs[0]?.name).toMatch(/^task-[a-z0-9-]+\.md$/);
  });
});
