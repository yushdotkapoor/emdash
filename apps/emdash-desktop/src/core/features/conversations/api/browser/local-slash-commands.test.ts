import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  localSlashCommands,
  type LocalSlashCommand,
  type LocalSlashCommandContext,
} from './local-slash-commands';

const ctx: LocalSlashCommandContext = {
  conversationId: 'conversation-1',
  taskId: 'task-1',
  projectId: 'project-1',
  providerId: 'claude',
};

const command = (name: string, patch: Partial<LocalSlashCommand> = {}): LocalSlashCommand => ({
  name,
  description: `Runs ${name}`,
  available: () => true,
  run: () => {},
  ...patch,
});

const undo: Array<() => void> = [];
const register = (entry: LocalSlashCommand) => {
  const unregister = localSlashCommands.register(entry);
  undo.push(unregister);
  return unregister;
};

afterEach(() => {
  for (const unregister of undo.splice(0)) unregister();
});

describe('localSlashCommands', () => {
  it('lists nothing when nothing is registered', () => {
    expect(localSlashCommands.list(ctx)).toEqual([]);
  });

  it('lists registered commands sorted by name', () => {
    const usage = command('usage');
    const plan = command('plan');
    const team = command('team');
    register(usage);
    register(plan);
    register(team);
    expect(localSlashCommands.list(ctx)).toEqual([plan, team, usage]);
  });

  it('lists only the commands available in the given conversation', () => {
    const everywhere = command('usage');
    const available = vi.fn((given: LocalSlashCommandContext) => given.providerId === 'codex');
    register(everywhere);
    register(command('team', { available }));
    expect(localSlashCommands.list(ctx)).toEqual([everywhere]);
    expect(available).toHaveBeenCalledWith(ctx);
    expect(localSlashCommands.list({ ...ctx, providerId: 'codex' }).map((c) => c.name)).toEqual([
      'team',
      'usage',
    ]);
  });

  it('stops listing a command once it is unregistered', () => {
    const unregister = register(command('usage'));
    unregister();
    expect(localSlashCommands.list(ctx)).toEqual([]);
  });

  it('replaces a command registered again under the same name', () => {
    const first = command('usage', { description: 'first' });
    const second = command('usage', { description: 'second' });
    register(first);
    register(second);
    expect(localSlashCommands.list(ctx)).toEqual([second]);
  });

  it('keeps the replacement when the replaced command is unregistered afterwards', () => {
    const second = command('usage', { description: 'second' });
    const unregisterFirst = register(command('usage', { description: 'first' }));
    register(second);
    unregisterFirst();
    expect(localSlashCommands.list(ctx)).toEqual([second]);
  });

  it('never runs a command while listing', () => {
    const run = vi.fn();
    register(command('usage', { run }));
    localSlashCommands.list(ctx);
    expect(run).not.toHaveBeenCalled();
  });
});
