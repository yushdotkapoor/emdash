import { observable, runInAction } from 'mobx';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  composition: undefined as unknown,
  hasConversation: true,
}));

vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({ navigate: h.navigate }),
}));
vi.mock('@core/features/tasks/contributions/views', () => ({
  taskViewDef: (params: unknown) => ({ viewId: 'task', params }),
}));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: () => (h.composition as { get(): unknown }).get(),
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: {
    get: () => ({ conversations: { has: () => h.hasConversation } }),
  },
}));

import { openAgentChat, openTeamPanel, teamPanelFocus } from './open-worker-chat';

const agent = { projectId: 'p1', taskId: 'task-agent', conversationId: 'c-agent' };

function composition() {
  return {
    paneLayout: { open: vi.fn() },
    chrome: { commands: { openSidebarTab: vi.fn() } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.composition = observable.box<unknown>(undefined, { deep: false });
  h.hasConversation = true;
});

afterEach(() => {
  teamPanelFocus.clear(agent.taskId);
});

const show = (value: unknown) =>
  runInAction(() => (h.composition as { set(next: unknown): void }).set(value));

it('opens the Team tab of the agent task once its view exists', () => {
  openTeamPanel(agent);
  expect(h.navigate).toHaveBeenCalledWith({
    viewId: 'task',
    params: { projectId: 'p1', taskId: 'task-agent' },
  });
  expect(teamPanelFocus.requested(agent.taskId)).toBeUndefined();
  const view = composition();
  show(view);
  expect(view.chrome.commands.openSidebarTab).toHaveBeenCalledWith('team');
});

it('asks the panel for the plan when opening the plan', () => {
  const view = composition();
  show(view);
  openTeamPanel(agent, 'plan');
  expect(view.chrome.commands.openSidebarTab).toHaveBeenCalledWith('team');
  expect(teamPanelFocus.requested(agent.taskId)).toBe('plan');
  expect(teamPanelFocus.requested('another-task')).toBeUndefined();
  teamPanelFocus.clear('another-task');
  expect(teamPanelFocus.requested(agent.taskId)).toBe('plan');
  teamPanelFocus.clear(agent.taskId);
  expect(teamPanelFocus.requested(agent.taskId)).toBeUndefined();
});

it('goes to the task of an agent and opens its chat tab', () => {
  const view = composition();
  show(view);
  openAgentChat(agent);
  expect(h.navigate).toHaveBeenCalledWith({
    viewId: 'task',
    params: { projectId: 'p1', taskId: 'task-agent' },
  });
  expect(view.paneLayout.open).toHaveBeenCalledWith(
    'acp-chat',
    { conversationId: 'c-agent' },
    { preview: false }
  );
});
