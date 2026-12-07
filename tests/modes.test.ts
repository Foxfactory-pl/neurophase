import { describe, it, expect } from 'vitest';
import { Game } from '../src/game/game';
import { CONFIG } from '../src/game/config';
import { MODES, getMode, modesIn } from '../src/game/modes';

describe('modes', () => {
  it('offers classic solo, co-op and CROSSTALK battle', () => {
    expect(modesIn('single').map((m) => m.id)).toEqual(['classic']);
    expect(modesIn('multi').map((m) => m.id)).toEqual(['coop', 'crosstalk']);
    expect(MODES.classic.board).toEqual({ w: CONFIG.boardW, h: CONFIG.boardH });
  });

  it('co-op board is classic + 4 columns and + 2 rows', () => {
    expect(MODES.coop.board).toEqual({ w: CONFIG.boardW + 4, h: CONFIG.boardH + 2 });
  });

  it('declares the multiplayer layouts', () => {
    expect(MODES.crosstalk.layout).toBe('split');
    expect(MODES.crosstalk.board).toEqual(MODES.classic.board);
    expect(MODES.coop.layout).toBe('shared');
    expect(MODES.coop.board.w).toBeGreaterThan(MODES.classic.board.w);
    for (const m of [MODES.crosstalk, MODES.coop]) {
      expect(m.players).toHaveLength(2);
      expect(new Set(m.players.map((p) => p.palette)).size).toBe(2);
    }
  });

  it('looks modes up by id', () => {
    expect(getMode('coop')).toBe(MODES.coop);
    expect(getMode('nope')).toBeUndefined();
    expect(getMode(undefined)).toBeUndefined();
  });
});

describe('game options', () => {
  it('builds the board from the mode', () => {
    const g = new Game({ board: { w: 16, h: 20 } });
    expect(g.board.w).toBe(16);
    g.start();
    expect(g.active!.x).toBe(Math.floor((16 - g.shapeOf(g.active!).w) / 2));
  });

  it('applies rule overrides, also per start()', () => {
    const g = new Game({ rng: () => 0.01, rules: { previewCount: 5 } });
    g.start();
    expect(g.queue).toHaveLength(5);
    g.start(0, { previewCount: 1 });
    expect(g.queue).toHaveLength(1);
    expect(g.rules.boardW).toBe(CONFIG.boardW);
  });
});
