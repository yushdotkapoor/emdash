import { err, ok, type Result } from '@emdash/shared';
import { describe, expect, it, vi } from 'vitest';
import type { DictationSegment } from '../api/contract';
import { SAMPLE_RATE } from './audio';
import { LiveTranscript } from './live-transcript';

type Answer = Result<DictationSegment[], { message: string }>;

/** One second in which word `n` is spoken: its loudness is how the fake model knows it. */
const spoken = (n: number) => new Float32Array(SAMPLE_RATE).fill(0.1 + n / 1000);
const quiet = (seconds: number) => new Float32Array(seconds * SAMPLE_RATE);

function samplesOf(wav: Uint8Array): number[] {
  const view = new DataView(wav.buffer, 44);
  return Array.from({ length: view.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true) / 0x7fff);
}

/** Hears ` w<n>` in each spoken second, and a full stop after every fifth word. */
function hear(wav: Uint8Array, stops = true): DictationSegment[] {
  const samples = samplesOf(wav);
  const segments: DictationSegment[] = [];
  for (let at = 0; at < samples.length; at += SAMPLE_RATE) {
    const loudness = samples[Math.min(at + SAMPLE_RATE / 2, samples.length - 1)]!;
    if (loudness < 0.05) continue;
    const n = Math.round((loudness - 0.1) * 1000);
    segments.push({
      text: ` w${n}${stops && n % 5 === 4 ? '.' : ''}`,
      end: Math.min(at + SAMPLE_RATE, samples.length) / SAMPLE_RATE,
    });
  }
  return segments;
}

function setup(answer: (wav: Uint8Array) => Answer | Promise<Answer> = (wav) => ok(hear(wav))) {
  const sent: number[] = [];
  const shown: string[] = [];
  const show = vi.fn((text: string) => {
    shown.push(text);
    return true;
  });
  const transcript = new LiveTranscript({
    transcribe: async (wav) => {
      sent.push(samplesOf(wav).length / SAMPLE_RATE);
      return await answer(wav);
    },
    show,
  });
  /** As captured: in blocks of a tenth of a second. */
  const add = (samples: Float32Array) => {
    for (let at = 0; at < samples.length; at += SAMPLE_RATE / 10) {
      transcript.add(samples.subarray(at, at + SAMPLE_RATE / 10));
    }
  };
  return { transcript, add, sent, shown, show };
}

const words = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => from + i)
    .map((n) => `w${n}${n % 5 === 4 ? '.' : ''}`)
    .join(' ');

