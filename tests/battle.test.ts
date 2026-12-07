import { describe, it, expect } from 'vitest';
import { Game, type GameEvent } from '../src/game/game';
import { Battle } from '../src/game/battle';
import { MODES } from '../src/game/modes';
import { decodeCell, paletteRange } from '../src/game/blockStyle';

const m = MODES.crosstalk;
const board = (players = m.players) =>
  players.map((p) => new Game({ board: m.board, rules: m.rules, players: [{ index: 0, palette: p.palette }], rng: () => 0.01 }));

/** column heights (0 = empty) */
const heights = (g: Game) =>
  Array.from({ length: g.board.w }, (_, x) => {
    let y = 0;
    while (y < g.board.h && g.board.get(x, y) === 0) y++;
    return g.board.h - y;
  });

/** fill row y except the given columns */
const fillRow = (g: Game, y: number, except: number[] = []) => {
  for (let x = 0; x < g.board.w; x++) if (!except.includes(x)) g.board.set(x, y, 1);
};

describe('receiveGarbage', () => {
  it('adds one cell on top of every column per row, in the given palette', () => {
    const g = new Game({ rng: () => 0.3 });
    g.start(0);
    g.clearActive();
    // a jagged stack (column x is x % 4 tall) with a hollow column 0 (one block high up,
    // nothing under it), so no wave can complete a row here
    for (let x = 1; x < g.board.w; x++) for (let k = 0; k < x % 4; k++) g.board.set(x, g.board.h - 1 - k, 1);
    g.board.set(0, g.board.h - 10, 1);
    const before = heights(g);
    const events: GameEvent[] = [];
    g.on((e) => events.push(e));
    g.receiveGarbage(2, 'player2', () => 0.5);
    expect(heights(g)).toEqual(before.map((h) => h + 2));
    const ev = events.find((e) => e.type === 'garbage') as Extract<GameEvent, { type: 'garbage' }>;
    expect(ev.rows).toBe(2);
    expect(ev.cells).toHaveLength(g.board.w * 2);
    const [lo, hi] = paletteRange('player2');
    for (const c of ev.cells) {
      expect(g.board.get(c.x, c.y)).toBe(c.v);
      expect(decodeCell(c.v).color).toBeGreaterThanOrEqual(lo);
      expect(decodeCell(c.v).color).toBeLessThan(hi);
    }
    expect(g.board.fullRows()).toEqual([]);
  });

  it('lands on the highest block and leaves holes underneath alone', () => {
    const g = new Game();
    g.start(0);
    g.clearActive();
    const bottom = g.board.h - 1;
    g.board.set(3, bottom - 2, 1); // overhang with two empty cells under it
    g.receiveGarbage(1, 'player1', () => 0.5);
    expect(g.board.get(3, bottom - 3)).not.toBe(0);
    expect(g.board.get(3, bottom)).toBe(0);
    expect(g.board.get(3, bottom - 1)).toBe(0);
  });

  it('never completes a row on its own: one random new cell is left out', () => {
    const g = new Game();
    g.start(0);
    g.clearActive();
    g.receiveGarbage(1, 'player1', () => 0.55); // empty board: the whole wave lands on the bottom row
    const bottom = g.board.h - 1;
    const filled = Array.from({ length: g.board.w }, (_, x) => g.board.get(x, bottom) !== 0);
    expect(filled.filter((f) => !f)).toHaveLength(1);
    expect(filled.indexOf(false)).toBe(Math.floor(0.55 * g.board.w));
    expect(g.board.fullRows()).toEqual([]);
    // the next wave falls into that gap and stacks on top of the rest
    g.receiveGarbage(1, 'player1', () => 0.1);
    expect(g.board.fullRows()).toEqual([]);
  });

  it('lifts a resting piece the garbage would overlap', () => {
    const g = new Game({ rng: () => 0.01 });
    g.start(0);
    g.hardDrop(); // lock the first piece, spawn is scheduled
    g.update(0.016, 2); // spawn the next one
    const p = g.active!;
    p.y = g.ghostY(); // resting on the stack
    const s = g.shapeOf(p);
    g.receiveGarbage(1);
    expect(g.board.canPlace(s, p.x, p.y)).toBe(true);
  });

  it('tops out when a column is already full', () => {
    const g = new Game();
    g.start(0);
    g.clearActive();
    for (let y = 0; y < g.board.h; y++) g.board.set(0, y, 1);
    let over = false;
    g.on((e) => e.type === 'gameOver' && (over = true));
    g.receiveGarbage(1);
    expect(over).toBe(true);
    expect(g.state).toBe('over');
  });
});

describe('Battle', () => {
  it('starts both boards on the same piece sequence', () => {
    const b = new Battle(board());
    b.start(0, {}, 1234);
    const [a, c] = b.games;
    expect(a.active!.kind.cycle).toBe(c.active!.kind.cycle);
    expect(a.queue.map((k) => k.family)).toEqual(c.queue.map((k) => k.family));
    expect(a.state).toBe('playing');
    expect(c.state).toBe('playing');
  });

  it("sends each cleared row to the opponent's board", () => {
    const b = new Battle(board(), () => 0.5);
    b.start(0, {}, 1);
    const [p1, p2] = b.games;
    // P1: a bottom row with a hole exactly under the falling piece's first column
    const piece = p1.active!;
    const s = p1.shapeOf(piece);
    const bottomCells = s.cells.filter(([, cy]) => cy === s.h - 1).map(([cx]) => piece.x + cx);
    fillRow(p1, p1.board.h - 1, bottomCells);
    const before = heights(p2);
    p1.hardDrop();
    expect(p1.lines).toBeGreaterThanOrEqual(1);
    expect(b.sent[0]).toBe(p1.lines);
    expect(heights(p2).reduce((a, h) => a + h, 0)).toBeGreaterThan(before.reduce((a, h) => a + h, 0));
    expect(b.sent[1]).toBe(0);
  });

  it('the first board to top out loses; the other is halted', () => {
    const b = new Battle(board());
    let won: number | null = null;
    b.onEnd = (w) => (won = w);
    b.start(0, {}, 7);
    const [p1, p2] = b.games;
    for (let y = 0; y < p2.board.h; y++) p2.board.set(0, y, 1);
    p2.receiveGarbage(1);
    expect(won).toBe(0);
    expect(b.winner).toBe(0);
    expect(p1.state).toBe('over');
    expect(p2.state).toBe('over');
  });

  it('a restart resets the score sheet', () => {
    const b = new Battle(board());
    b.start(0, {}, 3);
    b.sent = [4, 2];
    b.winner = 1;
    b.start(0, {}, 3);
    expect(b.sent).toEqual([0, 0]);
    expect(b.winner).toBeNull();
  });
});
