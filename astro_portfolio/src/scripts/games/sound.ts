// Tiny synthesised sound effects shared by the arcade games (no audio files).
import { store } from './common';

const KEY = 'games:muted';
let muted = store.get(KEY) === '1';
let ctx: AudioContext | null = null;

export const isMuted = () => muted;
export function setMuted(m: boolean) {
  muted = m;
  store.set(KEY, m ? '1' : '0');
  window.dispatchEvent(new CustomEvent('games:mute'));
}

export function tone(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.05, slideTo?: number, delay = 0) {
  if (muted) return;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(vol, now + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.02);
}

export const good = () => { tone(660, 0.08, 'triangle', 0.045); tone(990, 0.1, 'triangle', 0.035, undefined, 0.05); };
export const bad = () => tone(220, 0.25, 'square', 0.03, 110);
export const click = () => tone(700, 0.04, 'sine', 0.03, 500);
export const win = () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.14, 'triangle', 0.04, undefined, i * 0.07));
