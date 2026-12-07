import { TempoMap, type TempoPoint } from './tempo';

/**
 * Layered, segment-streamed music player.
 *
 * Every layer (stem) is split into segments of `segmentSeconds`. Segment i is scheduled at
 * songStart + i * segmentSeconds with sample accuracy, so all layers stay locked together and
 * memory stays bounded even for a 30-minute track. Each segment file may carry `pad` seconds of
 * extra audio on both sides (tools/segment-stems.mjs does this) which is trimmed at playback –
 * that hides codec priming/padding so lossy segments join gaplessly.
 *
 * Layer gain is driven by game signals through a simple rule:
 *   gain = volume * max(base, ramp(progress), ramp(combo), ramp(danger))
 * where ramp([a, b]) goes 0→1 as the signal goes a→b.
 *
 * Level tracks: a layer with `levels` is only heard while the music level (setLevel) is one of
 * them; a layer without is heard on every level (e.g. the kick). All layers share one clock, so a
 * level's track always comes in at the same song position as the base layers. Levels above the
 * highest one any layer names use that highest level's tracks. Silent level layers are not
 * streamed; the next level's layers are kept fetched so switching is instant.
 */

export interface LayerGainRule {
  base?: number;
  progress?: [number, number];
  combo?: [number, number];
  danger?: [number, number];
}

export interface LayerDef {
  id: string;
  volume?: number;
  segments: string[];
  gain?: LayerGainRule;
  /** game levels this layer plays on; omitted = every level */
  levels?: number[];
}

export interface MusicManifest {
  tempo: TempoPoint[];
  loop?: boolean;
  segmentSeconds: number;
  pad?: number;
  layers: LayerDef[];
}

export interface MusicSignals {
  progress: number;
  combo: number;
  danger: number;
}

const LOOKAHEAD_SEGMENTS = 2;
const FILTER_OPEN = 20000;
/** Resting cutoff of the dynamic "tone" low-pass: a gentle haze while nothing pushes the mix. */
const TONE_BASE = 3000;
/** Lift (see filterLift) at which the tone filter is fully open: small, so a slight push clears it. */
const TONE_FULL_LIFT = 0.15;

/** Synthetic stereo hall impulse: decaying noise, slightly darker towards the tail. */
function makeImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const a = 0.25 + 0.7 * t; // more smoothing (darker) as it decays
      lp = lp * a + (Math.random() * 2 - 1) * (1 - a);
      d[i] = lp * Math.pow(1 - t, decay) * 2.2;
    }
  }
  return buf;
}

/** Gain rule for one layer, before its `volume`: max(base, ramp(progress), ramp(combo), ramp(danger)); 1 with no rule. */
export function layerGain(def: LayerDef, s: MusicSignals): number {
  const ramp = (v: number, r?: [number, number]) =>
    r ? Math.min(1, Math.max(0, (v - r[0]) / Math.max(1e-6, r[1] - r[0]))) : 0;
  const g = def.gain;
  return g ? Math.max(g.base ?? 0, ramp(s.progress, g.progress), ramp(s.combo, g.combo), ramp(s.danger, g.danger)) : 1;
}

/**
 * How far the signals push any layer above its resting `base`, 0..1:
 * max over layers of (gain - base) / (1 - base). 0 = nothing overrides the base mix.
 */
export function filterLift(defs: LayerDef[], s: MusicSignals): number {
  let lift = 0;
  for (const def of defs) {
    const base = def.gain?.base ?? 0;
    if (!def.gain || base >= 1) continue;
    lift = Math.max(lift, (layerGain(def, s) - base) / (1 - base));
  }
  return Math.min(1, Math.max(0, lift));
}

/** Tone-filter cutoff for a lift: TONE_BASE at 0, opening (smoothstep, exponential in Hz) to FILTER_OPEN by TONE_FULL_LIFT. */
export function toneCutoff(lift: number): number {
  const x = Math.min(1, Math.max(0, lift / TONE_FULL_LIFT));
  const k = x * x * (3 - 2 * x);
  return TONE_BASE * Math.pow(FILTER_OPEN / TONE_BASE, k);
}

