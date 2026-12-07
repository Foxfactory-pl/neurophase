#!/usr/bin/env node
/**
 * Generates placeholder audio procedurally (no samples, no deps):
 *   public/audio/music/placeholder/*.wav   – seamless 8-bar loops @ 128 BPM: an always-on kick, the
 *                                            level 1 percussion + synth, and one demo stem per level 2–6
 *   public/audio/music/manifest.json       – layer + tempo manifest (level layers tagged with "levels")
 *   public/audio/sfx/*.wav                              – sound effects
 *
 * Replace with real audio later: see tools/segment-stems.mjs and README.
 *
 * Pass sfx names to (re)generate only those, leaving music and other sfx alone:
 *   node tools/gen-placeholder-audio.mjs anomaly glitch morph
 * or only the music (stems + manifest):
 *   node tools/gen-placeholder-audio.mjs --music
 */
import fs from 'node:fs';
import path from 'node:path';

const SR = 44100;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MUSIC = path.join(ROOT, 'public/audio/music');
const SFX = path.join(ROOT, 'public/audio/sfx');
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith('--'));
/** --music: (re)generate only the music placeholders and manifest, leave the sfx alone */
const MUSIC_ONLY = process.argv.includes('--music');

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

function kickLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const k = kick();
  for (let b = 0; b < BARS * 4; b++) mixWrap(L, R, at(b), k, 1.0);
  return normalize([L, R]);
}

/** level 1 percussion: the original drum loop without its kick */
function percLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const oh = hat(0.18, 22), ch = hat(0.05, 90), cl = clap();
  for (let b = 0; b < BARS * 4; b++) {
    mixWrap(L, R, at(b + 0.5), oh, 0.35, 0.15);
    if (b % 2 === 1) mixWrap(L, R, at(b), cl, 0.55, -0.1);
    for (let s = 0; s < 4; s++) if (s !== 2) mixWrap(L, R, at(b + s / 4), ch, s % 2 ? 0.18 : 0.1, 0.4);
  }
  // little fill on the last bar
  for (let s = 0; s < 4; s++) mixWrap(L, R, at(BARS * 4 - 1 + s / 4), cl, 0.25 + s * 0.08, 0);
  return normalize([L, R]);
}

/** resonant state-variable low-pass; cutoff(t) in Hz, res 0..~0.95 */
function svfLP(x, cutoff, res) {
  let low = 0, band = 0;
  const q = 2 - 2 * res;
  for (let i = 0; i < x.length; i++) {
    const f = 2 * Math.sin((Math.PI * Math.min(cutoff(i / SR), SR / 7)) / SR);
    low += f * band;
    const high = x[i] - low - q * band;
    band += f * high;
    x[i] = low;
  }
  return x;
}

const saw = (freq, len, env = 8) => {
  let ph = 0;
  return render(len, (t) => {
    ph = (ph + freq / SR) % 1;
    return (ph * 2 - 1) * Math.min(1, t / 0.002) * Math.exp(-t * env);
  });
};
const sine = (freq, len, decay) => render(len, (t) => Math.sin(2 * Math.PI * freq * t) * Math.min(1, t / 0.002) * Math.exp(-t * decay));
const ride = () => onePoleHP(render(0.4, (t) => (rnd() * 0.6 + Math.sin(2 * Math.PI * 5200 * t) * 0.3) * Math.exp(-t * 9)), 5000);

/** stereo delay (ping-pong-ish) */
function stereoDelay(L, R, beats, fb) {
  const d = at(beats);
  for (let i = 0; i < N; i++) {
    const j = (i - d + N) % N;
    L[i] += R[j] * fb;
    R[i] += L[j] * fb;
  }
}

