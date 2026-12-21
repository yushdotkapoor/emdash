import { readFileSync } from 'node:fs';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { COORDINATOR_OFFLINE_MESSAGE } from '../api';
import {
  connectAgent,
  portOf,
  startChannel,
  tempStateFile,
  tokenOf,
  validReport,
} from './channel-test-support';

const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function stateFile(): string {
  const temp = tempStateFile();
  cleanup.push(temp.cleanup);
  return temp.file;
}

async function channel(options: Parameters<typeof startChannel>[0]) {
  const started = await startChannel(options);
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await started.dispose();
  };
  cleanup.push(dispose);
  return { ...started, dispose };
}

async function agent(server: Parameters<typeof connectAgent>[0]) {
  const connected = await connectAgent(server);
  cleanup.push(() => connected.close().catch(() => {}));
  return connected;
}

describe('agent channel runtime', () => {
  it('describes its version, toolsets and the providers that get them', async () => {
    const h = await channel({ stateFile: stateFile() });
    await expect(h.client.describe()).resolves.toEqual({
      version: 1,
      toolsets: ['manager', 'worker'],
      providers: ['claude', 'codex', 'pi'],
    });
  });

  it('hands out a trusted loopback entry and returns the same one on re-registration', async () => {
    const h = await channel({ stateFile: stateFile() });
    const first = await h.register('conv-1', 'worker');
    const second = await h.register('conv-1', 'worker');

    expect(first.name).toBe('emdash');
    expect(first.trusted).toBe(true);
    expect(new URL(first.url).hostname).toBe('127.0.0.1');
    expect(Buffer.from(tokenOf(first), 'base64url')).toHaveLength(32);
    expect(second).toEqual(first);
    expect(h.sessions()).toEqual([{ conversationId: 'conv-1', state: 'ok' }]);
  });

  it('gives every conversation its own token', async () => {
    const h = await channel({ stateFile: stateFile() });
    const one = await h.register('conv-1', 'worker');
    const two = await h.register('conv-2', 'worker');
    expect(tokenOf(one)).not.toBe(tokenOf(two));
  });

  it('acknowledges report_findings before any respond and keeps it across a restart', async () => {
    const file = stateFile();
    const h = await channel({ stateFile: file });
    const worker = await agent(await h.register('conv-1', 'worker'));

    const result = await worker.call('report_findings', validReport);
    expect(result.isError).toBe(false);
    const acknowledged = JSON.parse(result.text) as { accepted: boolean; callId: string };
    expect(acknowledged.accepted).toBe(true);

    const [call] = await h.waitForPending((calls) => calls.length === 1);
    expect(call).toMatchObject({
      callId: acknowledged.callId,
      conversationId: 'conv-1',
      tool: 'report_findings',
      delivery: 'acknowledge',
      input: validReport,
    });

    await h.dispose();
    const restarted = await channel({ stateFile: file });
    expect(restarted.pending()).toEqual([call]);
  });

  it('respond removes a call and a second respond changes nothing', async () => {
    const h = await channel({ stateFile: stateFile() });
    const worker = await agent(await h.register('conv-1', 'worker'));
    await worker.call('report_findings', validReport);
    await worker.call('report_findings', { ...validReport, summary: 'second' });
    const [first, second] = await h.waitForPending((calls) => calls.length === 2);

    const outcome = { ok: true as const, result: null };
    await expect(h.client.respond({ callId: first!.callId, outcome })).resolves.toEqual({
      success: true,
      data: undefined,
    });
    await h.waitForPending((calls) => calls.length === 1);
    await expect(h.client.respond({ callId: first!.callId, outcome })).resolves.toMatchObject({
      success: true,
    });
    await expect(h.client.respond({ callId: 'never-existed', outcome })).resolves.toMatchObject({
      success: true,
    });
    expect(h.pending()).toEqual([second]);
  });

  it('holds a wait call until respond and returns its result', async () => {
    const h = await channel({ stateFile: stateFile() });
    const manager = await agent(await h.register('conv-pa', 'manager'));

    const answer = manager.call('list_rules', {});
    const [call] = await h.waitForPending((calls) => calls.length === 1);
    expect(call).toMatchObject({ tool: 'list_rules', delivery: 'wait', conversationId: 'conv-pa' });

    await h.client.respond({
      callId: call!.callId,
      outcome: { ok: true, result: { rules: [{ id: 'r1', title: 'Pre-commit' }] } },
    });
    const result = await answer;
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual({ rules: [{ id: 'r1', title: 'Pre-commit' }] });
    await h.waitForPending((calls) => calls.length === 0);
  });

  it("records the caller's tool-use id on a held call and on a queued one", async () => {
    const h = await channel({ stateFile: stateFile() });
    const manager = await agent(await h.register('conv-pa', 'manager'));
    const worker = await agent(await h.register('conv-w', 'worker'));

    const answer = manager.call('list_rules', {}, { 'claudecode/toolUseId': 'toolu_held1' });
    await worker.call('report_findings', validReport, { 'claudecode/toolUseId': 'toolu_queued1' });
    const calls = await h.waitForPending((pending) => pending.length === 2);
    expect(calls.find((call) => call.tool === 'list_rules')?.toolUseId).toBe('toolu_held1');
    expect(calls.find((call) => call.tool === 'report_findings')?.toolUseId).toBe('toolu_queued1');

    await h.client.respond({
      callId: calls.find((call) => call.tool === 'list_rules')!.callId,
      outcome: { ok: true, result: {} },
    });
    await answer;
  });

  it('leaves the tool-use id off a call whose request carried none or a malformed one', async () => {
    const h = await channel({ stateFile: stateFile() });
    const worker = await agent(await h.register('conv-w', 'worker'));
    await worker.call('report_findings', validReport);
    await worker.call('report_findings', validReport, { 'claudecode/toolUseId': 'not an id!' });
    const calls = await h.waitForPending((pending) => pending.length === 2);
    for (const call of calls) expect('toolUseId' in call).toBe(false);
  });

  it('returns a typed error to the agent when the coordinator responds with one', async () => {
    const h = await channel({ stateFile: stateFile() });
    const manager = await agent(await h.register('conv-pa', 'manager'));

    const answer = manager.call('stop_worker', { workerId: 'w-9' });
    const [call] = await h.waitForPending((calls) => calls.length === 1);
    await h.client.respond({
      callId: call!.callId,
      outcome: { ok: false, code: 'unknown-worker', message: 'No worker w-9 on this team' },
    });

    await expect(answer).resolves.toEqual({
      isError: true,
      text: 'unknown-worker: No worker w-9 on this team',
    });
  });

  it('answers coordinator-offline when nobody responds within the wait timeout', async () => {
    const h = await channel({ stateFile: stateFile(), waitTimeoutMs: 40 });
    const manager = await agent(await h.register('conv-pa', 'manager'));

    const result = await manager.call('list_rules', {});

    expect(result).toEqual({ isError: true, text: COORDINATOR_OFFLINE_MESSAGE });
    expect(result.text).toMatch(/^coordinator-offline: /);
    await h.waitForPending((calls) => calls.length === 0);
  });

  it('rejects invalid input, names the fields and queues nothing', async () => {
    const h = await channel({ stateFile: stateFile() });
    const worker = await agent(await h.register('conv-1', 'worker'));

    const result = await worker.call('report_findings', { ...validReport, summary: '' });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^invalid-input: /);
    expect(result.text).toContain('summary');
    expect(h.pending()).toEqual([]);
  });

  it('rejects acknowledged calls beyond the per-conversation queue cap', async () => {
    const h = await channel({ stateFile: stateFile(), maxQueuedCallsPerConversation: 2 });
    const worker = await agent(await h.register('conv-1', 'worker'));
    const other = await agent(await h.register('conv-2', 'worker'));

    expect((await worker.call('report_findings', validReport)).isError).toBe(false);
    expect((await worker.call('report_findings', validReport)).isError).toBe(false);
    const overflow = await worker.call('report_findings', validReport);

    expect(overflow.isError).toBe(true);
    expect(overflow.text).toMatch(/^queue-full: /);
    expect((await other.call('report_findings', validReport)).isError).toBe(false);
    expect(h.pending().filter((call) => call.conversationId === 'conv-1')).toHaveLength(2);
  });

  it('keeps its port across a restart and still accepts the old token', async () => {
    const file = stateFile();
    const h = await channel({ stateFile: file });
    const original = await h.register('conv-1', 'worker');
    await h.dispose();

    const restarted = await channel({ stateFile: file });
    expect(restarted.sessions()).toEqual([{ conversationId: 'conv-1', state: 'ok' }]);
    const worker = await agent(original);
    await expect(worker.listToolNames()).resolves.toContain('report_findings');

    // Memory was lost with the old process, so a re-registration issues a new token on the
    // same port while the old one keeps working for the session that already holds it.
    const reissued = await restarted.register('conv-1', 'worker');
    expect(portOf(reissued)).toBe(portOf(original));
    expect(tokenOf(reissued)).not.toBe(tokenOf(original));
    const reissuedWorker = await agent(reissued);
    await expect(reissuedWorker.listToolNames()).resolves.toContain('report_findings');
    expect((await worker.call('report_findings', validReport)).isError).toBe(false);
  });

  it('reports channel-lost for stored registrations when its port is taken', async () => {
    const file = stateFile();
    const h = await channel({ stateFile: file });
    const original = await h.register('conv-1', 'worker');
    await h.dispose();

    const squatter = net.createServer();
    await new Promise<void>((resolve, reject) => {
      squatter.once('error', reject);
      squatter.listen(portOf(original), '127.0.0.1', () => resolve());
    });
    cleanup.push(() => new Promise<void>((resolve) => squatter.close(() => resolve())));

    const restarted = await channel({ stateFile: file });
    expect(restarted.sessions()).toEqual([{ conversationId: 'conv-1', state: 'channel-lost' }]);

    // Whoever holds the old port may have been sent the old token: it opens nothing here.
    const probe = await restarted.register('probe', 'worker');
    const replayed = await fetch(probe.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${tokenOf(original)}` },
      body: '{}',
    });
    expect(replayed.status).toBe(401);
    await restarted.client.unregisterSession({ conversationId: 'probe' });

    // The lost mark is sticky until the conversation is unregistered.
    const again = await restarted.register('conv-1', 'worker');
    expect(portOf(again)).not.toBe(portOf(original));
    expect(restarted.sessions()).toEqual([{ conversationId: 'conv-1', state: 'channel-lost' }]);
    await restarted.client.unregisterSession({ conversationId: 'conv-1' });
    await restarted.register('conv-1', 'worker');
    expect(restarted.sessions()).toEqual([{ conversationId: 'conv-1', state: 'ok' }]);
  });

  it('never writes a plaintext token to the state file', async () => {
    const file = stateFile();
    const h = await channel({ stateFile: file });
    const server = await h.register('conv-1', 'worker');
    const worker = await agent(server);
    await worker.call('report_findings', validReport);
    await h.waitForPending((calls) => calls.length === 1);

    const contents = readFileSync(file, 'utf8');
    expect(contents).toContain('conv-1');
    expect(contents).not.toContain(tokenOf(server));
  });

  it('unregistering revokes the token and answers held wait calls', async () => {
    const h = await channel({ stateFile: stateFile() });
    const server = await h.register('conv-pa', 'manager');
    const manager = await agent(server);
    const held = manager.call('list_rules', {});
    await h.waitForPending((calls) => calls.length === 1);

    await expect(h.client.unregisterSession({ conversationId: 'conv-pa' })).resolves.toMatchObject({
      success: true,
    });

    await expect(held).resolves.toMatchObject({ isError: true });
    expect(h.sessions()).toEqual([]);
    expect(h.pending()).toEqual([]);
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { ...Object.fromEntries(server.headers.map((x) => [x.name, x.value])) },
      body: '{}',
    });
    expect(response.status).toBe(401);
  });

  it('keeps queued reports of an unregistered conversation until they are responded to', async () => {
    const h = await channel({ stateFile: stateFile() });
    const worker = await agent(await h.register('conv-1', 'worker'));
    await worker.call('report_findings', validReport);
    await h.waitForPending((calls) => calls.length === 1);

    await h.client.unregisterSession({ conversationId: 'conv-1' });

    expect(h.pending()).toHaveLength(1);
  });
});
