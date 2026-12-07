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
  it('starts simple and grows advanced', () => {
    const p0 = tierProbabilities(0);
    expect(p0[2]).toBe(0);
    expect(p0[3]).toBe(0);
    expect(p0[4]).toBe(0);
    expect(p0[0]).toBeGreaterThan(0.7);
    const p1 = tierProbabilities(1.4);
    expect(p1[2] + p1[3] + p1[4]).toBeGreaterThan(0.5);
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
    const g = new Game({ rng: () => 0.01 });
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

  it('locks on the first gravity tick after landing, not one later', () => {
    const g = new Game({ rng: () => 0.01 });
    let locks = 0;
    g.on((e) => { if (e.type === 'lock') locks++; });
    g.start(0);
    g.update(0.016, 0);
    const restY = g.ghostY();
    let beat = 0;
    while (g.active!.y < restY) { beat += 2; g.update(0.016, beat); } // 2-beat gravity at level 1
    expect(locks).toBe(0); // just landed: still slidable
    g.update(0.016, beat + 2); // next tick: settles
    expect(locks).toBe(1);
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

describe('overdrive timer', () => {
  it('melts slower at higher multipliers', () => {
    const g = new Game({ rng: () => 0.01 });
    g.start(0);
    g.combo = 1;
    const r1 = g.comboDecayRate;
    g.combo = 5; // 3x
    const r3 = g.comboDecayRate;
    expect(r1).toBe(1);
    expect(r3).toBeLessThan(r1);
    expect(r3).toBeGreaterThan(0.75);
    g.comboTimer = 5;
    g.update(1, 0);
    expect(g.comboTimer).toBeCloseTo(5 - r3, 5);
  });

  it('hard drop tops the timer up slightly, only during a combo', () => {
    const g = new Game({ rng: () => 0.01 });
    g.start(0);
    g.combo = 0;
    g.comboTimer = 0;
    g.hardDrop();
    expect(g.comboTimer).toBe(0);

    g.update(0.016, 1); // next piece
    g.combo = 2;
    g.comboTimer = 3;
    const rows = g.ghostY() - g.active!.y;
    g.hardDrop();
    expect(rows).toBeGreaterThan(0);
    expect(g.comboTimer).toBeGreaterThan(3);
    expect(g.comboTimer).toBeLessThanOrEqual(3.4 + 1e-9);
  });
});

describe('level-up slow motion', () => {
  it('halves gravity for the configured beats, then restores it', () => {
    const g = new Game();
    g.start(0);
    const events: string[] = [];
    g.on((e) => events.push(e.type));
    const normal = g.gravityBeats;
    g.update(0.016, 10);
    // jump straight to level 2 (private: normally reached by clearing lines)
    g.lines = g.rules.linesPerLevel;
    (g as unknown as { levelUp(level: number): void }).levelUp(2);
    expect(g.level).toBe(2);
    expect(g.lines).toBe(g.rules.linesPerLevel);
    expect(events).toContain('levelUp');
    expect(g.slowmo).toBe(true);
    expect(g.gravityBeats).toBeCloseTo(g.rules.gravityBeats(g.difficulty) / g.rules.levelUpSlowmo.factor);
    g.update(0.016, 10 + g.rules.levelUpSlowmo.beats - 0.01);
    expect(g.slowmo).toBe(true);
    g.update(0.016, 10 + g.rules.levelUpSlowmo.beats);
    expect(g.slowmo).toBe(false);
    expect(g.gravityBeats).toBe(g.rules.gravityBeats(g.difficulty));
    expect(normal).toBeGreaterThan(0);
  });
});

describe('music clock jumping backwards', () => {
  it('still spawns the next piece on time (no long "invisible piece" gap)', () => {
    const g = new Game({ rng: () => 0.3 });
    g.start(0);
    g.update(0.016, 0);
    g.update(0.016, 40);
    expect(g.active).not.toBeNull();
    g.hardDrop();
    expect(g.active).toBeNull(); // waits for the next half beat (40.5)
    // the clock source switches / the song restarts: beat falls back to ~2
    g.update(0.016, 2);
    g.update(0.016, 2.6);
    expect(g.active).not.toBeNull();
  });

  it('keeps gravity running after the clock jumps back', () => {
    const g = new Game({ rng: () => 0.3 });
    g.start(0);
    g.update(0.016, 0);
    g.update(0.016, 40);
    const y = g.active!.y;
    g.update(0.016, 2);
    g.update(0.016, 4.1); // a 2-beat gravity tick on the new clock
    expect(g.active!.y).toBe(y + 1);
  });
});