/** Highest level any layer is tagged with (0 = no level tracks). */
export function maxLayerLevel(defs: LayerDef[]): number {
  return Math.max(0, ...defs.flatMap((d) => d.levels ?? []));
}

/** Music level used for a game level: levels past the last tagged one reuse its tracks. */
export function musicLevelFor(defs: LayerDef[], level: number): number {
  const max = maxLayerLevel(defs);
  return max ? Math.max(1, Math.min(level, max)) : level;
}

/** Whether a layer is heard at music level `level` (null = every layer, e.g. the library mixer). */
export function layerOnLevel(def: LayerDef, level: number | null): boolean {
  return level === null || !def.levels?.length || def.levels.includes(level);
}

/** Layers ducked by drop(): matched by id. */
const DRUM_LAYER = /drum|kick|perc|beat|hat|snare/i;

interface Layer {
  def: LayerDef;
  gain: GainNode;
  /** level gate after `gain`: 1 while the layer's level is on, crossfaded by setLevel() */
  gate: GainNode;
  /** extra gain stage after `gate`, used by drop() so setSignals() can't fight it */
  duck: GainNode;
  buffers: Map<number, AudioBuffer>;
  loading: Map<number, Promise<AudioBuffer | null>>;
  /** heard on the current level */
  on: boolean;
  /** still sounding until this context time (fading out after its level ended) */
  audibleUntil: number;
  /** fetched ahead (the next level's tracks) though not playing */
  warm: boolean;
  sources: AudioBufferSourceNode[];
}

/** seconds of the level crossfade */
const LEVEL_FADE = 2;

export class MusicPlayer {
  readonly tempo: TempoMap;
  readonly out: GainNode;
  /** low-pass on the whole mix, swept by drop() */
  private filter: BiquadFilterNode;
  /** gentle low-pass in series before `filter`, steered by setSignals(); drop() never touches it */
  private tone: BiquadFilterNode;
  /** reverb send after the filter, swelled by drop() */
  private reverbSend: GainNode;
  private layers: Layer[];
  private segCount: number;
  private seg: number;
  private pad: number;
  private trackSeconds: number;
  private beatsPerLoop: number;

  private playing = false;
  private songStart = 0;
  /** index (absolute, across loops) of the next segment to schedule */
  private nextSeg = 0;
  private schedTimer = 0;
  /** current music level; null = every layer on */
  private level: number | null = null;

  constructor(
    private ctx: AudioContext,
    private manifest: MusicManifest,
    private baseUrl: string,
    destination: AudioNode,
  ) {
    this.tempo = new TempoMap(manifest.tempo);
    this.seg = manifest.segmentSeconds;
    this.pad = manifest.pad ?? 0;
    this.segCount = Math.max(...manifest.layers.map((l) => l.segments.length));
    this.trackSeconds = this.segCount * this.seg;
    this.beatsPerLoop = this.tempo.beatAt(this.trackSeconds);
    this.out = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = FILTER_OPEN;
    this.filter.Q.value = 0.7;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = FILTER_OPEN;
    this.tone.Q.value = 0.5;
    this.out.connect(this.tone).connect(this.filter).connect(destination);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0;
    const verb = ctx.createConvolver();
    verb.buffer = makeImpulse(ctx, 3.2, 2.6);
    this.filter.connect(this.reverbSend).connect(verb).connect(destination);
    this.layers = manifest.layers.map((def) => {
      const gain = ctx.createGain();
      const gate = ctx.createGain();
      const duck = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(gate).connect(duck).connect(this.out);
      return { def, gain, gate, duck, buffers: new Map(), loading: new Map(), on: true, audibleUntil: 0, warm: false, sources: [] };
    });
  }

  /** whether a layer must be scheduled right now */
  private live(l: Layer) {
    return l.on || l.audibleUntil > this.ctx.currentTime;
  }

