import { SAMPLE_RATE } from './audio';

/** Runs on the audio thread: hands the input over in blocks of 32 ms. */
const PROCESSOR = `
registerProcessor('dictation-capture', class extends AudioWorkletProcessor {
  block = new Float32Array(512);
  length = 0;
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    this.block.set(samples, this.length);
    this.length += samples.length;
    if (this.length === this.block.length) {
      this.port.postMessage(this.block);
      this.length = 0;
    }
    return true;
  }
});
`;

export type Capture = { stop(): void };

/** Reads a microphone as 16 kHz mono samples; the audio context resamples it. */
export async function startCapture(
  stream: MediaStream,
  callbacks: { onSamples: (samples: Float32Array) => void; onEnded: () => void }
): Promise<Capture> {
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const url = URL.createObjectURL(new Blob([PROCESSOR], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(context, 'dictation-capture', {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    node.port.onmessage = (event: MessageEvent<Float32Array>) => callbacks.onSamples(event.data);
    context.createMediaStreamSource(stream).connect(node);
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', callbacks.onEnded, { once: true });
    }
    return {
      stop() {
        node.port.onmessage = null;
        void context.close();
      },
    };
  } catch (error) {
    void context.close();
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}
