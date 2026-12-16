import { beforeAll, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { SAMPLE_RATE } from './audio';
import { startCapture } from './capture';

beforeAll(async () => {
  // The browser starts no audio before the user has clicked; in the app they clicked the mic.
  document.body.append(document.createElement('button'));
  await userEvent.click(document.querySelector('button')!);
});

it('hands over the input as 16 kHz samples until it is stopped', async () => {
  // The microphone runs at the hardware's rate, not at the one Whisper needs.
  const input = new AudioContext({ sampleRate: 48_000 });
  const tone = new OscillatorNode(input, { frequency: 440 });
  const microphone = new MediaStreamAudioDestinationNode(input);
  tone.connect(microphone);
  tone.start();
  const blocks: Float32Array[] = [];
  const started = performance.now();
  const capture = await startCapture(microphone.stream, {
    onSamples: (samples) => blocks.push(samples),
    onEnded: () => {},
  });
  const length = () => blocks.reduce((sum, block) => sum + block.length, 0);
  await vi.waitFor(() => expect(length()).toBeGreaterThan(SAMPLE_RATE), { timeout: 5_000 });
  expect(performance.now() - started).toBeGreaterThan(900);
  capture.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const stoppedAt = length();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(length()).toBe(stoppedAt);
  void input.close();

  // The pitch is right only when the rate is: count upward zero crossings in the last half second.
  const samples = blocks.flatMap((block) => Array.from(block)).slice(-SAMPLE_RATE / 2);
  const crossings = samples.filter((sample, i) => i > 0 && samples[i - 1]! < 0 && sample >= 0);
  expect(crossings.length).toBeGreaterThan(215);
  expect(crossings.length).toBeLessThan(225);
});

it('says when the input goes away', async () => {
  const input = new AudioContext();
  const microphone = new MediaStreamAudioDestinationNode(input);
  const onEnded = vi.fn();
  const capture = await startCapture(microphone.stream, { onSamples: () => {}, onEnded });
  microphone.stream.getTracks()[0]!.dispatchEvent(new Event('ended'));
  expect(onEnded).toHaveBeenCalledOnce();
  capture.stop();
  void input.close();
});
