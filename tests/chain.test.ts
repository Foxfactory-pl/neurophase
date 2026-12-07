import { describe, expect, it } from 'vitest';
import { Game, type GameEvent } from '../src/game/game';

type Clear = Extract<GameEvent, { type: 'clear' }>;

/** fill the row the active piece will land its lowest cells in, except where those cells go */
function primeClear(g: Game) {
  const p = g.active!;
  const gy = g.ghostY();
  const cells = g.shapeOf(p).cells.map(([cx, cy]) => [p.x + cx, gy + cy] as const);
  const bottom = Math.max(...cells.map(([, y]) => y));
  for (let x = 0; x < g.board.w; x++) if (!cells.some(([cx, cy]) => cx === x && cy === bottom)) g.board.set(x, bottom, 1);
}

function setup() {
  const g = new Game({ rng: () => 0.01 });
  const clears: Clear[] = [];
  const ends: number[] = [];
  g.on((e) => {
    if (e.type === 'clear') clears.push(e);
    if (e.type === 'chainEnd') ends.push(e.chain);
  });
  g.start(0);
  let beat = 0;
  /** lock the current piece (clearing a row or not) and spawn the next one */
  const drop = (clear: boolean) => {
    if (clear) primeClear(g);
    g.hardDrop();
    beat += 1;
    g.update(0.016, beat);
    expect(g.active).not.toBeNull();
  };
  return { g, clears, ends, drop };
}

describe('chain bonus', () => {
  it('counts consecutive clearing pieces and adds a score bonus from the 2nd on', () => {
    const { g, clears, drop } = setup();
    drop(true);
    drop(true);
    drop(true);
    expect(clears.map((c) => c.chain)).toEqual([1, 2, 3]);
    expect(clears.map((c) => c.chainPoints)).toEqual([0, 50, 100]); // level 1
    expect(g.maxChain).toBe(3);
  });

  it('pushes overdrive harder with every step', () => {
    const { g, clears, drop } = setup();
    drop(true); // +1 row
    drop(true); // +1 row +1 chain
    drop(true); // +1 row +2 chain
    expect(clears.map((c) => c.combo)).toEqual([1, 3, 6]);
    expect(g.overdrive).toBe(true);
    expect(g.comboTimer).toBeGreaterThan(g.comboWindow - 0.05); // refilled (minus one frame of decay)
  });

  it('a piece that clears nothing ends the chain', () => {
    const { g, clears, ends, drop } = setup();
    drop(true);
    drop(true);
    drop(false);
    expect(ends).toEqual([2]);
    drop(true);
    expect(clears.at(-1)!.chain).toBe(1);
    expect(clears.at(-1)!.chainPoints).toBe(0);
    expect(g.maxChain).toBe(2);
  });

  it('a single clearing piece ending is not reported as a chain', () => {
    const { ends, drop } = setup();
    drop(true);
    drop(false);
    expect(ends).toEqual([]);
  });

  it('resets on a new game', () => {
    const { g, clears, drop } = setup();
    drop(true);
    drop(true);
    g.start(0);
    expect(g.maxChain).toBe(0);
    primeClear(g);
    g.hardDrop();
    expect(clears.at(-1)!.chain).toBe(1);
  });
});
