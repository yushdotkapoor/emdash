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

describe('/tasks', () => {
  it('is the one command offered in the chat of a Project Agent and of its workers', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    expect(names(worker.conversationId)).toEqual(['tasks']);
  });

  it('is not offered in any other chat', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    expect(names('conversation-plain')).toEqual([]);
    // The same conversation id under another project is not that team's chat.
    expect(names(agent.conversationId, 'project-other')).toEqual([]);
  });

  it('is not offered while the feature is switched off', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    seedProjectAgentsSetting(false);
    expect(names(agent.conversationId)).toEqual([]);
    expect(names(worker.conversationId)).toEqual([]);
    seedProjectAgentsSetting(true);
    expect(names(agent.conversationId)).toEqual(['tasks']);
  });

  it('is not offered before the setting is known', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    queryClient.clear();
    expect(names(agent.conversationId)).toEqual([]);
  });

  it('says what it shows', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    const [tasks] = localSlashCommands.list(chat(agent.conversationId));
    expect(tasks?.description).toBe("Show this Project Agent's tasks and workers");
  });

  it('opens the Tasks tab of the Project Agent at its tasks, from a worker chat too', async () => {
    await vi.waitFor(() => expect(names(worker.conversationId)).toEqual(['tasks']));
    const [tasks] = localSlashCommands.list(chat(worker.conversationId));
    await tasks?.run(chat(worker.conversationId));
    expect(h.openTeamPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: agent.id }),
      'plan'
    );
    h.openTeamPanel.mockClear();
    await tasks?.run(chat(agent.conversationId));
    expect(h.openTeamPanel).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: agent.id, taskId: agent.taskId }),
      'plan'
    );
  });

  it('does nothing when run where it is not available', async () => {
    await vi.waitFor(() => expect(names(agent.conversationId)).toEqual(['tasks']));
    const [tasks] = localSlashCommands.list(chat(agent.conversationId));
    await tasks?.run(chat('conversation-plain'));
    expect(h.openTeamPanel).not.toHaveBeenCalled();
  });
});