describe('LiveTranscript', () => {
  it('shows more text as more is said', async () => {
    const { transcript, add, shown } = setup();
    add(spoken(0));
    await transcript.update();
    add(spoken(1));
    await transcript.update();
    expect(shown).toEqual(['w0', 'w0 w1']);
  });

  it('does not take the start tone for speech, but keeps what is said over it', async () => {
    const tone = new Float32Array(0.3 * SAMPLE_RATE).fill(0.1);
    const silent = setup();
    silent.add(tone);
    silent.add(quiet(1));
    await silent.transcript.update(true);
    expect(silent.sent).toEqual([]);

    const talking = setup();
    talking.add(tone);
    talking.add(spoken(0));
    await talking.transcript.update();
    expect(talking.sent).toEqual([1.3]);
  });

  it('joins segments by their own spaces, so no word is split', async () => {
    const { transcript, add, shown } = setup(() =>
      ok([
        { text: ' the app was restart', end: 1 },
        { text: 'ed,\n it should', end: 2 },
      ])
    );
    add(spoken(0));
    await transcript.update();
    expect(shown).toEqual(['the app was restarted, it should']);
  });

  it('sends nothing while nobody speaks', async () => {
    const { transcript, add, sent } = setup();
    expect(await transcript.update()).toEqual({ success: true, data: undefined });
    add(quiet(5));
    await transcript.update();
    expect(sent).toEqual([]);
  });

  it('does not send the same audio again when nothing was added', async () => {
    const { transcript, add, sent } = setup();
    add(spoken(0));
    await transcript.update();
    await transcript.update();
    expect(sent).toEqual([1]);
  });

  it('cuts long quiet down to a second and hears the words around it', async () => {
    const { transcript, add, sent, shown } = setup();
    add(spoken(0));
    add(quiet(60));
    add(spoken(1));
    await transcript.update();
    expect(sent).toEqual([3]);
    expect(shown).toEqual(['w0 w1']);
  });

  it('keeps the quiet right before a word, where a soft start hides', async () => {
    const heard: number[][] = [];
    const { transcript, add } = setup((wav) => {
      heard.push(samplesOf(wav));
      return ok([]);
    });
    add(spoken(0));
    add(quiet(5));
    // A tenth of a second under the quiet limit, as in the "f" of "find".
    add(new Float32Array(SAMPLE_RATE / 10).fill(0.004));
    add(spoken(1));
    await transcript.update();
    const soft = heard[0]!.filter((sample) => sample > 0.003 && sample < 0.005);
    expect(soft).toHaveLength(SAMPLE_RATE / 10);
    expect(heard[0]).toHaveLength(3 * SAMPLE_RATE);
  });

  it('notices speech in a recording that is mostly quiet', async () => {
    const { transcript, add, shown } = setup();
    for (let n = 0; n < 4; n++) {
      add(quiet(3));
      add(spoken(n).map((sample) => sample));
    }
    await transcript.update();
    expect(shown).toEqual(['w0 w1 w2 w3']);
  });

  it('settles finished sentences in a long recording and never sends them again', async () => {
    const { transcript, add, sent, shown } = setup();
    for (let n = 0; n < 90; n++) {
      add(spoken(n));
      await transcript.update();
      expect(shown.at(-1)).toBe(words(0, n + 1));
    }
    expect(Math.max(...sent)).toBeLessThanOrEqual(21);
    expect(sent).toHaveLength(90);
  });

  it('settles at a segment end when no sentence ends', async () => {
    const { transcript, add, sent, shown } = setup((wav) => ok(hear(wav, false)));
    for (let n = 0; n < 60; n++) {
      add(spoken(n));
      await transcript.update();
    }
    expect(shown.at(-1)).toBe(Array.from({ length: 60 }, (_, n) => `w${n}`).join(' '));
    expect(Math.max(...sent)).toBeLessThanOrEqual(21);
  });

  it('goes on with only the new audio after the user changed the text', async () => {
    const { transcript, add, show, shown, sent } = setup();
    add(spoken(0));
    add(spoken(1));
    await transcript.update();
    add(spoken(2));
    show.mockImplementationOnce(() => false);
    await transcript.update();
    expect(shown).toEqual(['w0 w1', 'w2']);
    expect(sent).toEqual([2, 3, 1]);
    add(spoken(3));
    await transcript.update();
    expect(shown.at(-1)).toBe('w2 w3');
  });

  it('hears a short last word after the user changed the text', async () => {
    const { transcript, add, show, shown } = setup();
    add(spoken(0));
    await transcript.update();
    show.mockImplementationOnce(() => false);
    add(spoken(1).subarray(0, 0.4 * SAMPLE_RATE));
    await transcript.update(true);
    expect(shown).toEqual(['w0', 'w1']);
  });

  it.each([
    ['a click that was too short', false, 0.1],
    ['the quiet after a change', true, 0.001],
  ])('does not send %s', async (_what, changed, loudness) => {
    const { transcript, add, show, sent } = setup();
    if (changed) {
      add(spoken(0));
      await transcript.update();
      show.mockImplementationOnce(() => false);
    }
    const before = sent.length;
    add(new Float32Array(0.3 * SAMPLE_RATE).fill(loudness));
    await transcript.update(true);
    // The pass that finds out about the change still covers the old audio.
    expect(sent.length - before).toBe(changed ? 1 : 0);
  });

  it('keeps the audio of a failed pass for the next one', async () => {
    let fail = true;
    const { transcript, add, shown } = setup((wav) =>
      fail ? err({ message: 'helper gone' }) : ok(hear(wav))
    );
    add(spoken(0));
    expect(await transcript.update()).toEqual({
      success: false,
      error: { message: 'helper gone' },
    });
    fail = false;
    add(spoken(1));
    expect((await transcript.update()).success).toBe(true);
    expect(shown).toEqual(['w0 w1']);
  });

  it('runs one pass at a time, and the last one covers everything', async () => {
    let running = 0;
    const { transcript, add, shown } = setup(async (wav) => {
      expect(++running).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return ok(hear(wav));
    });
    add(spoken(0));
    const first = transcript.update();
    add(spoken(1));
    await Promise.all([first, transcript.update()]);
    expect(shown.at(-1)).toBe('w0 w1');
  });

  it('shows nothing after it is closed', async () => {
    const { transcript, add, show } = setup(async (wav) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ok(hear(wav));
    });
    add(spoken(0));
    const pass = transcript.update();
    transcript.close();
    await pass;
    expect(show).not.toHaveBeenCalled();
  });
});
