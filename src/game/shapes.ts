/**
 * Shape catalogue.
 *
 * Every shape belongs to a tier. Tiers drive both spawn probability (see spawner.ts)
 * and colour (see render/palette.ts):
 *   0 = simple   – the friendly basics, dominant early on
 *   1 = classic  – tetromino/pentomino family
 *   2 = advanced – odd pentominoes and disconnected diagonals
 *   3 = exotic   – hollow / sparse / alien patterns, late game only
 *   4 = anomaly  – a shape-shifter: one piece that morphs between ANOMALY_FORMS on the beat
 *
 * Shapes are drawn with ASCII art ('#' = cell). All unique rotations/mirrors are
 * generated automatically unless `fixed` is set.
 */

export type Cell = readonly [x: number, y: number];
export type Tier = 0 | 1 | 2 | 3 | 4;

export interface ShapeDef {
  id: string;
  tier: Tier;
  /** relative weight inside its tier */
  weight: number;
  art: string;
  /** if true, do not generate rotations/reflections */
  fixed?: boolean;
  /** if true, generate rotations but not mirror images */
  noMirror?: boolean;
}

export interface Shape {
  id: string;
  /** id of the base ShapeDef */
  base: string;
  tier: Tier;
  cells: Cell[];
  w: number;
  h: number;
}

const DEFS: ShapeDef[] = [
  // ── tier 0: simple ───────────────────────────────────────────
  { id: 'mono', tier: 0, weight: 0.6, art: '#' },
  { id: 'duo', tier: 0, weight: 1.2, art: '##' },
  { id: 'tri', tier: 0, weight: 1.4, art: '###' },
  { id: 'square2', tier: 0, weight: 1.4, art: '##\n##' },
  { id: 'corner3', tier: 0, weight: 1.2, art: '##\n#.' },

  // ── tier 1: classic ──────────────────────────────────────────
  { id: 'line4', tier: 1, weight: 1.2, art: '####' },
  { id: 'line5', tier: 1, weight: 0.8, art: '#####' },
  { id: 'L4', tier: 1, weight: 1.2, art: '#.\n#.\n##' },
  { id: 'T4', tier: 1, weight: 1.0, art: '###\n.#.' },
  { id: 'S4', tier: 1, weight: 0.9, art: '.##\n##.' },
  { id: 'rect23', tier: 1, weight: 0.9, art: '###\n###' },
  { id: 'square3', tier: 1, weight: 0.7, art: '###\n###\n###' },
  { id: 'bigL', tier: 1, weight: 1.0, art: '#..\n#..\n###' },

  // ── tier 2: advanced ─────────────────────────────────────────
  { id: 'plus', tier: 2, weight: 1.0, art: '.#.\n###\n.#.', fixed: true },
  { id: 'U', tier: 2, weight: 1.0, art: '#.#\n###' },
  { id: 'W', tier: 2, weight: 0.9, art: '#..\n##.\n.##' },
  { id: 'F', tier: 2, weight: 0.7, art: '.##\n##.\n.#.' },
  { id: 'Y', tier: 2, weight: 0.7, art: '.#..\n####' },
  { id: 'diag2', tier: 2, weight: 1.0, art: '#.\n.#' },
  { id: 'diag3', tier: 2, weight: 0.9, art: '#..\n.#.\n..#' },
  { id: 'Zbig', tier: 2, weight: 0.6, art: '##.\n.#.\n.##' },

  // ── tier 3: exotic ───────────────────────────────────────────
  { id: 'ring', tier: 3, weight: 0.6, art: '###\n#.#\n###', fixed: true },
  { id: 'xcross', tier: 3, weight: 0.8, art: '#.#\n.#.\n#.#', fixed: true },
  { id: 'gap', tier: 3, weight: 1.0, art: '#.#' },
  { id: 'split', tier: 3, weight: 0.9, art: '#..#' },
  { id: 'diag4', tier: 3, weight: 0.7, art: '#...\n.#..\n..#.\n...#' },
  { id: 'glider', tier: 3, weight: 0.8, art: '.#.\n..#\n###' },
  { id: 'checker', tier: 3, weight: 0.7, art: '#.#\n.#.', },
  { id: 'hook', tier: 3, weight: 0.7, art: '####\n#..#' },
  { id: 'pillars', tier: 3, weight: 0.6, art: '#.#\n#.#\n#.#' },
];

