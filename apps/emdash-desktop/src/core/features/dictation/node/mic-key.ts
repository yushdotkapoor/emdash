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

export type MicKey = {
  /** Whether a chat can use the key now; until told so, macOS keeps it. */
  setUsable(usable: boolean): void;
  dispose(): Promise<void>;
};

/**
 * macOS keeps the mic key for its own dictation, so no app gets to see it. While Emdash is in
 * front and a chat can use the key, this turns it into F20 with macOS's own `hidutil`, which
 * needs no permission. It gives the key back when that ends, so macOS dictation works in
 * terminals and other apps, and on quit. After a crash the key stays F20 until Emdash starts
 * again or the Mac restarts.
 */
export function bindMicKey(deps: { app: MicKeyApp; run: CommandRunner; logger: Logger }): MicKey {
  const { app, run, logger } = deps;
  let inFront = app.isActive();
  let usable = false;
  let queue = Promise.resolve();

  const hidutil = (...args: string[]) =>
    run('/usr/bin/hidutil', ['property', '--matching', KEYBOARDS, ...args], {
      timeout: TIMEOUT_MS,
    });

  async function apply(): Promise<void> {
    const take = inFront && usable;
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

  function update(): Promise<void> {
    queue = queue.then(apply).catch((error: unknown) => {
      logger.warn('Dictation: the mic key could not be remapped', { error: String(error) });
    });
    return queue;
  }

  const onFront = () => {
    inFront = true;
    void update();
  };
  const onBack = () => {
    inFront = false;
    void update();
  };
  app.on('did-become-active', onFront);
  app.on('did-resign-active', onBack);
  // Frees a key that a crash left taken.
  void update();

  return {
    setUsable(next) {
      usable = next;
      void update();
    },
    dispose() {
      app.off('did-become-active', onFront);
      app.off('did-resign-active', onBack);
      inFront = false;
      return update();
    },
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
