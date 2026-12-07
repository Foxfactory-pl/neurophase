import { describe, it, expect } from 'vitest';
import { filterLift, toneCutoff, type LayerDef } from '../src/audio/music';

const layers: LayerDef[] = [
  { id: 'synth', segments: [], gain: { base: 0.55, progress: [0, 0.3], combo: [1, 3] } },
  { id: 'drums', segments: [], gain: { base: 0.3, progress: [0.05, 0.25], combo: [1, 2] } },
];

describe('tone filter', () => {
  it('rests partially closed when nothing overrides the base mix', () => {
    expect(filterLift(layers, { progress: 0, combo: 0, danger: 0 })).toBe(0);
    expect(toneCutoff(0)).toBeCloseTo(3000);
  });
  it('opens fully on a slight override', () => {
    // progress 0.1 → drums ramp 0.25, still under its base 0.3 → resting
    expect(filterLift(layers, { progress: 0.1, combo: 0, danger: 0 })).toBe(0);
    // progress 0.12 → drums 0.35 → lift (0.35-0.3)/0.7 ≈ 0.07: partly open
    const partial = toneCutoff(filterLift(layers, { progress: 0.12, combo: 0, danger: 0 }));
    expect(partial).toBeGreaterThan(3000);
    expect(partial).toBeLessThan(20000);
    // progress 0.15 → drums 0.5 → lift ≈ 0.29: fully open
    expect(toneCutoff(filterLift(layers, { progress: 0.15, combo: 0, danger: 0 }))).toBeCloseTo(20000);
  });
  it('is monotonic in lift', () => {
    let prev = 0;
    for (let l = 0; l <= 1; l += 0.01) {
      const c = toneCutoff(l);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
  });
});