/** level 2: dark club – distorted rolling bass, metallic offbeats, heavy clap, ominous stabs */
function clubLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const cl = clap(), oh = hat(0.12, 30), ch = hat(0.03, 120);
  const roots = [33, 33, 31, 34]; // A1 A1 G1 Bb1
  for (let b = 0; b < BARS * 4; b++) {
    const root = roots[Math.floor(b / 8) % 4];
    for (let s = 1; s < 4; s++) {
      const v = saw(mtof(root + (s === 3 ? 12 : 0)), BEAT / 4 * 0.9, 14);
      svfLP(v, (t) => 300 + 2200 * Math.exp(-t * 30), 0.7);
      for (let i = 0; i < v.length; i++) v[i] = sat(v[i] * 3) * 0.6;
      mixWrap(L, R, at(b + s / 4), v, 0.5, 0);
    }
    mixWrap(L, R, at(b + 0.5), oh, 0.3, 0.3);
    for (let s = 0; s < 4; s++) mixWrap(L, R, at(b + s / 4), ch, 0.08 + (s % 2) * 0.06, -0.35);
    if (b % 2 === 1) mixWrap(L, R, at(b), cl, 0.7, 0);
    if (b % 8 === 0) {
      for (const m of [57, 58, 64]) mixWrap(L, R, at(b), supersaw(mtof(m), BEAT * 1.5, { voices: 5, detune: 0.02, cutoff: 1400, env: [0.01, 0.4, 0.3, 0.6] }), 0.18, (m - 60) / 6);
    }
  }
  stereoDelay(L, R, 0.75, 0.25);
  return normalize([L, R], 0.82);
}

/** level 3: toxic acid – squelchy resonant 303-ish line, 16th hats, snare */
function toxicLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const cl = clap(), ch = hat(0.04, 100), oh = hat(0.15, 25);
  const line = [40, 40, 52, 40, 43, 40, 55, 47, 40, 52, 40, 45, 40, 43, 52, 50]; // E minor-ish
  const accent = [1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0];
  for (let s = 0; s < BARS * 16; s++) {
    const i = s % 16;
    const sweep = 0.5 + 0.5 * Math.sin((s / (BARS * 16)) * Math.PI * 4);
    const v = saw(mtof(line[i]), BEAT / 4 * (accent[i] ? 0.95 : 0.6), 6);
    svfLP(v, (t) => 250 + (900 + 2600 * sweep) * (accent[i] ? 1.6 : 1) * Math.exp(-t * 18), 0.88);
    for (let k = 0; k < v.length; k++) v[k] = sat(v[k] * 2.2);
    mixWrap(L, R, at(s / 4), v, accent[i] ? 0.42 : 0.3, Math.sin(s * 0.7) * 0.3);
    mixWrap(L, R, at(s / 4), ch, i % 4 === 2 ? 0.2 : 0.1, 0.4);
  }
  for (let b = 0; b < BARS * 4; b++) {
    if (b % 2 === 1) mixWrap(L, R, at(b), cl, 0.6, -0.1);
    mixWrap(L, R, at(b + 0.5), oh, 0.22, -0.3);
  }
  for (let s = 0; s < 8; s++) mixWrap(L, R, at(BARS * 4 - 2 + s / 4), cl, 0.2 + s * 0.06, 0); // snare roll
  stereoDelay(L, R, 0.75, 0.2);
  return normalize([L, R], 0.82);
}

/** level 4: happy jump – major offbeat stabs, bouncy bass, claps, shaker */
function jumpLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const cl = clap(), sh = hat(0.06, 60);
  const chords = [[60, 64, 67], [55, 59, 62], [57, 60, 64], [53, 57, 60]]; // C G Am F
  const roots = [36, 43, 45, 41];
  for (let b = 0; b < BARS * 4; b++) {
    const c = Math.floor(b / 8) % 4;
    for (const [ni, m] of chords[c].entries()) {
      const v = supersaw(mtof(m + 12), BEAT * 0.3, { voices: 7, detune: 0.022, cutoff: 4200, env: [0.002, 0.08, 0.5, 0.08] });
      mixWrap(L, R, at(b + 0.5), v, 0.16, ni - 1);
    }
    const bv = bassVoice(mtof(roots[c] + (b % 2 ? 12 : 0)), BEAT * 0.4);
    mixWrap(L, R, at(b + 0.5), bv, 0.55, 0);
    if (b % 2 === 1) mixWrap(L, R, at(b), cl, 0.6, 0.1);
    for (let s = 0; s < 4; s++) mixWrap(L, R, at(b + s / 4), sh, s % 2 ? 0.16 : 0.07, 0.5);
  }
  // little major-pentatonic lead hook every 2 bars
  const hook = [72, 74, 76, 79, 76, 74, 72, 67];
  for (let bar = 0; bar < BARS; bar += 2)
    hook.forEach((m, i) => mixWrap(L, R, at(bar * 4 + 4 + i / 2), supersaw(mtof(m), BEAT * 0.4, { voices: 3, detune: 0.006, cutoff: 5000, env: [0.002, 0.1, 0.4, 0.1] }), 0.17, 0.2));
  stereoDelay(L, R, 0.75, 0.22);
  return normalize([L, R], 0.82);
}

