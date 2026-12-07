// Tiny synthesised sound set (WebAudio) + word pronunciation (Web Speech). No audio files.
let ctx = null, master = null, muted = false, capturing = false;
export function setMuted(m) {
  muted = m;
  if (master) master.gain.value = muted || capturing ? 0 : 0.5;
  if (muted && 'speechSynthesis' in window) speechSynthesis.cancel();
}
export function setCapturing(active) {
  capturing = active;
  if (master) master.gain.value = muted || capturing ? 0 : 0.5;
  if (active) window.speechSynthesis?.cancel();
}
export function unlock() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return; }
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  ctx = new AC(); master = ctx.createGain(); master.gain.value = muted || capturing ? 0 : 0.5; master.connect(ctx.destination);
}
export function speak(word) {
  if (muted || capturing || !('speechSynthesis' in window)) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(word); u.lang = 'en-US'; u.rate = 0.78; u.pitch = 1.1; speechSynthesis.speak(u); } catch (e) { /* no speech on this device */ }
}
const ok = () => ctx && !muted && !capturing;
function tone(f0, f1, dur, { type = 'sine', vol = 0.5, at = 0, vib = 0, attack = 0.02 } = {}) {
  if (!ok()) return;
  const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  if (vib) { const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = vib; lg.gain.value = f0 * 0.03; l.connect(lg); lg.connect(o.frequency); l.start(t); l.stop(t + dur); }
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.05);
}
function noise(dur, f0, f1, { vol = 0.5, q = 1, type = 'bandpass', at = 0 } = {}) {
  if (!ok()) return;
  const t = ctx.currentTime + at, n = Math.floor(ctx.sampleRate * dur), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = b; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t);
}
export const sfx = {
  note(midi) {
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    tone(frequency, frequency, 0.24, { vol: 0.36, type: 'triangle', attack: 0.008 });
  },
  baa() { tone(520, 430, 0.55, { vol: 0.3, type: 'sawtooth', vib: 11, attack: 0.05 }); },
  drum() {
    tone(145, 59, 0.18, { vol: 0.48, attack: 0.006 });
    noise(0.09, 1100, 240, { vol: 0.2 });
  },
  click() { tone(2400, 1800, 0.04, { vol: 0.25, type: 'square' }); tone(2600, 2000, 0.04, { vol: 0.2, type: 'square', at: 0.07 }); },
  pop(n = 0) { tone(420 + n * 90, 760 + n * 90, 0.12, { vol: 0.4 }); },
  ping() { tone(1500, 1480, 0.5, { vol: 0.3 }); tone(1500, 1480, 0.4, { vol: 0.12, at: 0.22 }); },
  boing(n = 0) { tone(240 + Math.min(n, 8) * 22, 520 + Math.min(n, 8) * 30, 0.2, { vol: 0.45, type: 'triangle' }); },
  splash(p = 1) { noise(0.55 * p + 0.15, 2400, 500, { vol: 0.5 * p, q: 0.7 }); },
  spout(p = 1) { noise(0.9 * p + 0.3, 900, 4200, { vol: 0.4, q: 0.6, type: 'highpass' }); },
  hoot(v = 1, pitch = 1) { tone(370 * pitch, 330 * pitch, 0.34, { vol: 0.5 * v, vib: 5, attack: 0.05 }); tone(360 * pitch, 300 * pitch, 0.5, { vol: 0.5 * v, vib: 5, attack: 0.05, at: 0.4 }); },
  squeak(p = 1) { tone(1900 * p, 2900 * p, 0.09, { vol: 0.25 }); tone(2200 * p, 3100 * p, 0.09, { vol: 0.2, at: 0.13 }); },
  song(p = 1) { tone(150 * p, 420 * p, 0.9, { vol: 0.45, vib: 4, attack: 0.2 }); tone(420 * p, 190 * p, 0.9, { vol: 0.4, vib: 3, attack: 0.2, at: 0.75 }); },
  chime() { [660, 880, 1320].forEach((f, i) => tone(f, f, 0.5, { vol: 0.22, at: i * 0.12 })); },
  right() { [784, 1047, 1319].forEach((f, i) => tone(f, f, 0.28, { vol: 0.3, at: i * 0.09, type: 'triangle' })); },
  wrong() { tone(196, 150, 0.16, { vol: 0.4, type: 'square' }); tone(185, 140, 0.2, { vol: 0.4, type: 'square', at: 0.2 }); },
  unsure() { tone(520, 420, 0.25, { vol: 0.25, type: 'triangle' }); },
  win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, f, 0.3, { vol: 0.28, at: i * 0.1, type: 'triangle' })); },
};
