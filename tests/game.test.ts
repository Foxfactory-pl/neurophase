import { describe, it, expect } from 'vitest';
import { FAMILIES } from '../src/game/shapes';
import { Board } from '../src/game/board';
import { Game } from '../src/game/game';
import { tierProbabilities } from '../src/game/spawner';
import { TempoMap } from '../src/audio/tempo';

describe('shapes', () => {
  it('builds rotation cycles', () => {
    const get = (id: string) => FAMILIES.find((f) => f.def.id === id)!;
    expect(get('square2').cycles).toHaveLength(1);
    expect(get('square2').cycles[0]).toHaveLength(1);
    expect(get('line4').cycles[0]).toHaveLength(2);
    expect(get('L4').cycles).toHaveLength(2); // L and J
    expect(get('L4').cycles[0]).toHaveLength(4);
    expect(get('T4').cycles).toHaveLength(1); // symmetric
    expect(get('plus').cycles[0]).toHaveLength(1);
  });
});

describe('spawn curve', () => {
  it('starts simple and grows weird', () => {
    const p0 = tierProbabilities(0);
    expect(p0[2]).toBe(0);
    expect(p0[3]).toBe(0);
    expect(p0[0]).toBeGreaterThan(0.7);
    const p1 = tierProbabilities(1.4);
    expect(p1[2] + p1[3]).toBeGreaterThan(0.5);
  });
});

describe('board', () => {
  it('clears rows and collapses', () => {
    const b = new Board(4, 4);
    for (let x = 0; x < 4; x++) b.set(x, 3, 1);
    b.set(1, 2, 2);
    const { removed, drops } = b.clearRows(b.fullRows());
    expect(removed).toHaveLength(4);
    expect(drops).toEqual([{ x: 1, fromY: 2, toY: 3 }]);
    expect(b.get(1, 3)).toBe(2);
  });
});

describe('game', () => {
  it('drops on the beat and locks', () => {
    const g = new Game(() => 0.01);
    const events: string[] = [];
    g.on((e) => events.push(e.type));
    g.start(0);
    const y0 = g.active!.y;
    g.update(0.016, 0);
    g.update(0.016, 1.9); // gravity is 2 beats at level 1
    expect(g.active!.y).toBe(y0);
    g.update(0.016, 2.0);
    expect(g.active!.y).toBe(y0 + 1);
    g.hardDrop();
    expect(events).toContain('lock');
    expect(g.active).toBeNull();
    g.update(0.016, 2.6); // spawns on next half beat
    expect(g.active).not.toBeNull();
  });

  it('ends the game when the well fills', () => {
    const g = new Game();
    g.start(0);
    let guard = 0;
    let beat = 0;
    while (g.state === 'playing' && guard++ < 1000) {
      g.hardDrop();
      beat += 1;
      g.update(0.1, beat);
    }
    expect(g.state).toBe('over');
  });
});

describe('tempo map', () => {
  it('integrates ramps', () => {
    const t = new TempoMap([{ t: 0, bpm: 120 }, { t: 60, bpm: 180 }]);
    expect(t.beatAt(30)).toBeCloseTo(60 + 0.5 * 30 * 30 / 60, 5);
    expect(t.beatAt(60)).toBeCloseTo(150, 5);
    expect(t.beatAt(70)).toBeCloseTo(180, 5);
    expect(t.bpmAt(30)).toBe(150);
  });
});
