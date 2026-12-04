import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noopLogger } from '@emdash/shared/logger';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startProjectAgentService,
  type ProjectAgentServiceHandle,
} from './create-project-agent-service';

let directory: string;
let databasePath: string;
const handles: ProjectAgentServiceHandle[] = [];

function start(liveProjectIds: string[]): ProjectAgentServiceHandle {
  const handle = startProjectAgentService({ databasePath, liveProjectIds, logger: noopLogger });
  handles.push(handle);
  return handle;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'emdash-project-agent-boot-'));
  databasePath = join(directory, 'project-agent.db');
});

afterEach(() => {
  while (handles.length > 0) handles.pop()?.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('startProjectAgentService', () => {
  it('keeps rules across a restart and gives each rule a fresh id', () => {
    const first = start(['p1']);
    const rules = first.service.listRules('p1');
    expect(rules).toHaveLength(3);
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(3);
    first.close();

    const second = start(['p1']);
    expect(second.service.listRules('p1')).toEqual(rules);
  });

  it('removes the rows of projects that no longer exist, once at startup', () => {
    const first = start(['p1', 'p2']);
    first.service.listRules('p1');
    first.service.listRules('p2');
    first.close();

    const second = start(['p2']);
    expect(second.service.teamView('p1').pendingProposals).toEqual([]);
    const reseeded = second.service.listRules('p1');
    const kept = second.service.listRules('p2');
    second.close();

    const third = start(['p1', 'p2']);
    expect(third.service.listRules('p1')).toEqual(reseeded);
    expect(third.service.listRules('p2')).toEqual(kept);
  });

  it('does not empty the store when the app database lists no projects', () => {
    const first = start(['p1']);
    const [rule] = first.service.listRules('p1');
    first.service.updateRule({ id: rule.id, revision: rule.revision, patch: { title: 'Mine' } });
    first.close();

    const second = start([]);
    expect(second.service.listRules('p1')[0]).toMatchObject({ id: rule.id, title: 'Mine' });
  });

  it('starts with an empty store, keeping the old file, when the store cannot be read', () => {
    writeFileSync(databasePath, 'this is not a database, and is long enough to be read as one');

    const handle = start(['p1']);

    // A fresh store: just the default rules.
    expect(handle.service.listRules('p1')).toHaveLength(3);
    expect(readdirSync(directory).some((name) => name.includes('.unreadable-'))).toBe(true);
  });

  it('close is idempotent', () => {
    const handle = start([]);
    handle.close();
    expect(() => handle.close()).not.toThrow();
  });
});
