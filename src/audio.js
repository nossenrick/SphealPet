// Audio engine: optional local sound samples (cry1.wav / cry2.wav) + light WebAudio foley.
let ctx = null;
let enabled = true;
let cryBuffers = [];
let pendingRaw = [];
let activeCry = null;
let lastCryIdx = -1;

export const setSound = (v) => { enabled = !!v; };

function ac() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export async function loadCries(arrayBuffers) {
  if (!arrayBuffers || !arrayBuffers.length) return;
  pendingRaw = arrayBuffers.map((b) => b.slice(0));
  try {
    const c = ac();
    const decoded = await Promise.all(pendingRaw.map((b) => c.decodeAudioData(b.slice(0))));
    cryBuffers = decoded;
    pendingRaw = [];
  } catch {
    // Will retry decoding on first user gesture if AudioContext wasn't ready
  }
}

async function ensureDecoded() {
  if (cryBuffers.length || !pendingRaw.length) return;
  const raw = pendingRaw; pendingRaw = [];
  try {
    const c = ac();
    cryBuffers = await Promise.all(raw.map((b) => c.decodeAudioData(b.slice(0))));
  } catch {}
}

function playCry({ rateMin = 0.96, rateMax = 1.05, vol = 0.52 } = {}) {
  if (!enabled) return true;
  if (!cryBuffers.length) { ensureDecoded(); return false; }
  const c = ac();
  // Avoid overlapping cries if user clicks rapidly
  if (activeCry) {
    try { activeCry.stop(); } catch {}
    activeCry = null;
  }
  let idx = Math.floor(Math.random() * cryBuffers.length);
  if (cryBuffers.length > 1 && idx === lastCryIdx) idx = (idx + 1) % cryBuffers.length;
  lastCryIdx = idx;

  const src = c.createBufferSource();
  src.buffer = cryBuffers[idx];
  src.playbackRate.value = rateMin + Math.random() * (rateMax - rateMin);
  const g = c.createGain();
  g.gain.value = vol;
  src.connect(g); g.connect(c.destination);
  src.onended = () => { if (activeCry === src) activeCry = null; };
  activeCry = src;
  src.start();
  return true;
}

function tone({ f0, f1, dur = 0.2, type = 'sine', vol = 0.18, vib = 0, delay = 0 }) {
  if (!enabled) return;
  const c = ac(), t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
  if (vib) {
    const l = c.createOscillator(), lg = c.createGain();
    l.frequency.value = 24; lg.gain.value = vib; l.connect(lg); lg.connect(o.frequency); l.start(t); l.stop(t + dur);
  }
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}
function noise({ dur = 0.06, vol = 0.2, freq = 1800, delay = 0 }) {
  if (!enabled) return;
  const c = ac(), t = c.currentTime + delay;
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const s = c.createBufferSource(); s.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.8;
  const g = c.createGain(); g.gain.value = vol;
  s.connect(f); f.connect(g); g.connect(c.destination); s.start(t);
}
const r = (a, b) => a + Math.random() * (b - a);

export const sfx = {
  // The public build uses the synthesized fallback.
  squeak() {
    if (playCry({ rateMin: 0.96, rateMax: 1.05, vol: 0.55 })) return;
    const b = r(620, 820);
    tone({ f0: b, f1: b * 1.7, dur: 0.12, vol: 0.16, vib: 25 });
    tone({ f0: b * 1.7, f1: b * 1.1, dur: 0.16, vol: 0.14, vib: 25, delay: 0.1 });
  },
  hop() { tone({ f0: 260, f1: 520, dur: 0.1, type: 'triangle', vol: 0.09 }); },
  land() { tone({ f0: 180, f1: 70, dur: 0.12, type: 'sine', vol: 0.16 }); },
  clap() { noise({ dur: 0.055, vol: 0.30, freq: 1950 }); tone({ f0: 360, f1: 150, dur: 0.055, type: 'triangle', vol: 0.09 }); },
  rollStep() { tone({ f0: r(150, 190), f1: r(95, 120), dur: 0.10, type: 'sine', vol: 0.08 }); },
  pop() { tone({ f0: 500, f1: 1100, dur: 0.09, type: 'sine', vol: 0.16 }); },
  plop() { tone({ f0: 660, f1: 310, dur: 0.11, type: 'sine', vol: 0.14 }); tone({ f0: 340, f1: 520, dur: 0.08, type: 'sine', vol: 0.10, delay: 0.08 }); },
  yawn() { tone({ f0: 420, f1: 220, dur: 0.5, vol: 0.08, vib: 10 }); },
  wake() {
    if (playCry({ rateMin: 1.04, rateMax: 1.10, vol: 0.45 })) return;
    tone({ f0: 500, f1: 900, dur: 0.1, vol: 0.14 });
    tone({ f0: 900, f1: 700, dur: 0.12, vol: 0.12, delay: 0.09 });
  },
};