function parseArt(art: string): Cell[] {
  const cells: Cell[] = [];
  art
    .trim()
    .split('\n')
    .forEach((row, y) => {
      [...row.trim()].forEach((ch, x) => {
        if (ch === '#') cells.push([x, y]);
      });
    });
  return cells;
}

function normalize(cells: Cell[]): Cell[] {
  const minX = Math.min(...cells.map((c) => c[0]));
  const minY = Math.min(...cells.map((c) => c[1]));
  return cells
    .map(([x, y]) => [x - minX, y - minY] as Cell)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

const rotate = (cells: Cell[]): Cell[] => normalize(cells.map(([x, y]) => [-y, x] as Cell));
const mirror = (cells: Cell[]): Cell[] => normalize(cells.map(([x, y]) => [-x, y] as Cell));
const key = (cells: Cell[]) => cells.map((c) => c.join(',')).join(';');

function toShape(def: ShapeDef, cells: Cell[], id: string): Shape {
  return {
    id,
    base: def.id,
    tier: def.tier,
    cells,
    w: Math.max(...cells.map((c) => c[0])) + 1,
    h: Math.max(...cells.map((c) => c[1])) + 1,
  };
}

/** Rotation cycle (clockwise), de-duplicated: 1, 2 or 4 entries. */
function rotationCycle(def: ShapeDef, seed: Cell[], tag: string): Shape[] {
  const out: Shape[] = [];
  const seen = new Set<string>();
  let cur = seed;
  for (let i = 0; i < 4; i++) {
    const k = key(cur);
    if (seen.has(k)) break;
    seen.add(k);
    out.push(toShape(def, cur, `${def.id}${tag}r${i}`));
    cur = rotate(cur);
  }
  return out;
}

export interface ShapeFamily {
  def: ShapeDef;
  /** One rotation cycle per chirality (mirror image counts as a separate piece, like L vs J). */
  cycles: Shape[][];
}

function buildFamily(def: ShapeDef): ShapeFamily {
  const base = normalize(parseArt(def.art));
  if (def.fixed) return { def, cycles: [[toShape(def, base, def.id)]] };
  const cycles = [rotationCycle(def, base, '')];
  if (!def.noMirror) {
    const m = rotationCycle(def, mirror(base), 'm');
    const known = new Set(cycles[0].map((s) => key(s.cells)));
    if (!m.some((s) => known.has(key(s.cells)))) cycles.push(m);
  }
  return { def, cycles };
}

export const FAMILIES: ShapeFamily[] = DEFS.map(buildFamily);

/**
 * Forms the anomaly piece shifts between (tier 4). Not spawned on their own: the
 * spawner deals one "anomaly" piece which starts as one of these and morphs into
 * another every few beats (see Game). Mostly advanced-like pentominoes plus a few
 * exotic sparse ones.
 */
const ANOMALY_DEFS: ShapeDef[] = [
  { id: 'a-plus', tier: 4, weight: 1, art: '.#.\n###\n.#.', fixed: true },
  { id: 'a-U', tier: 4, weight: 1, art: '#.#\n###' },
  { id: 'a-W', tier: 4, weight: 1, art: '#..\n##.\n.##' },
  { id: 'a-F', tier: 4, weight: 1, art: '.##\n##.\n.#.' },
  { id: 'a-Y', tier: 4, weight: 1, art: '.#..\n####' },
  { id: 'a-Z', tier: 4, weight: 1, art: '##.\n.#.\n.##' },
  { id: 'a-T', tier: 4, weight: 1, art: '###\n.#.\n.#.' },
  { id: 'a-diag', tier: 4, weight: 1, art: '#..\n.#.\n..#' },
  { id: 'a-glider', tier: 4, weight: 1, art: '.#.\n..#\n###' },
  { id: 'a-checker', tier: 4, weight: 1, art: '#.#\n.#.' },
  { id: 'a-split', tier: 4, weight: 1, art: '#..#' },
];
export const ANOMALY_FORMS: ShapeFamily[] = ANOMALY_DEFS.map(buildFamily);
/** every rotation cycle of every anomaly form (mirror images count separately) */
export const ANOMALY_CYCLES: Shape[][] = ANOMALY_FORMS.flatMap((f) => f.cycles);

export const TIER_NAMES = ['simple', 'classic', 'advanced', 'exotic', 'anomaly'] as const;
