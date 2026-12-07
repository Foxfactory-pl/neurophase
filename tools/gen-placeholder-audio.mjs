#!/usr/bin/env node
/**
 * Generates placeholder audio procedurally (no samples, no deps):
 *   public/audio/music/placeholder/{drums,synth}.wav   – seamless 8-bar loops @ 128 BPM
 *   public/audio/music/manifest.json                    – layer + tempo manifest
 *   public/audio/sfx/*.wav                              – sound effects
 *
 * Replace with real audio later: see tools/segment-stems.mjs and README.
 */
import fs from 'node:fs';
import path from 'node:path';

const SR = 44100;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MUSIC = path.join(ROOT, 'public/audio/music');
const SFX = path.join(ROOT, 'public/audio/sfx');

// ── helpers ─────────────────────────────────────────────────────
let seed = 1337;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function writeWav(file, channels) {
  const n = channels[0].length;
  const nc = channels.length;
  const buf = Buffer.alloc(44 + n * nc * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * nc * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(nc, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * nc * 2, 28);
  buf.writeUInt16LE(nc * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * nc * 2, 40);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < nc; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      buf.writeInt16LE(Math.round(v * 32767), o);
      o += 2;
    }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log('wrote', path.relative(ROOT, file), `${(buf.length / 1024).toFixed(0)} KB`);
}

function normalize(chs, peak = 0.89) {
  let m = 0;
  for (const c of chs) for (const v of c) m = Math.max(m, Math.abs(v));
  if (m > 0) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= peak / m;
  return chs;
}

/** soft clip */
const sat = (x) => Math.tanh(x);

/** add a mono voice into stereo buffers at sample offset, wrapping around (seamless loop) */
function mixWrap(L, R, start, voice, gain = 1, pan = 0) {
  const n = L.length;
  const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < voice.length; i++) {
    const j = (start + i) % n;
    L[j] += voice[i] * gl;
    R[j] += voice[i] * gr;
  }
}

function render(seconds, fn) {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = fn(i / SR, i);
  return out;
}

function onePoleLP(x, cutoff) {
  const a = Math.exp((-2 * Math.PI * cutoff) / SR);
  let y = 0;
  for (let i = 0; i < x.length; i++) x[i] = y = (1 - a) * x[i] + a * y;
  return x;
}
function onePoleHP(x, cutoff) {
  const a = Math.exp((-2 * Math.PI * cutoff) / SR);
  let y = 0, px = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    y = a * (y + v - px);
    px = v;
    x[i] = y;
  }
  return x;
}

// ── drum voices ─────────────────────────────────────────────────
const kick = () => {
  let ph = 0;
  return render(0.45, (t) => {
    const f = 45 + 110 * Math.exp(-t * 28);
    ph += (2 * Math.PI * f) / SR;
    const click = t < 0.004 ? rnd() * (1 - t / 0.004) * 0.6 : 0;
    return sat(1.6 * Math.sin(ph) * Math.exp(-t * 7)) + click;
  });
};
const hat = (len, decay) => onePoleHP(render(len, (t) => rnd() * Math.exp(-t * decay)), 7000);
const clap = () => {
  const x = render(0.3, (t) => {
    const bursts = [0, 0.011, 0.022].reduce((a, o) => a + (t >= o ? Math.exp(-(t - o) * 120) : 0), 0);
    return rnd() * (bursts * 0.5 + Math.exp(-t * 14) * 0.6);
  });
  return onePoleLP(onePoleHP(x, 900), 5000);
};

// ── synth voices ────────────────────────────────────────────────
function supersaw(freq, len, { voices = 5, detune = 0.012, cutoff = 3000, env = [0.005, 0.1, 0.6, 0.15] } = {}) {
  const [a, d, s, r] = env;
  const phases = Array.from({ length: voices }, () => Math.random());
  const x = render(len + r, (t) => {
    let v = 0;
    for (let k = 0; k < voices; k++) {
      const f = freq * (1 + detune * (k - (voices - 1) / 2));
      phases[k] = (phases[k] + f / SR) % 1;
      v += phases[k] * 2 - 1;
    }
    let e;
    if (t < a) e = t / a;
    else if (t < a + d) e = 1 - (1 - s) * ((t - a) / d);
    else if (t < len) e = s;
    else e = s * Math.max(0, 1 - (t - len) / r);
    return (v / voices) * e;
  });
  return onePoleLP(onePoleLP(x, cutoff), cutoff * 1.5);
}

