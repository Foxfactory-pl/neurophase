import { ANOMALY_COLORS, NORMAL_COLORS, PLAYER1_COLORS, PLAYER2_COLORS, SPECIAL_COLORS } from '../game/blockStyle';

/**
 * Level themes (classic + co-op): every level re-colours the whole game – blocks, board, background,
 * frame animation, effects and HUD. Pure data (hex strings, no three.js) so it can be unit-tested;
 * ThemeDirector (theme.ts) turns a spec into render state and crossfades between specs.
 *
 *   1   the original look
 *   2   CLUB    – very dark, crimson/violet, hard glow + blinking, background throbs on the beat
 *   3   TOXIC   – acid green, bubbles rising in steps on the beat, aggressive frame
 *   4   CANDY   – happy and colourful, bouncing shapes, rainbow frame
 *   5   MONO    – white glowing shapes on black; flips to black shapes on white with every new piece
 *   6+  a random strong hue in a few shades (never the same as the level before)
 *
 * Co-op gets two distinct per-player palettes in every theme (p1 / p2); single-player draws from
 * `solo` and gets a slight random variation of the themed levels each time they come up.
 */

export interface ThemeSpec {
  id: string;
  /** block colours per palette (cycled to fill each palette's slots) */
  solo: string[];
  p1: string[];
  p2: string[];
  /** exotic (tier 3) and anomaly (tier 4) blocks: must stay distinct from the rest */
  special: string[];
  anomaly: string[];
  /** board frame: two colours it flows between, and how it animates */
  frame: string;
  frame2: string;
  frameAnim: { speed: number; blink: number; aggro: number; rainbow: number };
  grid: string;
  gridOpacity: number;
  /** glass behind the well */
  back: string;
  backOpacity: number;
  /** haze over the far end of the well: base and glow */
  mist: string;
  mistGlow: string;
  /** colour the top of the well fades into, and how much it darkens there */
  fog: string;
  fogDark: number;
  /** background: base and the two accent colours; themeMix 0 = the original drifting hues */
  bgBase: string;
  bgA: string;
  bgB: string;
  themeMix: number;
  /** background extras, 0..1 each */
  bgFx: { pulse: number; bubbles: number; shapes: number; mono: number; invert: number };
  /** how hard blocks throb with the beat (1 = original) */
  beatGlow: number;
  /** bloom multiplier */
  bloom: number;
  /** effect colours */
  sparks: string[];
  glitch: [string, string];
  flash: { level: string; clear: string; quad: string; overdrive: string; chain: string };
  /** HUD / banner CSS colours (--cyan, --magenta, --lime, --violet) */
  ui: { cyan: string; magenta: string; lime: string; violet: string };
  /** level 5: polarity flips with every new piece (see invertSpec) */
  flipOnSpawn?: boolean;
  /** this is the light (inverted) side: HUD switches to dark text, additive effects to normal blending */
  inverted?: boolean;
}

// ── colour helpers (sRGB hex ↔ HSL) ─────────────────────────────
export function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h, s, l];
}

