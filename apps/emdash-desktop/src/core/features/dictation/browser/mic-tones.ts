const LOW = 660;
const HIGH = 880;
const NOTE_S = 0.09;
const TONE_S = 2 * NOTE_S + 0.06;
const VOLUME = 0.12;

/** Two soft notes: up when the mic turns on, down when it turns off. */
export function connectMicTone(context: BaseAudioContext, kind: 'on' | 'off'): OscillatorNode {
  const start = context.currentTime;
  const tone = context.createOscillator();
  const volume = context.createGain();
  const [first, second] = kind === 'on' ? [LOW, HIGH] : [HIGH, LOW];
  tone.frequency.setValueAtTime(first, start);
  tone.frequency.setValueAtTime(second, start + NOTE_S);
  // Fading in and out keeps the ends from clicking.
  volume.gain.setValueAtTime(0, start);
  volume.gain.linearRampToValueAtTime(VOLUME, start + 0.01);
  volume.gain.setValueAtTime(VOLUME, start + NOTE_S);
  volume.gain.linearRampToValueAtTime(0, start + TONE_S);
  tone.connect(volume).connect(context.destination);
  tone.start(start);
  tone.stop(start + TONE_S);
  return tone;
}

export function playMicTone(kind: 'on' | 'off'): void {
  try {
    const context = new AudioContext();
    connectMicTone(context, kind).onended = () => void context.close();
  } catch {
    // Without a working output there is no tone; the dictation goes on.
  }
}