function bassVoice(freq, len) {
  let ph = 0;
  const x = render(len, (t) => {
    ph = (ph + freq / SR) % 1;
    const saw = ph * 2 - 1;
    const sub = Math.sin(2 * Math.PI * ph);
    return (saw * 0.5 + sub * 0.8) * Math.min(1, t / 0.003) * Math.exp(-t * 6);
  });
  return onePoleLP(x, 900);
}

// ── music ───────────────────────────────────────────────────────
const BPM = 128;
const BEAT = 60 / BPM;
const BARS = 8;
const LOOP_SEC = BARS * 4 * BEAT;
const N = Math.round(LOOP_SEC * SR);
const at = (beat) => Math.round(beat * BEAT * SR);

function drumsLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const k = kick(), oh = hat(0.18, 22), ch = hat(0.05, 90), cl = clap();
  for (let b = 0; b < BARS * 4; b++) {
    mixWrap(L, R, at(b), k, 1.0);
    mixWrap(L, R, at(b + 0.5), oh, 0.35, 0.15);
    if (b % 2 === 1) mixWrap(L, R, at(b), cl, 0.55, -0.1);
    for (let s = 0; s < 4; s++) if (s !== 2) mixWrap(L, R, at(b + s / 4), ch, s % 2 ? 0.18 : 0.1, 0.4);
  }
  // little fill on the last bar
  for (let s = 0; s < 4; s++) mixWrap(L, R, at(BARS * 4 - 1 + s / 4), cl, 0.25 + s * 0.08, 0);
  return normalize([L, R]);
}

function synthLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  // A minor trance progression: Am F C G (2 bars each)
  const chords = [
    [57, 60, 64], // Am
    [53, 57, 60], // F
    [48, 52, 55], // C
    [55, 59, 62], // G
  ];
  const roots = [45, 41, 36, 43];
  for (let c = 0; c < 4; c++) {
    const startBeat = c * 8;
    const chord = chords[c];
    // pad, sidechain pumped
    for (const [ni, m] of chord.entries()) {
      const v = supersaw(mtof(m), 8 * BEAT, { voices: 7, detune: 0.018, cutoff: 1800, env: [0.3, 0.5, 0.8, 0.4] });
      for (let i = 0; i < v.length; i++) {
        const tb = (i / SR / BEAT) % 1;
        v[i] *= 0.25 + 0.75 * Math.min(1, tb / 0.45);
      }
      mixWrap(L, R, at(startBeat), v, 0.22, ni - 1);
    }
    // rolling 16th arpeggio
    const arp = [0, 1, 2, 1, 2, 0, 2, 1].map((i) => chord[i] + 12);
    for (let s = 0; s < 32; s++) {
      const m = arp[s % arp.length] + (s % 8 === 7 ? 12 : 0);
      const cutoff = 2200 + 1800 * Math.sin((s / 32) * Math.PI);
      const v = supersaw(mtof(m), BEAT / 4 * 0.7, { voices: 3, detune: 0.008, cutoff, env: [0.002, 0.06, 0.3, 0.05] });
      mixWrap(L, R, at(startBeat + s / 4), v, 0.32, s % 2 ? 0.45 : -0.45);
    }
    // offbeat bass
    for (let b = 0; b < 8; b++) mixWrap(L, R, at(startBeat + b + 0.5), bassVoice(mtof(roots[c]), BEAT * 0.45), 0.5, 0);
  }
  // simple stereo delay on the arp/pad mix
  const d = at(0.75);
  for (let i = 0; i < N; i++) {
    const j = (i - d + N) % N;
    L[i] += R[j] * 0.22;
    R[i] += L[j] * 0.22;
  }
  return normalize([L, R], 0.8);
}

writeWav(path.join(MUSIC, 'placeholder/drums.wav'), drumsLoop());
writeWav(path.join(MUSIC, 'placeholder/synth.wav'), synthLoop());

