import { describe, expect, it } from 'vitest';
import { FAMILIES } from '../src/game/shapes';
import { GLYPH_H, dropOrder, logoLayout, mulberry32 } from '../src/render/logoLayout';

const shapeIds = new Set(FAMILIES.flatMap((f) => f.cycles.flat()).map((s) => s.id));

describe('logo layout', () => {
  const layout = logoLayout();

  it('tiles every letter with real game pieces, no overlaps', () => {
    const seen = new Set<string>();
    for (const p of layout) {
      expect(shapeIds.has(p.shape) || p.shape === 'mono').toBe(true);
      for (const [x, y] of p.cells) {
        const k = `${x},${y}`;
        expect(seen.has(k)).toBe(false);
        seen.add(k);
      }
    }
    expect(seen.size).toBeGreaterThan(120);
  });

  it('barely needs single cells', () => {
    expect(layout.filter((p) => p.cells.length === 1).length).toBeLessThanOrEqual(2);
  });

  it('drops pieces bottom-up: nothing lands before the pieces underneath it', () => {
    const order = dropOrder(layout, mulberry32(1))!;
    expect(order).not.toBeNull();
    expect(new Set(order).size).toBe(layout.length);
    const landed = new Set<string>();
    for (const i of order) {
      for (const [x, y] of layout[i].cells) {
        for (let yy = y + 1; yy < GLYPH_H; yy++) {
          const under = layout.findIndex((p, j) => j !== i && p.cells.some(([cx, cy]) => cx === x && cy === yy));
          if (under >= 0) expect(landed.has(String(under))).toBe(true);
        }
      }
      landed.add(String(i));
    }
  });
});
