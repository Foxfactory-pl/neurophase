import { describe, it, expect } from 'vitest';
import { Game } from '../src/game/game';
import { MODES } from '../src/game/modes';
import { decodeCell, paletteRange, isSpecialTier } from '../src/game/blockStyle';
import { normalizeBindings, padSeat, shiftSeat, DEFAULT_BINDINGS } from '../src/input/bindings';

const coop = () => new Game({ board: MODES.coop.board, rules: MODES.coop.rules, players: MODES.coop.players, rng: () => 0.01 });

describe('co-op game', () => {
  it('spawns one piece per player, each in its own half', () => {
    const g = coop();
    g.start(0);
    const [a, b] = g.players.map((p) => p.active!);
    expect(a.player).toBe(0);
    expect(b.player).toBe(1);
    const half = g.board.w / 2;
    expect(a.x + g.shapeOf(a).w).toBeLessThanOrEqual(half);
    expect(b.x).toBeGreaterThanOrEqual(half);
    expect(g.players[0].queue).toHaveLength(g.rules.previewCount);
    expect(g.players[1].queue).toHaveLength(g.rules.previewCount);
  });

  it("draws each player's pieces from that player's palette", () => {
    let r = 0;
    const g = new Game({ board: MODES.coop.board, players: MODES.coop.players, rng: () => ((r = (r + 0.137) % 1)) });
    g.start(0);
    for (const [i, pal] of [[0, 'player1'], [1, 'player2']] as const) {
      const [lo, hi] = paletteRange(pal);
      for (const k of [g.players[i].active!.kind, ...g.players[i].queue]) {
        if (isSpecialTier(k.tier)) continue;
        expect(k.color).toBeGreaterThanOrEqual(lo);
        expect(k.color).toBeLessThan(hi);
      }
    }
  });

  it('routes actions to the right player and pieces cannot overlap', () => {
    const g = coop();
    g.start(0);
    const a = g.players[0].active!;
    const b = g.players[1].active!;
    const bx = b.x;
    // push player 1 right until it is stopped by player 2's piece
    for (let i = 0; i < 20; i++) g.move(1, 0);
    expect(b.x).toBe(bx);
    const aCells = g.shapeOf(a).cells.map(([x, y]) => `${a.x + x},${a.y + y}`);
    const bCells = new Set(g.shapeOf(b).cells.map(([x, y]) => `${b.x + x},${b.y + y}`));
    expect(aCells.some((c) => bCells.has(c))).toBe(false);
    expect(a.x + g.shapeOf(a).w).toBeLessThanOrEqual(b.x + 1);
  });

  it('locking one piece leaves the other falling; lines and score are shared', () => {
    const g = coop();
    g.start(0);
    g.hardDrop(0);
    expect(g.players[0].active).toBeNull();
    expect(g.players[1].active).not.toBeNull();
    const cell = g.board.cells.find((v) => v !== 0)!;
    const [lo, hi] = paletteRange('player1');
    expect(decodeCell(cell).color).toBeGreaterThanOrEqual(lo);
    expect(decodeCell(cell).color).toBeLessThan(hi);
    g.update(0.016, 0.6);
    expect(g.players[0].active).not.toBeNull();
  });

  it("a piece resting on the other player's falling piece does not lock in mid-air", () => {
    const g = coop();
    g.start(0);
    const a = g.players[0].active!;
    const b = g.players[1].active!;
    // stack player 2 directly under player 1
    b.x = a.x;
    b.y = a.y + g.shapeOf(a).h;
    expect(g.softDrop(0)).toBe(false);
    expect(g.players[0].active).toBe(a);
  });
});

describe('multiplayer bindings', () => {
  it('defaults: WASD + pad 1 are P1, arrows + pad 2 are P2, others sit out', () => {
    expect(DEFAULT_BINDINGS.wasd).toBe(0);
    expect(DEFAULT_BINDINGS.arrows).toBe(1);
    expect(padSeat(DEFAULT_BINDINGS, 0)).toBe(0);
    expect(padSeat(DEFAULT_BINDINGS, 1)).toBe(1);
    expect(padSeat(DEFAULT_BINDINGS, 2)).toBeNull();
  });

  it('moves gamepads P1 ⇄ none ⇄ P2 and keyboard halves P1 ⇄ P2', () => {
    expect(shiftSeat(0, 1, true)).toBeNull();
    expect(shiftSeat(null, 1, true)).toBe(1);
    expect(shiftSeat(1, 1, true)).toBe(1);
    expect(shiftSeat(1, -1, true)).toBeNull();
    expect(shiftSeat(0, 1, false)).toBe(1);
    expect(shiftSeat(1, -1, false)).toBe(0);
    expect(shiftSeat(0, -1, false)).toBe(0);
  });

  it('sanitises stored bindings', () => {
    expect(normalizeBindings(null)).toEqual(DEFAULT_BINDINGS);
    expect(normalizeBindings({ wasd: 1, arrows: 7, pads: { 0: 1, 1: null, x: 0, 3: 'p1' } })).toEqual({
      wasd: 1, arrows: 1, pads: { 0: 1, 1: null },
    });
  });
});
