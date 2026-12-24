import { describe, expect, it, onTestFinished } from 'vitest';
import { createFakeUsage, readyUsage } from './fake-usage';
import type { HostClient } from './ports';
import { readUsage } from './usage-reader';

function fixture() {
  const usage = createFakeUsage();
  onTestFinished(() => usage.dispose());
  return { usage, client: { providerUsage: usage.client } };
}

describe('readUsage', () => {
  it('returns the reading once it is ready', async () => {
    const { usage, client } = fixture();
    usage.set([readyUsage('claude', 1)]);
    expect(await readUsage(client, 'claude')).toMatchObject({
      providerId: 'claude',
      status: 'ready',
    });
  });

  it('waits while the host refreshes', async () => {
    const { usage, client } = fixture();
    usage.set([readyUsage('claude', 1, [], { refreshing: true })]);
    const read = readUsage(client, 'claude');
    setTimeout(() => usage.set([readyUsage('claude', 2)]), 20);
    expect(await read).toMatchObject({ refreshing: false, checkedAt: 2 });
  });

  it('returns null for a provider the host does not probe', async () => {
    const { usage, client } = fixture();
    usage.set([readyUsage('claude', 1)]);
    const started = Date.now();
    expect(await readUsage(client, 'pi', { waitMs: 60_000 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('forces a refresh first when asked', async () => {
    const { usage, client } = fixture();
    usage.set([readyUsage('codex', 1)]);
    await readUsage(client, 'codex', { force: true });
    expect(usage.refreshes.count).toBe(1);
    usage.refreshes.fail = true;
    expect(await readUsage(client, 'codex', { force: true })).toMatchObject({
      providerId: 'codex',
    });
  });

  it('gives up after waitMs with the last reading', async () => {
    const { usage, client } = fixture();
    usage.set([readyUsage('claude', 1, [], { refreshing: true })]);
    expect(await readUsage(client, 'claude', { waitMs: 50 })).toMatchObject({ refreshing: true });
  });

  it('returns null when the host has no usage client', async () => {
    const client = { providerUsage: undefined } as unknown as Pick<HostClient, 'providerUsage'>;
    expect(await readUsage(client, 'claude', { waitMs: 50 })).toBeNull();
  });
});