/** level 5: black & white – minimal: deep sub pulses, glassy pings, ticks */
function monoLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const tick = hat(0.015, 200);
  const pings = [81, 76, 88, 84, 79, 86];
  for (let b = 0; b < BARS * 4; b++) {
    mixWrap(L, R, at(b + 0.5), sine(mtof(33), BEAT * 0.45, 7), 0.8, 0);
    for (let s = 0; s < 4; s++) mixWrap(L, R, at(b + s / 4), tick, s === 2 ? 0.25 : 0.1, s % 2 ? 0.6 : -0.6);
    if (b % 3 === 0) mixWrap(L, R, at(b + 0.75), sine(mtof(pings[(b / 3) % pings.length]), 0.5, 9), 0.3, (b % 2) * 1.2 - 0.6);
  }
  stereoDelay(L, R, 0.75, 0.35);
  return normalize([L, R], 0.8);
}

/** level 6+: driving – D minor supersaw arp, offbeat bass, ride */
function driveLoop() {
  const L = new Float32Array(N), R = new Float32Array(N);
  const rd = ride(), cl = clap();
  const chords = [[62, 65, 69], [58, 62, 65], [60, 64, 67], [57, 61, 64]]; // Dm Bb C A
  const roots = [38, 34, 36, 33];
  for (let c = 0; c < 4; c++) {
    const start = c * 8;
    const arp = [0, 1, 2, 1].map((i) => chords[c][i] + 12);
    for (let s = 0; s < 32; s++) {
      const m = arp[s % 4] + (s % 8 >= 6 ? 12 : 0);
      mixWrap(L, R, at(start + s / 4), supersaw(mtof(m), BEAT / 4 * 0.8, { voices: 5, detune: 0.014, cutoff: 3200 + 1500 * Math.sin(s / 5), env: [0.002, 0.05, 0.4, 0.05] }), 0.26, s % 2 ? 0.5 : -0.5);
    }
    for (let b = 0; b < 8; b++) {
      mixWrap(L, R, at(start + b + 0.5), bassVoice(mtof(roots[c]), BEAT * 0.45), 0.55, 0);
      mixWrap(L, R, at(start + b), rd, 0.18, 0.3);
      if (b % 2 === 1) mixWrap(L, R, at(start + b), cl, 0.5, -0.1);
    }
  }
  stereoDelay(L, R, 0.75, 0.2);
  return normalize([L, R], 0.82);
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

if (!ONLY.length) {
const LEVEL_STEMS = [
  ['l2-club', clubLoop, 2],
  ['l3-toxic', toxicLoop, 3],
  ['l4-jump', jumpLoop, 4],
  ['l5-mono', monoLoop, 5],
  ['l6-drive', driveLoop, 6],
];
writeWav(path.join(MUSIC, 'placeholder/kick.wav'), kickLoop());
writeWav(path.join(MUSIC, 'placeholder/perc.wav'), percLoop());
// the level 1 synth is kept as it is when it already exists
if (!fs.existsSync(path.join(MUSIC, 'placeholder/synth.wav'))) writeWav(path.join(MUSIC, 'placeholder/synth.wav'), synthLoop());
for (const [id, fn] of LEVEL_STEMS) writeWav(path.join(MUSIC, `placeholder/${id}.wav`), fn());

const manifest = {
  $comment:
    'Layered music. All layers play in sync; each layer gain is driven by game signals (progress 0..1, combo count, danger 0..1). Layers with "levels" only play on those game levels (higher levels reuse the highest). See README "Music".',
  tempo: [{ t: 0, bpm: BPM }],
  loop: true,
  segmentSeconds: Number(LOOP_SEC.toFixed(6)),
  pad: 0,
  layers: [
    {
      id: 'kick',
      volume: 0.9,
      segments: ['placeholder/kick.wav'],
      gain: { base: 0.45, progress: [0.05, 0.25], combo: [1, 2] },
    },
    {
      id: 'synth',
      volume: 0.85,
      segments: ['placeholder/synth.wav'],
      gain: { base: 0.55, progress: [0, 0.3], combo: [1, 3] },
      levels: [1],
    },
    {
      id: 'perc',
      volume: 0.9,
      segments: ['placeholder/perc.wav'],
      gain: { base: 0.3, progress: [0.05, 0.25], combo: [1, 2] },
      levels: [1],
    },
    ...LEVEL_STEMS.map(([id, , level]) => ({
      id,
      volume: 0.85,
      segments: [`placeholder/${id}.wav`],
      gain: { base: 0.7, combo: [1, 3] },
      levels: [level],
    })),
  ],
};
fs.writeFileSync(path.join(MUSIC, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('wrote public/audio/music/manifest.json');
}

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
  // level-up "drop": explosion. Soft click + short noise blast, sub boom, light crackle and a rumble
  // whose low-pass closes over time; mild saturation keeps it round rather than harsh.
  drop: (() => {
    const len = 2.6;
    let ph = 0, lp1 = 0, lp2 = 0, crack = 0;
    return render(len, (t) => {
      const n = rnd();
      // blast: bright noise, very fast decay
      const blast = n * Math.exp(-t * 18) * 0.6;
      // rumble: noise through a one-pole LP sweeping 2.5 kHz -> 80 Hz, slow decay
      const fc = 80 + 2400 * Math.exp(-t * 3.5);
      const a = Math.exp((-2 * Math.PI * fc) / SR);
      lp1 = (1 - a) * n + a * lp1;
      lp2 = (1 - a) * lp1 + a * lp2;
      const rumble = lp2 * 3.5 * Math.exp(-t * 1.6);
      // sub boom: 70 -> 24 Hz
      const f = 24 + 46 * Math.exp(-t * 4);
      ph = (ph + f / SR) % 1;
      const boom = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 1.8) * 1.2;
      // crackle: sparse decaying debris pops
      if ((rnd() + 1) / 2 < 0.0008 * Math.exp(-t * 1.8)) crack = (Math.abs(rnd()) * 0.8 + 0.4) * (rnd() < 0 ? -1 : 1);
      crack *= 0.985;
      const click = t < 0.003 ? (1 - t / 0.003) * 0.4 : 0;
      return sat((blast + rumble + boom + crack * 0.3 + click) * 1.1) * Math.min(1, t / 0.0015);
    });
  })(),
  // small hit for the "LEVEL" / number reveal: punchy sub thump + noise snap + short down-zap
  drop_small: (() => {
    let ph = 0;
    const thump = render(0.5, (t) => {
      const f = 42 + 120 * Math.exp(-t * 14);
      ph = (ph + f / SR) % 1;
      return sat(Math.sin(2 * Math.PI * ph) * 2.2) * Math.exp(-t * 7) * Math.min(1, t / 0.002);
    });
    const snap = onePoleHP(render(0.12, (t) => rnd() * Math.exp(-t * 40) * 0.6), 1800);
    const zap = onePoleLP(sweep(0.25, 900, 90, 'saw', 12), 2500);
    return add(thump, snap, delay(zap, 0, 0.35));
  })(),
  gameover: add(
    onePoleLP(sweep(2.0, 440, 55, 'saw', 1.2), 1500),
    onePoleLP(sweep(2.0, 446, 53, 'saw', 1.2), 1500),
    onePoleLP(sweep(2.0, 220, 30, 'square', 1.5), 800),
  ),
  ui_move: sweep(0.04, 1800, 2200, 'sine', 50),
  ui_select: add(chime(84, 0.25, 14), delay(chime(91, 0.25, 14), 0.04)),
  // anomaly spawn: an eerie, unstable sting. Two detuned FM voices bending in opposite directions,
  // ring-modulated, crushed to a low sample rate and chopped by a stuttering gate.
  anomaly: (() => {
    const len = 0.95;
    let p1 = 0, p2 = 0, pm = 0, held = 0, hold = 0, gate = 1, gateLeft = 0;
    return onePoleLP(render(len, (t) => {
      const wob = Math.sin(2 * Math.PI * 7 * t) * 0.04;
      const f1 = 220 * Math.pow(3, t / len) * (1 + wob);
      const f2 = 660 * Math.pow(1 / 3, t / len) * (1 - wob);
      pm = (pm + (f1 * 1.41) / SR) % 1;
      p1 = (p1 + (f1 * (1 + 0.6 * Math.sin(2 * Math.PI * pm))) / SR) % 1;
      p2 = (p2 + f2 / SR) % 1;
      const ring = Math.sin(2 * Math.PI * p1) * (Math.sin(2 * Math.PI * p2) * 0.7 + 0.3 * Math.sign(Math.sin(2 * Math.PI * 41 * t)));
      // sample & hold crusher: ~5.5 kHz, drifting
      if (--hold <= 0) { held = ring; hold = Math.round(6 + 4 * Math.sin(t * 9)); }
      // stutter gate: random 15-45 ms chunks, mostly on
      if (--gateLeft <= 0) { gate = (rnd() + 1) / 2 < 0.8 ? 1 : 0.15; gateLeft = Math.round((0.015 + 0.03 * (rnd() + 1) / 2) * SR); }
      const env = Math.min(1, t / 0.01) * Math.exp(-t * 2.6);
      return sat(held * 1.4) * gate * env;
    }), 6000);
  })(),
  // glitch foreshadowing crackle: very short, choppy bursts of crushed noise and random square blips
  glitch: (() => {
    const len = 0.2;
    let ph = 0, f = 1200, held = 0, hold = 0, seg = 0;
    return onePoleHP(render(len, (t) => {
      if (--seg <= 0) { seg = Math.round((0.008 + 0.02 * (rnd() + 1) / 2) * SR); f = 300 + 3000 * (rnd() + 1) / 2; }
      ph = (ph + f / SR) % 1;
      if (--hold <= 0) { held = rnd(); hold = 3 + Math.round(((rnd() + 1) / 2) * 12); }
      const on = Math.sin(t * 2 * Math.PI * 37) > -0.2 ? 1 : 0;
      const v = (ph < 0.5 ? 0.6 : -0.6) * (seg % 2) + held * 0.7;
      return v * on * Math.exp(-t * 14) * Math.min(1, t / 0.002);
    }), 400);
  })(),
  // shape change: electric zap. Crackling noise burst + a fast falling crushed square + bright snap
  morph: (() => {
    const len = 0.45;
    let ph = 0, held = 0, hold = 0, crack = 0;
    const zap = render(len, (t) => {
      const f = 90 + 2600 * Math.exp(-t * 16);
      ph = (ph + f / SR) % 1;
      if (--hold <= 0) { held = ph < 0.5 ? 1 : -1; hold = 4; }
      if ((rnd() + 1) / 2 < 0.004 * Math.exp(-t * 6)) crack = rnd() < 0 ? -1 : 1;
      crack *= 0.93;
      return (held * 0.55 * Math.exp(-t * 9) + crack * 0.6) * Math.min(1, t / 0.001);
    });
    const snap = onePoleHP(render(0.08, (t) => rnd() * Math.exp(-t * 60)), 2500);
    return onePoleLP(add(zap, snap), 7000);
  })(),
  // chain bonus: bit-crushed stutter arp rising a fifth, with a short noise riser. Played with a
  // higher rate per chain step (main.ts), so it climbs as the chain grows.
  chain: (() => {
    const notes = [79, 79, 86, 91];
    const parts = notes.map((m, i) => {
      let ph = 0, held = 0, hold = 0;
      return delay(render(0.16, (t) => {
        ph = (ph + mtof(m) / SR) % 1;
        if (--hold <= 0) { held = ph < 0.5 ? 1 : -1; hold = 6; }
        return held * 0.5 * Math.exp(-t * 22) * Math.min(1, t / 0.002);
      }), i * 0.055);
    });
    const riser = onePoleHP(render(0.35, (t) => rnd() * (t / 0.35) * 0.25 * Math.exp(-Math.max(0, t - 0.3) * 40)), 4000);
    return onePoleLP(add(...parts, riser), 8000);
  })(),
};
if (!MUSIC_ONLY) for (const [name, x] of Object.entries(sfx)) if (!ONLY.length || ONLY.includes(name)) writeWav(path.join(SFX, `${name}.wav`), mono(x));