const manifest = {
  $comment:
    'Layered music. All layers play in sync; each layer gain is driven by game signals (progress 0..1, combo count, danger 0..1). See README "Music".',
  tempo: [{ t: 0, bpm: BPM }],
  loop: true,
  segmentSeconds: Number(LOOP_SEC.toFixed(6)),
  pad: 0,
  layers: [
    {
      id: 'synth',
      volume: 0.85,
      segments: ['placeholder/synth.wav'],
      gain: { base: 0.55, progress: [0, 0.3], combo: [1, 3] },
    },
    {
      id: 'drums',
      volume: 0.9,
      segments: ['placeholder/drums.wav'],
      gain: { base: 0.3, progress: [0.05, 0.25], combo: [1, 2] },
    },
  ],
};
fs.writeFileSync(path.join(MUSIC, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('wrote public/audio/music/manifest.json');

// ── sfx ─────────────────────────────────────────────────────────
const mono = (x) => [normalize([x], 0.8)[0]];
const sweep = (len, f0, f1, shape = 'sine', decay = 4) => {
  let ph = 0;
  return render(len, (t) => {
    const f = f0 * Math.pow(f1 / f0, t / len);
    ph = (ph + f / SR) % 1;
    const w = shape === 'saw' ? ph * 2 - 1 : shape === 'square' ? (ph < 0.5 ? 1 : -1) : Math.sin(2 * Math.PI * ph);
    return w * Math.exp(-t * decay) * Math.min(1, t / 0.003);
  });
};
const add = (...xs) => {
  const n = Math.max(...xs.map((x) => x.length));
  const o = new Float32Array(n);
  for (const x of xs) for (let i = 0; i < x.length; i++) o[i] += x[i];
  return o;
};
const delay = (x, sec, g = 1) => {
  const d = Math.round(sec * SR);
  const o = new Float32Array(x.length + d);
  for (let i = 0; i < x.length; i++) o[i + d] = x[i] * g;
  return o;
};
const chime = (m, len = 0.6, decay = 6) =>
  add(sweep(len, mtof(m), mtof(m), 'sine', decay), delay(sweep(len, mtof(m + 12), mtof(m + 12), 'sine', decay * 1.5), 0, 0.4));

const sfx = {
  move: onePoleLP(sweep(0.05, 2400, 1800, 'square', 60), 5000),
  rotate: onePoleLP(sweep(0.09, 700, 1600, 'saw', 25), 4000),
  blocked: onePoleLP(sweep(0.12, 110, 80, 'square', 20), 900),
  softdrop: onePoleLP(sweep(0.04, 500, 300, 'sine', 50), 3000),
  step: onePoleHP(render(0.03, (t) => rnd() * Math.exp(-t * 160)), 3000),
  lock: add(onePoleLP(sweep(0.18, 180, 60, 'sine', 18), 2000), onePoleHP(render(0.04, (t) => rnd() * Math.exp(-t * 90) * 0.5), 2500)),
  harddrop: add(
    onePoleLP(render(0.22, (t) => rnd() * (t / 0.22) * 0.5), 3500),
    delay(add(sweep(0.35, 140, 40, 'sine', 9), onePoleLP(render(0.2, (t) => rnd() * Math.exp(-t * 25)), 1800)), 0.12),
  ),
  clear1: add(chime(76), delay(chime(83), 0.06, 0.8)),
  clear2: add(chime(76), delay(chime(80), 0.05), delay(chime(83), 0.1), delay(chime(88), 0.15, 0.8)),
  clear3: add(...[76, 80, 83, 88, 92].map((m, i) => delay(chime(m, 0.8), i * 0.045))),
  clear4: add(
    ...[72, 76, 79, 84, 88, 91, 96].map((m, i) => delay(chime(m, 1.0, 4), i * 0.04)),
    onePoleHP(render(1.2, (t) => rnd() * Math.exp(-t * 3) * 0.25), 4000),
  ),
  overdrive: add(onePoleLP(sweep(1.0, 200, 3200, 'saw', 1.5), 5000), onePoleHP(render(1.0, (t) => rnd() * (t / 1.0) * 0.3), 3000)),
  comboend: onePoleLP(sweep(0.6, 1600, 120, 'saw', 3), 2500),
  levelup: add(...[69, 72, 76, 81, 84, 88].map((m, i) => delay(chime(m, 0.5, 5), i * 0.07))),
  gameover: add(
    onePoleLP(sweep(2.0, 440, 55, 'saw', 1.2), 1500),
    onePoleLP(sweep(2.0, 446, 53, 'saw', 1.2), 1500),
    onePoleLP(sweep(2.0, 220, 30, 'square', 1.5), 800),
  ),
  ui_move: sweep(0.04, 1800, 2200, 'sine', 50),
  ui_select: add(chime(84, 0.25, 14), delay(chime(91, 0.25, 14), 0.04)),
};
for (const [name, x] of Object.entries(sfx)) writeWav(path.join(SFX, `${name}.wav`), mono(x));
