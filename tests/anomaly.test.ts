import { describe, expect, it } from 'vitest';
import { Game, type GameEvent } from '../src/game/game';
import { ANOMALY_CYCLES, ANOMALY_FORMS } from '../src/game/shapes';
import { Spawner, isAnomaly, tierProbabilities } from '../src/game/spawner';
import { ANOMALY_COLORS, BLOCK_PALETTE, decodeCell, randomStyle } from '../src/game/blockStyle';
import { CONFIG } from '../src/game/config';

/** seeded rng so runs are repeatable */
const lcg = (seed = 7) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/** a game whose next piece is an anomaly, spawned at beat 0 */
function anomalyGame() {
  const g = new Game({ rng: lcg() });
  const events: GameEvent[] = [];
  g.on((e) => events.push(e));
  g.start(0);
  // put an anomaly at the front of the queue
  g.queue.unshift(new Spawner(lcg(5)).anomaly());
  g.queue.length = g.rules.previewCount;
  g.hardDrop(); // lock the opening piece; the anomaly spawns on the next half beat
  g.update(0.016, 0.5);
  return { g, events };
}

describe('anomaly shapes', () => {
  it('has 8-12 forms', () => {
    expect(ANOMALY_FORMS.length).toBeGreaterThanOrEqual(8);
    expect(ANOMALY_FORMS.length).toBeLessThanOrEqual(12);
    expect(ANOMALY_CYCLES.length).toBeGreaterThanOrEqual(ANOMALY_FORMS.length);
  });

  it('only shows up later in the game', () => {
    expect(tierProbabilities(0)[4]).toBe(0);
    expect(tierProbabilities(1)[4]).toBeGreaterThan(0.02);
    const s = new Spawner(lcg(3));
    const kinds = Array.from({ length: 2000 }, () => s.next(1.4));
    expect(kinds.some(isAnomaly)).toBe(true);
  });

  it('uses its own colours', () => {
    const c = randomStyle(4, () => 0.5).color;
    expect(ANOMALY_COLORS as readonly string[]).toContain(BLOCK_PALETTE[c]);
  });
});

describe('anomaly piece', () => {
  it('glitches for the last beats, then changes shape on the beat', () => {
    const { g, events } = anomalyGame();
    const p = g.active!;
    expect(isAnomaly(p.kind)).toBe(true);
    expect(events.some((e) => e.type === 'spawn' && isAnomaly(e.piece.kind))).toBe(true);
    const { morphBeats, glitchBeats } = CONFIG.anomaly;
    const at = p.morph!.at;
    expect(at).toBeCloseTo(Math.round(0.5) + morphBeats);
    const before = p.kind.cycle[p.r].base;
    const planned = p.morph!.next[0].base;

    // calm until the glitch window
    for (let b = 0.5; b < at - glitchBeats - 0.01; b += 0.25) g.update(0.016, b);
    expect(events.filter((e) => e.type === 'glitch')).toHaveLength(0);
    expect(g.glitchLevel(p)).toBe(0);

    // one glitch event per beat in the window, counting down
    for (let b = at - glitchBeats; b < at - 0.01; b += 0.25) g.update(0.016, b);
    const glitches = events.filter((e): e is Extract<GameEvent, { type: 'glitch' }> => e.type === 'glitch');
    expect(glitches.map((e) => e.beatsLeft)).toEqual([4, 3, 2, 1]);
    expect(g.glitchLevel(p)).toBeGreaterThan(0.9);

    g.update(0.016, at);
    const morph = events.find((e) => e.type === 'morph');
    expect(morph).toBeDefined();
    const now = g.active!;
    expect(now.kind.cycle[now.r].base).toBe(planned);
    expect(planned).not.toBe(before);
    // and the next change is already planned
    expect(now.morph!.at).toBeCloseTo(at + morphBeats);
  });

  it('locks into the board with the anomaly tier', () => {
    const { g } = anomalyGame();
    g.hardDrop();
    const tiers = new Set<number>();
    for (let i = 0; i < g.board.cells.length; i++) if (g.board.cells[i]) tiers.add(decodeCell(g.board.cells[i]).tier);
    expect(tiers.has(4)).toBe(true);
  });

  it('never morphs into the stack when walled in', () => {
    const { g } = anomalyGame();
    const p = g.active!;
    for (let i = 0; i < 6; i++) g.softDrop(); // away from the open space above the well
    const cellsOf = () => {
      const a = g.active!;
      return a.kind.cycle[a.r].cells.map(([cx, cy]) => `${a.x + cx},${a.y + cy}`);
    };
    const free = new Set(cellsOf());
    // wall it in completely
    for (let y = 0; y < g.board.h; y++)
      for (let x = 0; x < g.board.w; x++) if (!free.has(`${x},${y}`)) g.board.set(x, y, 1);
    const at = p.morph!.at;
    g.update(0.016, at);
    // only a form that fits inside its own cells (a smaller one) may appear; otherwise it keeps its shape
    for (const c of cellsOf()) expect(free.has(c)).toBe(true);
    expect(g.active!.morph!.at).toBeCloseTo(at + CONFIG.anomaly.morphBeats); // next change still scheduled
  });
});
