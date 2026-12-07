/**
 * Graphics quality settings: a preset (low / medium / high) plus the individual knobs it sets.
 * Changing a knob by hand turns the preset into 'custom'. Pure data + helpers (no three.js),
 * so the UI and tests can use it; GameRenderer.applyGraphics() turns it into render state.
 */

export type Quality = 'low' | 'medium' | 'high' | 'custom';
export type Detail3 = 'full' | 'simple' | 'off';
export type Amount3 = 'high' | 'low' | 'off';

export interface GraphicsSettings {
  quality: Quality;
  /** fraction of the device pixel ratio (capped at 2) the scene is rendered at */
  resolution: number;
  /** glow around bright blocks */
  bloom: boolean;
  /** lens warp, chromatic aberration, scanlines, grain, flashes */
  postfx: boolean;
  /** tunnel/nebula behind the board */
  background: Detail3;
  particles: Amount3;
  /** drifting haze over the top of the well */
  mist: boolean;
}

type Knobs = Omit<GraphicsSettings, 'quality'>;

export const GRAPHICS_PRESETS: Record<Exclude<Quality, 'custom'>, Knobs> = {
  high: { resolution: 1, bloom: true, postfx: true, background: 'full', particles: 'high', mist: true },
  medium: { resolution: 0.75, bloom: true, postfx: true, background: 'simple', particles: 'low', mist: true },
  low: { resolution: 0.5, bloom: false, postfx: false, background: 'simple', particles: 'low', mist: false },
};

/** Options each knob cycles through in the menu (in order), with their labels. */
export const GRAPHICS_CHOICES: { [K in keyof GraphicsSettings]: { values: GraphicsSettings[K][]; labels: string[] } } = {
  quality: { values: ['low', 'medium', 'high'], labels: ['LOW', 'MEDIUM', 'HIGH'] },
  resolution: { values: [0.5, 0.75, 1], labels: ['50%', '75%', '100%'] },
  bloom: { values: [false, true], labels: ['OFF', 'ON'] },
  postfx: { values: [false, true], labels: ['OFF', 'ON'] },
  background: { values: ['off', 'simple', 'full'], labels: ['OFF', 'SIMPLE', 'FULL'] },
  particles: { values: ['off', 'low', 'high'], labels: ['OFF', 'LOW', 'HIGH'] },
  mist: { values: [false, true], labels: ['OFF', 'ON'] },
};

export const isGraphicsKey = (k: string): k is keyof GraphicsSettings => k in GRAPHICS_CHOICES;

/** First-run guess: phones/tablets and low-core machines start on medium. */
export function defaultGraphics(env: { coarse?: boolean; cores?: number } = detectEnv()): GraphicsSettings {
  const weak = !!env.coarse || (env.cores ?? 8) <= 4;
  const quality = weak ? 'medium' : 'high';
  return { quality, ...GRAPHICS_PRESETS[quality] };
}

function detectEnv() {
  if (typeof window === 'undefined') return {};
  return { coarse: window.matchMedia?.('(pointer: coarse)').matches, cores: navigator.hardwareConcurrency };
}

/** which preset these knobs match, or 'custom' */
export function matchPreset(g: Knobs): Quality {
  for (const [name, p] of Object.entries(GRAPHICS_PRESETS) as [Exclude<Quality, 'custom'>, Knobs][]) {
    if ((Object.keys(p) as (keyof Knobs)[]).every((k) => p[k] === g[k])) return name;
  }
  return 'custom';
}

/** Takes stored (possibly stale or hand-edited) values; drops anything invalid back to `base`. */
export function sanitizeGraphics(raw: unknown, base: GraphicsSettings = defaultGraphics()): GraphicsSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  for (const k of Object.keys(GRAPHICS_CHOICES) as (keyof GraphicsSettings)[]) {
    if (k === 'quality') continue;
    const v = src[k];
    if ((GRAPHICS_CHOICES[k].values as unknown[]).includes(v)) (out as Record<string, unknown>)[k] = v;
  }
  out.quality = matchPreset(out);
  return out;
}

/** Step knob `key` one option left/right (wrapping). Setting the preset applies all its knobs. */
export function stepGraphics(g: GraphicsSettings, key: keyof GraphicsSettings, dir: -1 | 1): GraphicsSettings {
  const { values } = GRAPHICS_CHOICES[key] as { values: unknown[] };
  const cur = values.indexOf(g[key]);
  // from 'custom' (not in the list) step to the nearest end
  const i = cur < 0 ? (dir > 0 ? 0 : values.length - 1) : (cur + dir + values.length) % values.length;
  const v = values[i];
  if (key === 'quality') {
    const q = v as Exclude<Quality, 'custom'>;
    return { ...g, quality: q, ...GRAPHICS_PRESETS[q] };
  }
  const next = { ...g, [key]: v } as GraphicsSettings;
  next.quality = matchPreset(next);
  return next;
}

export function graphicsLabel(g: GraphicsSettings, key: keyof GraphicsSettings): string {
  if (key === 'quality' && g.quality === 'custom') return 'CUSTOM';
  const c = GRAPHICS_CHOICES[key] as { values: unknown[]; labels: string[] };
  return c.labels[c.values.indexOf(g[key])] ?? String(g[key]);
}

/** Live render-side switches read by BoardView/Particles every frame (set by GameRenderer.applyGraphics). */
export const gfx = { mist: true, particleDensity: 1 };