  /** whether a layer's segments should be fetched */
  private wanted(l: Layer) {
    return this.live(l) || l.warm;
  }

  /**
   * Switch to the tracks of game level `level` (null = all layers, e.g. a mixer). Layers of the
   * new level fade in at the current song position, the old level's fade out; untagged layers
   * keep playing untouched. `fade` 0 switches instantly (use before start()).
   */
  setLevel(level: number | null, fade = LEVEL_FADE) {
    const lv = level === null ? null : musicLevelFor(this.layerDefs, level);
    if (lv === this.level) {
      this.markWarm();
      return;
    }
    this.level = lv;
    const t = this.ctx.currentTime;
    for (const l of this.layers) {
      const on = layerOnLevel(l.def, lv);
      if (on === l.on) continue;
      l.on = on;
      const g = l.gate.gain;
      g.cancelScheduledValues(t);
      if (fade <= 0 || !this.playing) {
        g.setValueAtTime(on ? 1 : 0, t);
        l.audibleUntil = 0;
        if (!on) this.stopLayer(l, t);
      } else {
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(on ? 1 : 0, t + fade);
        if (on) this.joinNow(l);
        else {
          l.audibleUntil = t + fade;
          this.stopLayer(l, t + fade + 0.05);
        }
      }
    }
    this.markWarm();
  }

  /** the next level's layers stay fetched so its switch is instant */
  private markWarm() {
    const next = this.level === null ? null : musicLevelFor(this.layerDefs, this.level + 1);
    for (const l of this.layers) l.warm = next !== null && !l.on && layerOnLevel(l.def, next);
    if (this.playing) {
      const idx = this.currentSegIndex();
      for (const l of this.layers) if (l.warm) for (let a = 0; a <= 1; a++) this.fetchSeg(l, (idx + a) % this.segCount);
    }
  }

  private stopLayer(l: Layer, at: number) {
    const old = l.sources;
    l.sources = [];
    for (const s of old) {
      try {
        s.stop(at);
      } catch {
        /* already stopped */
      }
    }
  }

  /** segment index (within the loop) playing now */
  private currentSegIndex() {
    const abs = Math.max(0, Math.floor((this.ctx.currentTime - this.songStart) / this.seg));
    return abs % this.segCount;
  }

  /** a layer that just came on joins every segment already scheduled, from the current position */
  private joinNow(l: Layer) {
    if (!this.playing) return;
    const now = this.ctx.currentTime;
    const loop = this.manifest.loop !== false;
    for (let abs = Math.max(0, Math.floor((now - this.songStart) / this.seg)); abs < this.nextSeg; abs++) {
      if (!loop && abs >= this.segCount) break;
      this.scheduleLayerSeg(l, abs);
    }
  }

  private scheduleLayerSeg(layer: Layer, abs: number) {
    const idx = abs % this.segCount;
    const when = this.songStart + abs * this.seg;
    if (!layer.on && when >= layer.audibleUntil) return; // fading out: nothing past the fade
    const buf = layer.buffers.get(idx);
    if (buf) this.playSeg(layer, buf, when);
    else {
      // not ready: join late (still in sync) once decoded
      this.fetchSeg(layer, idx).then((b) => {
        if (b && this.playing && this.live(layer) && when + this.seg > this.ctx.currentTime) this.playSeg(layer, b, when);
      });
    }
  }

