import * as THREE from 'three';
import { ANOMALY_COLORS, NORMAL_COLORS, PLAYER1_COLORS, PLAYER2_COLORS, SPECIAL_COLORS } from '../game/blockStyle';
import { PALETTE_COLORS, sharedUniforms } from './cells';
import { invertSpec, themeForLevel, THEMES, type ThemeSpec } from './levelThemes';

/**
 * Live theme state every renderer piece reads: block palette (PALETTE_COLORS, recoloured in place so
 * locked blocks follow), shared uniforms for the frame and haze, and plain values for the rest.
 * ThemeDirector crossfades all of it towards the current level's ThemeSpec.
 */

/** Uniforms shared by every board's frame and haze material (same objects, so one write updates all). */
export const themeUniforms = {
  uFrameColor: { value: new THREE.Color() },
  uFrameColor2: { value: new THREE.Color() },
  uFrameSpeed: { value: 1 },
  uFrameBlink: { value: 0 },
  uFrameAggro: { value: 0 },
  uFrameRainbow: { value: 0 },
  uMistColor: { value: new THREE.Color() },
  uMistGlow: { value: new THREE.Color() },
};

const C = () => new THREE.Color();
export const themeState = {
  grid: C(),
  gridOpacity: 0.35,
  back: C(),
  backOpacity: 0.8,
  sparks: [C(), C(), C(), C(), C()],
  glitch: [C(), C()] as [THREE.Color, THREE.Color],
  flash: { level: C(), clear: C(), quad: C(), overdrive: C(), chain: C() },
  bg: { base: C(), a: C(), b: C(), themeMix: 0, pulse: 0, bubbles: 0, shapes: 0, mono: 0, invert: 0 },
  bloom: 1,
  /** the light side of level 5 is showing (additive effects switch to normal blending) */
  inverted: false,
};

type InvertListener = (inverted: boolean) => void;
const invertListeners = new Set<InvertListener>();
/** Called (now and whenever it changes) with whether the light/inverted look is on; returns an unsubscribe. */
export function onInvert(fn: InvertListener): () => void {
  invertListeners.add(fn);
  fn(themeState.inverted);
  return () => invertListeners.delete(fn);
}

const GROUPS: [keyof Pick<ThemeSpec, 'solo' | 'special' | 'p1' | 'p2' | 'anomaly'>, number][] = [
  ['solo', NORMAL_COLORS.length],
  ['special', SPECIAL_COLORS.length],
  ['p1', PLAYER1_COLORS.length],
  ['p2', PLAYER2_COLORS.length],
  ['anomaly', ANOMALY_COLORS.length],
];

/** every colour of a spec, in a fixed order (palette first, in BLOCK_PALETTE order) */
function colorsOf(t: ThemeSpec): string[] {
  const out: string[] = [];
  for (const [k, n] of GROUPS) for (let i = 0; i < n; i++) out.push(t[k][i % t[k].length]);
  out.push(t.frame, t.frame2, t.grid, t.back, t.mist, t.mistGlow, t.fog, t.bgBase, t.bgA, t.bgB, ...t.sparks.slice(0, 5), ...t.glitch);
  return out;
}

function numbersOf(t: ThemeSpec): number[] {
  const f = t.frameAnim, b = t.bgFx;
  return [f.speed, f.blink, f.aggro, f.rainbow, t.gridOpacity, t.backOpacity, t.fogDark, t.themeMix,
    b.pulse, b.bubbles, b.shapes, b.mono, b.invert, t.beatGlow, t.bloom];
}

const PALETTE_N = GROUPS.reduce((a, [, n]) => a + n, 0);

export class ThemeDirector {
  /** spec currently aimed at */
  spec: ThemeSpec = THEMES.ORIGINAL;
  level = 1;
  private hue: number | null = null;
  private curC: THREE.Color[];
  private tgtC: THREE.Color[];
  private curN: number[];
  private tgtN: number[];
  /** crossfade speed (1/s) */
  private rate = 3;

  constructor() {
    this.tgtC = colorsOf(this.spec).map((c) => new THREE.Color(c));
    this.curC = this.tgtC.map((c) => c.clone());
    this.tgtN = numbersOf(this.spec);
    this.curN = [...this.tgtN];
    this.aim(this.spec, 0);
    this.write();
  }

