import { afterEach, expect, it, vi } from 'vitest';
import { teamDirectory } from '../api/browser/team-directory';
import { makeAgent, makeWorker, PROJECT_ID } from '../api/browser/testing/fixtures';
import { projectAgentTeamSwitch } from './team-switch';

afterEach(() => vi.restoreAllMocks());

it('counts only the workers that can move to the other provider', () => {
  const workers = ['claude', 'codex', 'pi'].map((provider, index) =>
    makeWorker({ id: `w${index}`, provider, status: 'running' })
  );
  const agent = { ...makeAgent(), workers };
  vi.spyOn(teamDirectory, 'membership').mockReturnValue({ agent, worker: null } as never);
  const target = { projectId: PROJECT_ID, taskId: 't', conversationId: 'c', toProvider: 'codex' };
  expect(projectAgentTeamSwitch(target)?.count).toBe(1);
});
