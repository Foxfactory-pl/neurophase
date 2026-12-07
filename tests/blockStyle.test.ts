import { describe, expect, it } from 'vitest';
import {
  BLOCK_PALETTE, NORMAL_COLORS, SPECIAL_COLORS, TEXTURES, decodeCell, encodeCell, randomStyle,
} from '../src/game/blockStyle';
import { Board } from '../src/game/board';

describe('block style', () => {
  it('round-trips every tier/colour/texture through the cell encoding', () => {
    for (let tier = 0; tier < 5; tier++)
      for (let color = 0; color < BLOCK_PALETTE.length; color++)
        for (let texture = 0; texture < TEXTURES.length; texture++) {
          const v = encodeCell({ tier, color, texture });
          expect(v).toBeGreaterThan(0);
          expect(decodeCell(v)).toEqual({ tier, color, texture });
        }
  });

  it('fits in the board storage', () => {
    const b = new Board(1, 1);
    const v = encodeCell({ tier: 4, color: BLOCK_PALETTE.length - 1, texture: TEXTURES.length - 1 });
    b.set(0, 0, v);
    expect(b.get(0, 0)).toBe(v);
  });

  it('keeps normal and special colours apart', () => {
    for (let i = 0; i < 200; i++) {
      const r = (i + 0.5) / 200;
      expect(randomStyle(1, () => r).color).toBeLessThan(NORMAL_COLORS.length);
      const sp = randomStyle(3, () => r).color;
      expect(sp).toBeGreaterThanOrEqual(NORMAL_COLORS.length);
      expect(sp).toBeLessThan(NORMAL_COLORS.length + SPECIAL_COLORS.length);
    }
  });
});
