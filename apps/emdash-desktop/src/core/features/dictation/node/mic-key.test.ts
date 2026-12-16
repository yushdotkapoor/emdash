import { EventEmitter } from 'node:events';
import { noopLogger } from '@emdash/shared/logger';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindMicKey, type MicKeyApp } from './mic-key';

const MIC = 0xc000000cf;
const F20 = 0x70000006f;
type Pair = [src: number, dst: number];

/** `hidutil` as it answers on macOS 27: one block per keyboard, numbers in decimal. */
function fakeHidutil(keyboards: Record<string, Pair[] | null>) {
  const run = vi.fn(async (_command: string, args: string[] = []) => {
    const json = args[args.indexOf('--set') + 1]!;
    if (args.includes('--set')) {
      const pairs = JSON.parse(json).UserKeyMapping.map((entry: Record<string, number>): Pair => [
        entry.HIDKeyboardModifierMappingSrc!,
        entry.HIDKeyboardModifierMappingDst!,
      ]);
      for (const id of Object.keys(keyboards)) keyboards[id] = pairs;
      return { stdout: '', stderr: '' };
    }
    const rows = Object.entries(keyboards).map(([id, pairs]) => {
      if (pairs === null) return `${id}   UserKeyMapping   (null)`;
      const blocks = pairs.map(
        ([src, dst]) =>
          `        {\n        HIDKeyboardModifierMappingDst = ${dst};\n        HIDKeyboardModifierMappingSrc = ${src};\n    }`
      );
      return `${id}   UserKeyMapping   (\n${blocks.join(',\n')}\n)`;
    });
    return { stdout: `RegistryID  Key                   Value\n${rows.join('\n')}\n`, stderr: '' };
  });
  const writes = () => run.mock.calls.filter(([, args]) => args?.includes('--set')).length;
  return { run, writes };
}

let app: EventEmitter & { isActive: () => boolean };
const front = () => app.emit('did-become-active');
const back = () => app.emit('did-resign-active');
/** Bound, with a chat on screen that can use the key. */
function bind(run: Parameters<typeof bindMicKey>[0]['run'], usable = true) {
  const micKey = bindMicKey({ app: app as unknown as MicKeyApp, run, logger: noopLogger });
  if (usable) micKey.setUsable(true);
  return micKey;
}

beforeEach(() => {
  app = Object.assign(new EventEmitter(), { isActive: () => false });
});

describe('bindMicKey', () => {
  it('turns the mic key into F20 while the app is in front, and gives it back', async () => {
    const keyboards: Record<string, Pair[] | null> = { a: null };
    const { run } = fakeHidutil(keyboards);
    const micKey = bind(run);
    front();
    await vi.waitFor(() => expect(keyboards.a).toEqual([[MIC, F20]]));
    back();
    await vi.waitFor(() => expect(keyboards.a).toEqual([]));
    await micKey.dispose();
  });

  it('takes the key at once when the app is already in front, and gives it back on quit', async () => {
    app.isActive = () => true;
    const keyboards: Record<string, Pair[] | null> = { a: [] };
    const micKey = bind(fakeHidutil(keyboards).run);
    await vi.waitFor(() => expect(keyboards.a).toEqual([[MIC, F20]]));
    await micKey.dispose();
    expect(keyboards.a).toEqual([]);
    front();
    await Promise.resolve();
    expect(keyboards.a).toEqual([]);
  });

  it('leaves the key to macOS while no chat can use it', async () => {
    app.isActive = () => true;
    const keyboards: Record<string, Pair[] | null> = { a: [] };
    const { run, writes } = fakeHidutil(keyboards);
    const micKey = bind(run, false);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    front();
    micKey.setUsable(true);
    await vi.waitFor(() => expect(keyboards.a).toEqual([[MIC, F20]]));
    expect(writes()).toBe(1);
    micKey.setUsable(false);
    await vi.waitFor(() => expect(keyboards.a).toEqual([]));
    back();
    micKey.setUsable(true);
    await micKey.dispose();
    expect(writes()).toBe(2);
  });

  it('keeps the remaps the user has', async () => {
    const capsToEscape: Pair = [0x700000039, 0x700000029];
    const keyboards: Record<string, Pair[] | null> = { a: [capsToEscape] };
    const micKey = bind(fakeHidutil(keyboards).run);
    front();
    await vi.waitFor(() => expect(keyboards.a).toEqual([capsToEscape, [MIC, F20]]));
    await micKey.dispose();
    expect(keyboards.a).toEqual([capsToEscape]);
  });

  it.each([
    ['the user already gave the mic key another job', { a: [[MIC, 0x70000003e]] as Pair[] }],
    ['two keyboards have different remaps', { a: [[1, 2]] as Pair[], b: null }],
  ])('leaves the keyboard alone when %s', async (_why, keyboards) => {
    const before = structuredClone(keyboards);
    const { run, writes } = fakeHidutil(keyboards);
    const micKey = bind(run);
    front();
    await micKey.dispose();
    expect(writes()).toBe(0);
    expect(keyboards).toEqual(before);
  });

  it('frees a key that a crash left taken', async () => {
    const keyboards: Record<string, Pair[] | null> = { a: [[MIC, F20]] };
    const micKey = bind(fakeHidutil(keyboards).run);
    await vi.waitFor(() => expect(keyboards.a).toEqual([]));
    await micKey.dispose();
  });

  it('ends in the last state after quick switches, and survives a failing hidutil', async () => {
    const keyboards: Record<string, Pair[] | null> = { a: [] };
    const { run } = fakeHidutil(keyboards);
    run.mockRejectedValueOnce(new Error('hidutil: not permitted'));
    const micKey = bind(run);
    front();
    back();
    front();
    await vi.waitFor(() => expect(keyboards.a).toEqual([[MIC, F20]]));
    await micKey.dispose();
    expect(keyboards.a).toEqual([]);
  });
});