export function hsl(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360;
  s = Math.min(1, Math.max(0, s));
  l = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

const shiftHex = (hex: string, dh: number, ds = 0, dl = 0) => {
  const [h, s, l] = hexToHsl(hex);
  return hsl(h + dh, s + ds, l + dl);
};

// ── the themes ──────────────────────────────────────────────────
const ORIGINAL: ThemeSpec = {
  id: 'original',
  solo: [...NORMAL_COLORS],
  p1: [...PLAYER1_COLORS],
  p2: [...PLAYER2_COLORS],
  special: [...SPECIAL_COLORS],
  anomaly: [...ANOMALY_COLORS],
  frame: '#5a7dff',
  frame2: '#5a7dff',
  frameAnim: { speed: 1, blink: 0, aggro: 0, rainbow: 0 },
  grid: '#2a3a8a',
  gridOpacity: 0.35,
  back: '#02010a',
  backOpacity: 0.8,
  mist: '#1b1842',
  mistGlow: '#5a4dff',
  fog: '#504b7c',
  fogDark: 0.3,
  bgBase: '#000000',
  bgA: '#7d5cff',
  bgB: '#00eaff',
  themeMix: 0,
  bgFx: { pulse: 0, bubbles: 0, shapes: 0, mono: 0, invert: 0 },
  beatGlow: 1,
  bloom: 1,
  sparks: ['#bfffff', '#00fff0', '#ffffff', '#b6ff3a', '#ff1fbf'],
  glitch: ['#00fff0', '#ff1fbf'],
  flash: { level: '#7d5cff', clear: '#00eaff', quad: '#ffffff', overdrive: '#ff2bd6', chain: '#ff2bd6' },
  ui: { cyan: '#00eaff', magenta: '#ff2bd6', lime: '#b4ff2e', violet: '#7d5cff' },
};

const CLUB: ThemeSpec = {
  id: 'club',
  solo: ['#ff1f4f', '#d4002a', '#ff2e88', '#b0124f', '#ff4060', '#9a0f3a', '#e0206a', '#ff5a7a'],
  p1: ['#ff1f4f', '#d4002a', '#ff4060', '#b0124f', '#ff5a7a'],
  p2: ['#7a3cff', '#5a20e0', '#9a5cff', '#4630c8', '#b07cff'],
  special: ['#ffd84a', '#ffe680', '#fff0a0', '#ffc020', '#ffb000'],
  anomaly: ['#00fff0', '#40ffd0', '#00e0ff'],
  frame: '#ff1040',
  frame2: '#7a00ff',
  frameAnim: { speed: 1.6, blink: 1, aggro: 0, rainbow: 0 },
  grid: '#4a0a20',
  gridOpacity: 0.45,
  back: '#030001',
  backOpacity: 0.88,
  mist: '#12000a',
  mistGlow: '#ff1040',
  fog: '#2a0614',
  fogDark: 0.45,
  bgBase: '#010000',
  bgA: '#ff0030',
  bgB: '#6a00ff',
  themeMix: 1,
  bgFx: { pulse: 1, bubbles: 0, shapes: 0, mono: 0, invert: 0 },
  beatGlow: 2.6,
  bloom: 1.2,
  sparks: ['#ffd0d8', '#ff1f4f', '#ffffff', '#ff2e88', '#7a3cff'],
  glitch: ['#ff1050', '#5a3cff'],
  flash: { level: '#ff1040', clear: '#ff2e88', quad: '#ffffff', overdrive: '#7a00ff', chain: '#ffd84a' },
  ui: { cyan: '#ff2e5a', magenta: '#b030ff', lime: '#ffd84a', violet: '#ff1040' },
};

const TOXIC: ThemeSpec = {
  id: 'toxic',
  solo: ['#7dff1a', '#39ff14', '#b6ff00', '#00ff6a', '#5cff8a', '#c8ff3a', '#2be05a', '#9dff5c'],
  p1: ['#39ff14', '#7dff1a', '#00e65c', '#b6ff00', '#5cff5c'],
  p2: ['#c040ff', '#ff3df0', '#9a2cff', '#e070ff', '#ff60c0'],
  special: ['#ffe600', '#ffb000', '#ff8a00', '#fff04a', '#ffcc00'],
  anomaly: ['#ff2bd6', '#d040ff', '#ff4aa0'],
  frame: '#7dff1a',
  frame2: '#ffe600',
  frameAnim: { speed: 2.2, blink: 0, aggro: 1, rainbow: 0 },
  grid: '#1f5a10',
  gridOpacity: 0.4,
  back: '#010500',
  backOpacity: 0.85,
  mist: '#061a04',
  mistGlow: '#5cff1a',
  fog: '#14401a',
  fogDark: 0.3,
  bgBase: '#000300',
  bgA: '#39ff14',
  bgB: '#b6ff00',
  themeMix: 1,
  bgFx: { pulse: 0, bubbles: 1, shapes: 0, mono: 0, invert: 0 },
  beatGlow: 1.6,
  bloom: 1.05,
  sparks: ['#e0ffd0', '#39ff14', '#ffffff', '#ffe600', '#b6ff00'],
  glitch: ['#39ff14', '#ff2bd6'],
  flash: { level: '#39ff14', clear: '#b6ff00', quad: '#ffffff', overdrive: '#ffe600', chain: '#ff2bd6' },
  ui: { cyan: '#5cff1a', magenta: '#ffe600', lime: '#b6ff00', violet: '#2bd95a' },
};

const CANDY: ThemeSpec = {
  id: 'candy',
  solo: ['#ff4f6a', '#ffb020', '#ffe14a', '#4fe07a', '#3ac8ff', '#6a7dff', '#c06aff', '#ff6ad0', '#ff8a3a', '#40f0d0'],
  p1: ['#ff4f6a', '#ffb020', '#ffe14a', '#ff8a3a', '#ff6ad0'],
  p2: ['#3ac8ff', '#4fe07a', '#6a7dff', '#c06aff', '#40f0d0'],
  special: ['#fff6c0', '#ffffff', '#ffe9a0', '#fff0e0', '#ffd8f0'],
  anomaly: ['#a6ff1a', '#5cff5c', '#d4ff3a'],
  frame: '#ff6ad0',
  frame2: '#3ac8ff',
  frameAnim: { speed: 1.3, blink: 0, aggro: 0, rainbow: 1 },
  grid: '#4a3a7a',
  gridOpacity: 0.4,
  back: '#0a0616',
  backOpacity: 0.78,
  mist: '#201040',
  mistGlow: '#ff6ad0',
  fog: '#5a3a8a',
  fogDark: 0.2,
  bgBase: '#06021a',
  bgA: '#ff6ad0',
  bgB: '#3ac8ff',
  themeMix: 1,
  bgFx: { pulse: 0, bubbles: 0, shapes: 1, mono: 0, invert: 0 },
  beatGlow: 1.4,
  bloom: 1,
  sparks: ['#ff4f6a', '#ffe14a', '#4fe07a', '#3ac8ff', '#c06aff'],
  glitch: ['#ff6ad0', '#3ac8ff'],
  flash: { level: '#ffe14a', clear: '#3ac8ff', quad: '#ffffff', overdrive: '#ff6ad0', chain: '#4fe07a' },
  ui: { cyan: '#3ac8ff', magenta: '#ff6ad0', lime: '#ffe14a', violet: '#c06aff' },
};

/** dark side of level 5: white glowing shapes on black (P2 grey) */
const MONO: ThemeSpec = {
  id: 'mono',
  solo: ['#ffffff', '#f0f0f0', '#e6e6e6', '#fafafa', '#dcdcdc', '#ffffff'],
  p1: ['#ffffff', '#f2f2f2', '#e6e6e6', '#fafafa', '#ececec'],
  p2: ['#8a8a8a', '#9a9a9a', '#7a7a7a', '#a4a4a4', '#909090'],
  special: ['#ffd27a', '#ffc04a', '#ffe0a0', '#ffb84a', '#ffd890'],
  anomaly: ['#ff3040', '#ff5050', '#e02030'],
  frame: '#ffffff',
  frame2: '#8a8a8a',
  frameAnim: { speed: 1, blink: 0.4, aggro: 0, rainbow: 0 },
  grid: '#3a3a3a',
  gridOpacity: 0.35,
  back: '#000000',
  backOpacity: 0.88,
  mist: '#0a0a0a',
  mistGlow: '#ffffff',
  fog: '#202020',
  fogDark: 0.35,
  bgBase: '#000000',
  bgA: '#ffffff',
  bgB: '#a0a0a0',
  themeMix: 1,
  bgFx: { pulse: 0, bubbles: 0, shapes: 0, mono: 1, invert: 0 },
  beatGlow: 1.8,
  bloom: 1.2,
  sparks: ['#ffffff', '#e0e0e0', '#ffffff', '#b0b0b0', '#ffffff'],
  glitch: ['#ffffff', '#707070'],
  flash: { level: '#ffffff', clear: '#ffffff', quad: '#ffffff', overdrive: '#ffffff', chain: '#ffffff' },
  ui: { cyan: '#ffffff', magenta: '#bdbdbd', lime: '#ffffff', violet: '#9a9a9a' },
  flipOnSpawn: true,
};

/** light side of level 5: almost black shapes on white (P2 stays grey) */
const MONO_LIGHT: ThemeSpec = {
  ...MONO,
  id: 'mono-light',
  solo: ['#0a0a0a', '#141414', '#1e1e1e', '#050505', '#262626', '#101010'],
  p1: ['#0a0a0a', '#161616', '#202020', '#050505', '#121212'],
  p2: ['#7a7a7a', '#868686', '#6e6e6e', '#929292', '#808080'],
  special: ['#d08a10', '#c07000', '#e09a20', '#b86a00', '#d89020'],
  anomaly: ['#e01020', '#ff2030', '#c00818'],
  frame: '#000000',
  frame2: '#505050',
  grid: '#9a9a9a',
  gridOpacity: 0.5,
  back: '#f2f2f2',
  backOpacity: 0.9,
  mist: '#ffffff',
  mistGlow: '#000000',
  fog: '#e8e8e8',
  fogDark: 0,
  bgFx: { pulse: 0, bubbles: 0, shapes: 0, mono: 1, invert: 1 },
  beatGlow: 1,
  // bloom would pick up the whole white room and grey out the black blocks
  bloom: 0,
  sparks: ['#000000', '#202020', '#404040', '#000000', '#606060'],
  glitch: ['#000000', '#8a8a8a'],
  flash: { level: '#000000', clear: '#000000', quad: '#000000', overdrive: '#000000', chain: '#000000' },
  // HUD keeps the white look and is drawn as a negative (body.theme-invert in styles.css)
  inverted: true,
};

/** Level 5's other side for the current one (dark ↔ light). Others are returned unchanged. */
export function invertSpec(t: ThemeSpec): ThemeSpec {
  if (!t.flipOnSpawn) return t;
  return t.inverted ? MONO : MONO_LIGHT;
}

/** strong hues for level 6+ (degrees) */
export const PRIMARY_HUES = [355, 25, 50, 125, 180, 215, 270, 315];

/** Level 6+: one strong hue in a few shades; P2 takes the complementary hue. */
export function primaryTheme(hue: number, rng: () => number): ThemeSpec {
  const shades = (h: number, n: number) =>
    Array.from({ length: n }, (_, i) => hsl(h + (rng() - 0.5) * 18, 0.72 + rng() * 0.28, 0.42 + (i / Math.max(1, n - 1)) * 0.3));
  const comp = hue + 180;
  const greenish = hue >= 60 && hue <= 170;
  const warm = hue < 70 || hue > 330;
  const fx = Math.floor(rng() * 3);
  return {
    id: `primary-${Math.round(hue)}`,
    solo: shades(hue, 7),
    p1: shades(hue, 5),
    p2: shades(comp, 5),
    special: warm ? ['#e0ffff', '#ffffff', '#c8f4ff', '#f0ffff', '#d8ecff'] : ['#fff6c0', '#ffffff', '#ffe9a0', '#fff0e0', '#ffe0b0'],
    anomaly: greenish ? ['#ff2bd6', '#d040ff', '#ff4aa0'] : [...ANOMALY_COLORS],
    frame: hsl(hue, 1, 0.6),
    frame2: hsl(hue + 35, 1, 0.5),
    frameAnim: { speed: 1.4, blink: fx === 0 ? 0.5 : 0, aggro: fx === 1 ? 0.5 : 0, rainbow: 0 },
    grid: hsl(hue, 0.6, 0.22),
    gridOpacity: 0.4,
    back: hsl(hue, 0.8, 0.015),
    backOpacity: 0.84,
    mist: hsl(hue, 0.6, 0.07),
    mistGlow: hsl(hue, 1, 0.6),
    fog: hsl(hue, 0.5, 0.25),
    fogDark: 0.3,
    bgBase: hsl(hue, 0.8, 0.01),
    bgA: hsl(hue, 1, 0.55),
    bgB: hsl(hue + 40, 1, 0.5),
    themeMix: 1,
    bgFx: { pulse: fx === 0 ? 0.45 : 0, bubbles: fx === 1 ? 0.45 : 0, shapes: 0, mono: 0, invert: 0 },
    beatGlow: 1.5,
    bloom: 1.05,
    sparks: [hsl(hue, 1, 0.85), hsl(hue, 1, 0.6), '#ffffff', hsl(hue + 30, 1, 0.6), hsl(comp, 1, 0.6)],
    glitch: [hsl(hue, 1, 0.6), hsl(comp, 1, 0.6)],
    flash: { level: hsl(hue, 1, 0.6), clear: hsl(hue + 20, 1, 0.65), quad: '#ffffff', overdrive: hsl(comp, 1, 0.6), chain: hsl(hue - 30, 1, 0.6) },
    ui: { cyan: hsl(hue, 1, 0.62), magenta: hsl(hue + 40, 1, 0.6), lime: hsl(hue - 40, 1, 0.62), violet: hsl(hue, 0.9, 0.45) },
  };
}

/** Slight random hue/lightness variation of a theme (single player): every colour shifts together. */
export function varyTheme(t: ThemeSpec, rng: () => number): ThemeSpec {
  // mono: only lightness wiggles, it must stay black and white
  const mono = t.bgFx.mono > 0;
  const dh = mono ? 0 : (rng() - 0.5) * 24;
  const dl = (rng() - 0.5) * 0.06;
  const blocks = (xs: string[]) => xs.map((c) => shiftHex(c, dh, 0, dl));
  const all = (c: string) => shiftHex(c, dh);
  return {
    ...t,
    solo: blocks(t.solo),
    frame: all(t.frame),
    frame2: all(t.frame2),
    grid: all(t.grid),
    mistGlow: all(t.mistGlow),
    bgA: all(t.bgA),
    bgB: all(t.bgB),
    sparks: t.sparks.map(all),
    ui: { cyan: all(t.ui.cyan), magenta: all(t.ui.magenta), lime: all(t.ui.lime), violet: all(t.ui.violet) },
  };
}

/**
 * Theme for a game level. `prevHue` is the hue level 6+ picked last time (to avoid repeats);
 * the returned `hue` is what this level picked (null below level 6).
 */
export function themeForLevel(
  level: number,
  opts: { solo: boolean; rng?: () => number; prevHue?: number | null },
): { spec: ThemeSpec; hue: number | null } {
  const rng = opts.rng ?? Math.random;
  if (level <= 1) return { spec: ORIGINAL, hue: null };
  if (level >= 6) {
    const choices = PRIMARY_HUES.filter((h) => h !== opts.prevHue);
    const hue = choices[Math.floor(rng() * choices.length) % choices.length];
    return { spec: primaryTheme(hue, rng), hue };
  }
  const base = [CLUB, TOXIC, CANDY, MONO][level - 2];
  return { spec: opts.solo ? varyTheme(base, rng) : base, hue: null };
}

export const THEMES = { ORIGINAL, CLUB, TOXIC, CANDY, MONO, MONO_LIGHT };
