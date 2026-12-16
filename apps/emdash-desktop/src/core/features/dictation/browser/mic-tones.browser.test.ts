import { expect, it } from 'vitest';
import { connectMicTone } from './mic-tones';

const RATE = 48_000;

/** The pitch in Hz between two moments, from its upward zero crossings. */
function pitch(samples: Float32Array, from: number, to: number): number {
  const part = samples.subarray(from * RATE, to * RATE);
  return part.filter((sample, i) => i > 0 && part[i - 1]! < 0 && sample >= 0).length / (to - from);
}

async function render(kind: 'on' | 'off'): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, RATE / 2, RATE);
  connectMicTone(context, kind);
  return (await context.startRendering()).getChannelData(0);
}

it('goes up when the mic turns on and down when it turns off', async () => {
  const on = await render('on');
  const off = await render('off');
  expect(pitch(on, 0.1, 0.18)).toBeGreaterThan(pitch(on, 0, 0.08) + 100);
  expect(pitch(off, 0.1, 0.18)).toBeLessThan(pitch(off, 0, 0.08) - 100);
});

it.each(['on', 'off'] as const)('is short, not loud, and has no click (%s)', async (kind) => {
  const samples = await render(kind);
  expect(Math.max(...samples)).toBeGreaterThan(0.05);
  expect(Math.max(...samples)).toBeLessThan(0.2);
  expect(Math.max(...samples.subarray(0.3 * RATE))).toBe(0);
  const jumps = samples.slice(1).map((sample, i) => Math.abs(sample - samples[i]!));
  expect(Math.max(...jumps)).toBeLessThan(0.03);
});