  /**
   * Switch to the theme of game level `level`. `solo`: single player (slight random variation of
   * the themed levels). `instant` skips the crossfade.
   */
  setLevel(level: number, { solo = true, instant = false } = {}) {
    if (level === this.level && !instant) return;
    this.level = level;
    const { spec, hue } = themeForLevel(level, { solo, prevHue: this.hue });
    if (hue !== null) this.hue = hue;
    this.aim(spec, instant ? 0 : 2.6);
  }

  /** level 5: the next piece flips the whole game between white-on-black and black-on-white */
  flip() {
    if (!this.spec.flipOnSpawn) return;
    this.aim(invertSpec(this.spec), 16);
  }

  private aim(spec: ThemeSpec, rate: number) {
    this.spec = spec;
    this.rate = rate;
    colorsOf(spec).forEach((c, i) => this.tgtC[i].set(c));
    this.tgtN = numbersOf(spec);
    if (rate <= 0) {
      this.curC.forEach((c, i) => c.copy(this.tgtC[i]));
      this.curN = [...this.tgtN];
    }
    // flash colours snap, so the level-up flash already shows the new theme
    const f = themeState.flash;
    f.level.set(spec.flash.level);
    f.clear.set(spec.flash.clear);
    f.quad.set(spec.flash.quad);
    f.overdrive.set(spec.flash.overdrive);
    f.chain.set(spec.flash.chain);
    if (themeState.inverted !== !!spec.inverted) {
      themeState.inverted = !!spec.inverted;
      for (const fn of invertListeners) fn(themeState.inverted);
    }
    this.applyCss(spec);
  }

  private applyCss(spec: ThemeSpec) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement.style;
    root.setProperty('--cyan', spec.ui.cyan);
    root.setProperty('--magenta', spec.ui.magenta);
    root.setProperty('--lime', spec.ui.lime);
    root.setProperty('--violet', spec.ui.violet);
    document.body.classList.toggle('theme-invert', !!spec.inverted);
    document.body.dataset.theme = spec.id;
  }

  update(dt: number) {
    const k = this.rate <= 0 ? 1 : 1 - Math.exp(-dt * this.rate);
    for (let i = 0; i < this.curC.length; i++) this.curC[i].lerp(this.tgtC[i], k);
    for (let i = 0; i < this.curN.length; i++) this.curN[i] += (this.tgtN[i] - this.curN[i]) * k;
    this.write();
  }

  /** push current values to their destinations */
  private write() {
    const c = this.curC, n = this.curN;
    for (let i = 0; i < PALETTE_N; i++) PALETTE_COLORS[i]?.copy(c[i]);
    let j = PALETTE_N;
    const u = themeUniforms;
    u.uFrameColor.value.copy(c[j++]);
    u.uFrameColor2.value.copy(c[j++]);
    themeState.grid.copy(c[j++]);
    themeState.back.copy(c[j++]);
    u.uMistColor.value.copy(c[j++]);
    u.uMistGlow.value.copy(c[j++]);
    sharedUniforms.uFogColor.value.copy(c[j++]);
    const bg = themeState.bg;
    bg.base.copy(c[j++]);
    bg.a.copy(c[j++]);
    bg.b.copy(c[j++]);
    for (const s of themeState.sparks) s.copy(c[j++]);
    themeState.glitch[0].copy(c[j++]);
    themeState.glitch[1].copy(c[j++]);
    let m = 0;
    u.uFrameSpeed.value = n[m++];
    u.uFrameBlink.value = n[m++];
    u.uFrameAggro.value = n[m++];
    u.uFrameRainbow.value = n[m++];
    themeState.gridOpacity = n[m++];
    themeState.backOpacity = n[m++];
    sharedUniforms.uFogDark.value = n[m++];
    bg.themeMix = n[m++];
    bg.pulse = n[m++];
    bg.bubbles = n[m++];
    bg.shapes = n[m++];
    bg.mono = n[m++];
    bg.invert = n[m++];
    sharedUniforms.uBeatGlow.value = n[m++];
    themeState.bloom = n[m++];
  }
}
