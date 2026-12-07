import { MusicPlayer, type MusicSignals } from './music';
import { TempoMap } from './tempo';

export const SFX_NAMES = [
  'move', 'rotate', 'blocked', 'softdrop', 'lock', 'harddrop',
  'clear1', 'clear2', 'clear3', 'clear4', 'overdrive', 'comboend', 'levelup', 'drop', 'drop_small', 'gameover',
  'ui_move', 'ui_select', 'anomaly', 'glitch', 'morph', 'chain',
] as const;
export type SfxName = (typeof SFX_NAMES)[number];

const SFX_GAIN: Partial<Record<SfxName, number>> = {
  drop: 0.7, move: 0.35, softdrop: 0.3, rotate: 0.45, blocked: 0.4, ui_move: 0.35,
  anomaly: 0.45, glitch: 0.22, morph: 0.4, chain: 0.55,
};

export interface Volumes {
  master: number;
  music: number;
  sfx: number;
}

/**
 * Owns the AudioContext, buses, music player and SFX buffers.
 * Also provides the beat clock; if music is unavailable it falls back to a
 * performance.now() clock driven by the same tempo map so the game still grooves.
 */
export class AudioSystem {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly musicBus: GainNode;
  readonly sfxBus: GainNode;
  readonly analyser: AnalyserNode;
  music: MusicPlayer | null = null;
  private sfx = new Map<SfxName, AudioBuffer>();
  private fftData: Uint8Array<ArrayBuffer>;
  private fallbackTempo = new TempoMap([{ t: 0, bpm: 128 }]);
  private fallbackStart = performance.now();
  private pausedAt: number | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.musicBus = this.ctx.createGain();
    this.sfxBus = this.ctx.createGain();
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 4;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.7;
    this.fftData = new Uint8Array(this.analyser.frequencyBinCount);
    this.musicBus.connect(this.analyser);
    this.musicBus.connect(this.master);
    this.sfxBus.connect(this.master);
    this.master.connect(comp).connect(this.ctx.destination);
  }

  async load(onProgress?: (p: number) => void) {
    let done = 0;
    const total = SFX_NAMES.length + 1;
    const tick = () => onProgress?.(++done / total);
    const sfxJobs = SFX_NAMES.map(async (n) => {
      try {
        const r = await fetch(`audio/sfx/${n}.wav`);
        this.sfx.set(n, await this.ctx.decodeAudioData(await r.arrayBuffer()));
      } catch (e) {
        console.warn('sfx failed', n, e);
      }
      tick();
    });
    const musicJob = (async () => {
      try {
        this.music = await MusicPlayer.load(this.ctx, 'audio/music/manifest.json', this.musicBus);
        this.music.setLevel(1, 0);
        await this.music.preload();
      } catch (e) {
        console.warn('music unavailable, using fallback clock', e);
        this.music = null;
      }
      tick();
    })();
    await Promise.all([...sfxJobs, musicJob]);
  }

  /** Must be called from a user gesture on mobile. */
  async unlock() {
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  setVolumes(v: Volumes) {
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(v.master, t, 0.02);
    this.musicBus.gain.setTargetAtTime(v.music, t, 0.02);
    this.sfxBus.gain.setTargetAtTime(v.sfx, t, 0.02);
  }

  /**
   * `delay`: seconds from now until the sound should be *heard*; output latency is subtracted
   * so it lands with visuals timed off beat() (which is latency-compensated too).
   */
  play(name: SfxName, opts: { gain?: number; rate?: number; pan?: number; delay?: number } = {}) {
    const buf = this.sfx.get(name);
    if (!buf || this.ctx.state !== 'running') return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    const g = this.ctx.createGain();
    g.gain.value = (opts.gain ?? 1) * (SFX_GAIN[name] ?? 0.8);
    let node: AudioNode = src.connect(g);
    if (opts.pan) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = opts.pan;
      node = node.connect(p);
    }
    node.connect(this.sfxBus);
    if (opts.delay) {
      const lat = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? this.ctx.baseLatency ?? 0;
      src.start(this.ctx.currentTime + Math.max(0, opts.delay - lat));
    } else src.start();
  }

  /** Start the song from the top, on the level 1 tracks. */
  startMusic() {
    this.fallbackStart = performance.now();
    this.pausedAt = null;
    this.music?.setLevel(1, 0);
    this.music?.start();
  }

  stopMusic() {
    this.music?.stop();
  }

  pause() {
    this.pausedAt = performance.now();
    this.ctx.suspend().catch(() => {});
  }

  resume() {
    if (this.pausedAt !== null) this.fallbackStart += performance.now() - this.pausedAt;
    this.pausedAt = null;
    this.ctx.resume().catch(() => {});
  }

  beat(): number {
    if (this.music?.isPlaying && this.ctx.state === 'running') return this.music.beat();
    const now = this.pausedAt ?? performance.now();
    return this.fallbackTempo.beatAt((now - this.fallbackStart) / 1000);
  }

  bpm(): number {
    return this.music?.isPlaying ? this.music.bpm() : 128;
  }

  /** Level-up drop on the music: drums duck + filter sweep for `beats` beats. */
  levelDrop(beats: number) {
    this.music?.drop((beats * 60) / this.bpm());
  }

  /** Crossfade to the level tracks for game level `level` (same song position; base layers untouched). */
  setMusicLevel(level: number, fade?: number) {
    this.music?.setLevel(level, fade);
  }

  setSignals(s: MusicSignals) {
    this.music?.setSignals(s);
  }

  /** 0..1 energy in low / mid / high bands, for visuals. */
  bands(): [number, number, number] {
    this.analyser.getByteFrequencyData(this.fftData);
    const d = this.fftData;
    const avg = (a: number, b: number) => {
      let s = 0;
      for (let i = a; i < b; i++) s += d[i];
      return s / (b - a) / 255;
    };
    return [avg(1, 6), avg(6, 40), avg(40, 120)];
  }
}
