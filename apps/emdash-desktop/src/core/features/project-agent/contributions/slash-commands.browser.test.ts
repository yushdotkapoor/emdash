import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localSlashCommands } from '@core/features/conversations/api/browser/local-slash-commands';
import { queryClient } from '@core/primitives/query/browser/query-client';
import {
  makeAgent,
  makeTeam,
  makeWorker,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';

const h = vi.hoisted(() => ({ openTeamPanel: vi.fn() }));

vi.mock('../api/browser/open-worker-chat', () => ({
  openTeamPanel: h.openTeamPanel,
  openAgentChat: vi.fn(),
}));

import { registerProjectAgentSlashCommands } from './slash-commands';

const worker = makeWorker({ id: 'w1', conversationId: 'conversation-w1', taskId: 'task-w1' });
const agent = makeAgent({ workers: [worker] });

const chat = (conversationId: string, projectId = PROJECT_ID) => ({
  conversationId,
  projectId,
  taskId: 'task',
  providerId: 'claude',
});
const names = (conversationId: string, projectId?: string) =>
  localSlashCommands.list(chat(conversationId, projectId)).map((command) => command.name);

let wire: ProjectAgentWireFake;
let undo: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  seedProjectAgentsSetting(true);
  wire = seedProjectAgentWire({}, makeTeam({ agents: [agent] }));
  undo = registerProjectAgentSlashCommands();
});

afterEach(async () => {
  undo();
  await wire.dispose();
});

describe('/team and /plan', () => {
  it('are offered in the chat of a Project Agent and of its workers', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['plan', 'team']));
    expect(names(worker.conversationId)).toEqual(['plan', 'team']);
  });

  it('are not offered in any other chat', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['plan', 'team']));
    expect(names('conversation-plain')).toEqual([]);
    // The same conversation id under another project is not that team's chat.
    expect(names(agent.conversationId, 'project-other')).toEqual([]);
  });

  it('are not offered while the feature is switched off', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['plan', 'team']));
    seedProjectAgentsSetting(false);
    expect(names(agent.conversationId)).toEqual([]);
    expect(names(worker.conversationId)).toEqual([]);
    seedProjectAgentsSetting(true);
    expect(names(agent.conversationId)).toEqual(['plan', 'team']);
  });

  it('are not offered before the setting is known', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['plan', 'team']));
    queryClient.clear();
    expect(names(agent.conversationId)).toEqual([]);
  });

  it('open the Team tab of the Project Agent, from a worker chat too', async () => {
    await vi.waitFor(() => expect(names(worker.conversationId)).toEqual(['plan', 'team']));
    const [plan, team] = localSlashCommands.list(chat(worker.conversationId));
    await team?.run(chat(worker.conversationId));
    expect(h.openTeamPanel).toHaveBeenLastCalledWith(expect.objectContaining({ id: agent.id }));
    expect(h.openTeamPanel.mock.calls[0]).toHaveLength(1);
    await plan?.run(chat(agent.conversationId));
    expect(h.openTeamPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: agent.id, taskId: agent.taskId }),
      'plan'
    );
  });

  it('do nothing when run where they are not available', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['plan', 'team']));
    const [plan, team] = localSlashCommands.list(chat(agent.conversationId));
    await team?.run(chat('conversation-plain'));
    await plan?.run(chat('conversation-plain'));
    expect(h.openTeamPanel).not.toHaveBeenCalled();
  });
});