  static async load(ctx: AudioContext, url: string, destination: AudioNode): Promise<MusicPlayer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`music manifest ${res.status}`);
    const manifest = (await res.json()) as MusicManifest;
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    return new MusicPlayer(ctx, manifest, base, destination);
  }

  /** Fetch + decode the first segments so start() is instant. */
  async preload() {
    const ls = this.layers.filter((l) => this.wanted(l));
    await Promise.all(ls.map((l) => this.fetchSeg(l, 0)));
    if (this.segCount > 1) ls.forEach((l) => this.fetchSeg(l, 1));
  }

  private fetchSeg(layer: Layer, i: number): Promise<AudioBuffer | null> {
    if (i >= layer.def.segments.length) return Promise.resolve(null);
    const cached = layer.buffers.get(i);
    if (cached) return Promise.resolve(cached);
    let p = layer.loading.get(i);
    if (!p) {
      p = fetch(this.baseUrl + layer.def.segments[i])
        .then((r) => {
          if (!r.ok) throw new Error(`${r.status}`);
          return r.arrayBuffer();
        })
        .then((ab) => this.ctx.decodeAudioData(ab))
        .then((buf) => {
          layer.buffers.set(i, buf);
          layer.loading.delete(i);
          return buf;
        })
        .catch((err) => {
          console.warn('music segment failed', layer.def.id, i, err);
          layer.loading.delete(i);
          return null;
        });
      layer.loading.set(i, p);
    }
    return p;
  }

  get isPlaying() {
    return this.playing;
  }

  /** Start from the top of the track (restarts if already playing). */
  start(fadeIn = 0.6) {
    this.stop(0.05);
    this.playing = true;
    this.songStart = this.ctx.currentTime + 0.12;
    this.nextSeg = 0;
    this.out.gain.cancelScheduledValues(this.ctx.currentTime);
    this.out.gain.setValueAtTime(0, this.ctx.currentTime);
    this.out.gain.linearRampToValueAtTime(1, this.songStart + fadeIn);
    this.resetDrop();
    const t = this.ctx.currentTime;
    for (const l of this.layers) {
      l.gate.gain.cancelScheduledValues(t);
      l.gate.gain.setValueAtTime(l.on ? 1 : 0, t);
      l.audibleUntil = 0;
    }
    this.schedule();
    this.schedTimer = window.setInterval(() => this.schedule(), 500);
  }

  stop(fade = 0.8) {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.schedTimer);
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + fade);
    for (const l of this.layers) this.stopLayer(l, t + fade + 0.05);
  }

  private schedule() {
    if (!this.playing) return;
    const now = this.ctx.currentTime;
    const loop = this.manifest.loop !== false;
    while (this.songStart + this.nextSeg * this.seg < now + this.seg * LOOKAHEAD_SEGMENTS) {
      const abs = this.nextSeg;
      if (!loop && abs >= this.segCount) break;
      const idx = abs % this.segCount;
      for (const layer of this.layers) if (this.live(layer)) this.scheduleLayerSeg(layer, abs);
      this.nextSeg++;
      // evict and prefetch (silent layers of other levels hold nothing)
      for (const layer of this.layers) {
        const want = this.wanted(layer);
        for (const k of layer.buffers.keys()) {
          const dist = (idx - k + this.segCount) % this.segCount;
          if (!want || (dist > 1 && dist < this.segCount - LOOKAHEAD_SEGMENTS)) layer.buffers.delete(k);
        }
        if (want) for (let a = 1; a <= LOOKAHEAD_SEGMENTS; a++) this.fetchSeg(layer, (idx + a) % this.segCount);
      }
    }
  }

  private playSeg(layer: Layer, buf: AudioBuffer, when: number) {
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(layer.gain);
    const now = this.ctx.currentTime;
    let offset = this.pad;
    let dur = Math.min(this.seg, buf.duration - this.pad);
    let at = when;
    if (at < now) {
      const late = now - at + 0.02;
      offset += late;
      dur -= late;
      at += late;
      if (dur <= 0) return;
    }
    src.start(at, offset, dur);
    if (!layer.on && layer.audibleUntil > 0) src.stop(Math.max(at, layer.audibleUntil) + 0.05);
    layer.sources.push(src);
    src.onended = () => {
      const i = layer.sources.indexOf(src);
      if (i >= 0) layer.sources.splice(i, 1);
      src.disconnect();
    };
  }

  /** Seconds of song elapsed as heard (compensates output latency). */
  songTime(): number {
    if (!this.playing) return 0;
    const lat = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? this.ctx.baseLatency ?? 0;
    return this.ctx.currentTime - lat - this.songStart;
  }

  /** Continuous beat position (keeps counting across loops). */
  beat(): number {
    const t = this.songTime();
    if (t < 0) return this.tempo.beatAt(t);
    const loops = Math.floor(t / this.trackSeconds);
    return loops * this.beatsPerLoop + this.tempo.beatAt(t - loops * this.trackSeconds);
  }

  bpm(): number {
    const t = Math.max(0, this.songTime()) % this.trackSeconds;
    return this.tempo.bpmAt(t);
  }

  /**
   * Level-up "drop": drum layers dip to `drumLevel`, the mix closes behind a resonant
   * low-pass, then both come back by the end of `seconds`.
   */
  drop(seconds: number, { drumLevel = 0.12, cutoff = 420, reverb = 0.85 } = {}) {
    const t = this.ctx.currentTime;
    const end = t + Math.max(0.3, seconds);
    const release = Math.min(0.6, seconds * 0.3);
    for (const l of this.layers) {
      if (!DRUM_LAYER.test(l.def.id)) continue;
      const g = l.duck.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(drumLevel, t + 0.06);
      g.setValueAtTime(drumLevel, end - release);
      g.linearRampToValueAtTime(1, end);
    }
    const f = this.filter.frequency;
    f.cancelScheduledValues(t);
    f.setValueAtTime(Math.max(40, f.value), t);
    f.exponentialRampToValueAtTime(cutoff, t + 0.18);
    f.setValueAtTime(cutoff, end - release);
    f.exponentialRampToValueAtTime(FILTER_OPEN, end);
    const q = this.filter.Q;
    q.cancelScheduledValues(t);
    q.setValueAtTime(q.value, t);
    q.linearRampToValueAtTime(5, t + 0.18);
    q.setValueAtTime(5, end - release);
    q.linearRampToValueAtTime(0.7, end);
    // reverb swells in with the filter and drains out after it reopens (the tail rings on)
    const w = this.reverbSend.gain;
    w.cancelScheduledValues(t);
    w.setValueAtTime(w.value, t);
    w.linearRampToValueAtTime(reverb, t + 0.25);
    w.setValueAtTime(reverb, end - release);
    w.linearRampToValueAtTime(0, end + 0.4);
  }

  private resetDrop() {
    const t = this.ctx.currentTime;
    for (const l of this.layers) {
      l.duck.gain.cancelScheduledValues(t);
      l.duck.gain.setValueAtTime(1, t);
    }
    this.filter.frequency.cancelScheduledValues(t);
    this.filter.frequency.setValueAtTime(FILTER_OPEN, t);
    this.filter.Q.cancelScheduledValues(t);
    this.filter.Q.setValueAtTime(0.7, t);
    this.reverbSend.gain.cancelScheduledValues(t);
    this.reverbSend.gain.setValueAtTime(0, t);
  }

  /** Smoothly steer layer volumes from game state. */
  setSignals(s: MusicSignals, smoothing = 0.6) {
    for (const l of this.layers) this.setLayerGain(l.def.id, layerGain(l.def, s) * (l.def.volume ?? 1), smoothing);
    this.setToneLift(filterLift(this.layers.filter((l) => l.on).map((l) => l.def), s));
  }

  /** Steer the tone filter from a lift (0 = resting haze, ≥TONE_FULL_LIFT = open). Opens fast, closes slowly. */
  setToneLift(lift: number) {
    const f = this.tone.frequency;
    const target = toneCutoff(lift);
    f.cancelScheduledValues(this.ctx.currentTime);
    f.setTargetAtTime(target, this.ctx.currentTime, target > f.value ? 0.08 : 0.6);
  }

  /** Layer definitions in manifest order. */
  get layerDefs(): LayerDef[] {
    return this.layers.map((l) => l.def);
  }

  /** Set one layer's gain directly (used by the library mixer; setSignals overrides it). */
  setLayerGain(id: string, value: number, smoothing = 0.06) {
    const l = this.layers.find((x) => x.def.id === id);
    if (l) l.gain.gain.setTargetAtTime(value, this.ctx.currentTime, smoothing / 3);
  }
}
