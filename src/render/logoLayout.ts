import { FAMILIES, type Cell, type Shape } from '../game/shapes';

/**
 * Layout for the title logo: "NEUROPHASE" in a chunky 4×5 pixel font, with every
 * letter tiled exactly by the game's own pieces (any rotation/mirror).
 */

const GLYPHS: Record<string, string[]> = {
  N: ['X..X', 'XX.X', 'XXXX', 'X.XX', 'X..X'],
  E: ['XXXX', 'X...', 'XXX.', 'X...', 'XXXX'],
  U: ['X..X', 'X..X', 'X..X', 'X..X', 'XXXX'],
  R: ['XXX.', 'X..X', 'XXX.', 'X.X.', 'X..X'],
  O: ['XXXX', 'X..X', 'X..X', 'X..X', 'XXXX'],
  P: ['XXX.', 'X..X', 'XXX.', 'X...', 'X...'],
  H: ['X..X', 'X..X', 'XXXX', 'X..X', 'X..X'],
  A: ['.XX.', 'X..X', 'XXXX', 'X..X', 'X..X'],
  S: ['XXXX', 'X...', 'XXXX', '...X', 'XXXX'],
};

export const LOGO_TEXT = 'NEUROPHASE';
export const GLYPH_W = 4;
export const GLYPH_H = 5;
const GAP = 1;
export const LOGO_COLS = LOGO_TEXT.length * (GLYPH_W + GAP) - GAP;

export interface LogoPiece {
  /** id of the game shape (e.g. "L4m r2") */
  shape: string;
  /** absolute cells in logo grid space (x right, y down) */
  cells: Cell[];
}

/** Small seeded PRNG so the logo is laid out the same on every load. */
export function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function connected(cells: readonly Cell[]): boolean {
  const set = new Set(cells.map(([x, y]) => `${x},${y}`));
  const seen = new Set<string>([`${cells[0][0]},${cells[0][1]}`]);
  const stack = [cells[0]];
  while (stack.length) {
    const [x, y] = stack.pop()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const k = `${x + dx},${y + dy}`;
      if (set.has(k) && !seen.has(k)) {
        seen.add(k);
        stack.push([x + dx, y + dy]);
      }
    }
  }
  return seen.size === cells.length;
}

export interface Candidate { shape: Shape; solid: boolean }

/** Every orientation of every game piece; solid (4-connected) ones are preferred. */
export function allShapes(): Candidate[] {
  return FAMILIES.flatMap((f) => f.cycles.flat()).map((shape) => ({ shape, solid: connected(shape.cells) }));
}

/**
 * Exact-cover tiling of `target` by game pieces (randomised DFS). Bigger,
 * solid pieces are tried first; diagonal/sparse pieces and the 1-cell "mono"
 * only get used where nothing else fits (e.g. the stroke of the N).
 */
export function tile(target: readonly Cell[], shapes: Candidate[], rng: () => number): LogoPiece[] {
  const free = new Set(target.map(([x, y]) => `${x},${y}`));
  const order = [...target].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out: LogoPiece[] = [];
  let budget = 50000;
  const score = (c: Candidate) => (c.shape.cells.length === 1 ? -100 : c.shape.cells.length + (c.solid ? 4 : 0));

  const dfs = (): boolean => {
    const first = order.find(([x, y]) => free.has(`${x},${y}`));
    if (!first) return true;
    if (--budget < 0) return false;
    const cands = shapes.map((c) => ({ s: c.shape, k: score(c) + rng() * 2.5 })).sort((a, b) => b.k - a.k);
    for (const { s } of cands) {
      // anchor: the shape's first cell (row-major) sits on the first free cell
      const [ax, ay] = s.cells[0];
      const cells = s.cells.map(([x, y]) => [x - ax + first[0], y - ay + first[1]] as Cell);
      if (!cells.every(([x, y]) => free.has(`${x},${y}`))) continue;
      cells.forEach(([x, y]) => free.delete(`${x},${y}`));
      out.push({ shape: s.id, cells });
      if (dfs()) return true;
      out.pop();
      cells.forEach(([x, y]) => free.add(`${x},${y}`));
    }
    return false;
  };

  if (dfs()) return out;
  for (const [x, y] of order) if (free.has(`${x},${y}`)) out.push({ shape: 'mono', cells: [[x, y]] });
  return out;
}

/**
 * Landing order for the build-up intro: random, but a piece only drops once
 * every piece underneath it (in any shared column) has landed, like stacking
 * on the game board. Returns piece indices.
 */
/** For each piece, the pieces directly or indirectly underneath it in a shared column. */
function belowGraph(pieces: LogoPiece[]): Set<number>[] {
  const below: Set<number>[] = pieces.map(() => new Set());
  const owner = new Map<string, number>();
  pieces.forEach((p, i) => p.cells.forEach(([x, y]) => owner.set(`${x},${y}`, i)));
  pieces.forEach((p, i) =>
    p.cells.forEach(([x, y]) => {
      for (let yy = y + 1; yy < GLYPH_H; yy++) {
        const j = owner.get(`${x},${yy}`);
        if (j !== undefined && j !== i) below[i].add(j);
      }
    }),
  );
  return below;
}

/**
 * Landing order for the build-up intro: random, but a piece only drops once
 * every piece underneath it (in any shared column) has landed, like stacking
 * on the game board. Returns piece indices.
 */
export function dropOrder(pieces: LogoPiece[], rng: () => number): number[] | null {
  const below = belowGraph(pieces);
  const done = new Set<number>();
  const out: number[] = [];
  while (out.length < pieces.length) {
    const ready = pieces.map((_, i) => i).filter((i) => !done.has(i) && [...below[i]].every((j) => done.has(j)));
    if (!ready.length) return null; // interlocking pieces: can't be stacked
    const pick = ready[Math.floor(rng() * ready.length)];
    done.add(pick);
    out.push(pick);
  }
  return out;
}

export function logoLayout(seed = 7): LogoPiece[] {
  const rng = mulberry32(seed);
  const shapes = allShapes();
  return [...LOGO_TEXT].flatMap((ch, li) => {
    const ox = li * (GLYPH_W + GAP);
    const target: Cell[] = [];
    GLYPHS[ch].forEach((row, y) => [...row].forEach((c, x) => c === 'X' && target.push([ox + x, y])));
    // prefer solid pieces; allow sparse/diagonal ones, then single cells, only if a letter needs them
    const solid = shapes.filter((c) => c.solid && c.shape.cells.length > 1);
    const multi = shapes.filter((c) => c.shape.cells.length > 1);
    // and only tilings that can be stacked bottom-up (no interlocking pieces)
    let fallback: LogoPiece[] | null = null;
    for (const set of [solid, multi, shapes]) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const t = tile(target, set, rng);
        if (set !== shapes && t.some((p) => p.shape === 'mono')) break;
        if (dropOrder(t, rng)) return t;
        fallback ??= t;
      }
    }
    return fallback ?? tile(target, shapes, rng);
  });
}
