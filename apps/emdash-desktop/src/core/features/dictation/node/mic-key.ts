import type { Logger } from '@emdash/shared/logger';
import type { CommandRunner } from '@core/primitives/command-runner/api/command-runner';

/** The mic key as the keyboard sends it: HID consumer page, "voice command". */
const MIC_KEY = 0xc000000cf;
/** HID keyboard page, F20; the renderer sees it as `MIC_KEY_CODE` (`api/mic-key.ts`). */
const F20 = 0x70000006f;

/** Only keyboards: other input devices carry the same property. */
const KEYBOARDS = JSON.stringify({ PrimaryUsagePage: 1, PrimaryUsage: 6 });
const TIMEOUT_MS = 3_000;

type Remap = { src: number; dst: number };

/** The parts of Electron's `app` this needs (macOS only). */
export type MicKeyApp = {
  isActive(): boolean;
  on(event: 'did-become-active' | 'did-resign-active', listener: () => void): unknown;
  off(event: 'did-become-active' | 'did-resign-active', listener: () => void): unknown;
};

/**
 * macOS keeps the mic key for its own dictation, so no app gets to see it. While Emdash is in
 * front this turns it into F20 with macOS's own `hidutil`, which needs no permission, and gives
 * it back when another app comes to the front or Emdash quits. After a crash the key stays F20
 * until Emdash starts again or the Mac restarts.
 */
export function bindMicKey(deps: {
  app: MicKeyApp;
  run: CommandRunner;
  logger: Logger;
}): () => Promise<void> {
  const { app, run, logger } = deps;
  let wanted = app.isActive();
  let queue = Promise.resolve();

  const hidutil = (...args: string[]) =>
    run('/usr/bin/hidutil', ['property', '--matching', KEYBOARDS, ...args], {
      timeout: TIMEOUT_MS,
    });

  async function apply(): Promise<void> {
    const take = wanted;
    const current = parseRemaps((await hidutil('--get', 'UserKeyMapping')).stdout);
    // One write goes to every keyboard, so it would spread a remap meant for one of them.
    if (current === null) return;
    const mic = current.find((remap) => remap.src === MIC_KEY);
    if (mic && mic.dst !== F20) return; // The user gave the key another job.
    if (take === (mic !== undefined)) return;
    const others = current.filter((remap) => remap !== mic);
    const next = take ? [...others, { src: MIC_KEY, dst: F20 }] : others;
    const mapping = next.map(({ src, dst }) => ({
      HIDKeyboardModifierMappingSrc: src,
      HIDKeyboardModifierMappingDst: dst,
    }));
    await hidutil('--set', JSON.stringify({ UserKeyMapping: mapping }));
  }

  function set(take: boolean): Promise<void> {
    wanted = take;
    queue = queue.then(apply).catch((error: unknown) => {
      logger.warn('Dictation: the mic key could not be remapped', { error: String(error) });
    });
    return queue;
  }

  const onFront = () => void set(true);
  const onBack = () => void set(false);
  app.on('did-become-active', onFront);
  app.on('did-resign-active', onBack);
  void set(wanted);

  return () => {
    app.off('did-become-active', onFront);
    app.off('did-resign-active', onBack);
    return set(false);
  };
}

/** The remaps `hidutil --get` prints, one block per keyboard; null when the keyboards differ. */
function parseRemaps(stdout: string): Remap[] | null {
  const keyboards = stdout
    .split('UserKeyMapping')
    .slice(1)
    .map((block) =>
      [...block.matchAll(/\{([^}]*)\}/g)].map(([, entry = '']) => ({
        src: Number(/MappingSrc = (\d+)/.exec(entry)?.[1]),
        dst: Number(/MappingDst = (\d+)/.exec(entry)?.[1]),
      }))
    );
  const [first = []] = keyboards;
  const same = keyboards.every((remaps) => JSON.stringify(remaps) === JSON.stringify(first));
  return same ? first : null;
}
