import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localSlashCommands } from '@core/features/conversations/api/browser/local-slash-commands';
import { settingsViewDef } from '@core/features/settings/contributions/views';
import { usageSlashCommand } from './slash-commands';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({ navigate }),
}));

const ctx = (providerId: string) => ({
  conversationId: 'conversation-1',
  taskId: 'task-1',
  projectId: 'project-1',
  providerId,
});

describe('/usage', () => {
  beforeEach(() => navigate.mockClear());

  it('is registered when the usage contributions load', () => {
    expect(localSlashCommands.list(ctx('claude'))).toContain(usageSlashCommand);
  });

  it('is offered in every structured chat, whatever the provider', () => {
    expect(usageSlashCommand.name).toBe('usage');
    expect(usageSlashCommand.description).toBe('Show usage for this provider');
    for (const providerId of ['claude', 'codex', 'opencode', '']) {
      expect(usageSlashCommand.available(ctx(providerId))).toBe(true);
    }
  });

  it('opens the Usage settings page', () => {
    void usageSlashCommand.run(ctx('claude'));
    expect(navigate).toHaveBeenCalledExactlyOnceWith(settingsViewDef({ tab: 'usage' }));
  });
});
