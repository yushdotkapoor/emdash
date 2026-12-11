import { describe, expect, it } from 'vitest';
import { encodeWav, toBase64 } from './audio';

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM header and clamps samples', () => {
    const wav = encodeWav(new Float32Array([0, 2, -2, 0.5]), 16_000);
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect(text(0)).toBe('RIFF');
    expect(text(8)).toBe('WAVE');
    expect(text(12)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36)).toBe('data');
    expect(view.getUint32(40, true)).toBe(8);
    expect(wav.length).toBe(44 + 8);
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([
      0, 32767, -32768, 16383,
    ]);
  });
});

describe('toBase64', () => {
  it('round-trips bytes past one chunk', () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 256);
    const decoded = Uint8Array.from(atob(toBase64(bytes)), (char) => char.charCodeAt(0));
    expect(decoded).toEqual(bytes);
  });
});
