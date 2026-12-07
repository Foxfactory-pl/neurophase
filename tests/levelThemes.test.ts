import { describe, it, expect } from 'vitest';
import { hexToHsl, hsl, invertSpec, themeForLevel, THEMES, PRIMARY_HUES } from '../src/render/levelThemes';
import { NORMAL_COLORS, PLAYER1_COLORS, PLAYER2_COLORS } from '../src/game/blockStyle';
import { layerOnLevel, musicLevelFor, type LayerDef } from '../src/audio/music';

const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length];
};

describe('level themes', () => {
  it('level 1 is the original look', () => {
    const { spec } = themeForLevel(1, { solo: true });
    expect(spec.solo).toEqual([...NORMAL_COLORS]);
    expect(spec.p1).toEqual([...PLAYER1_COLORS]);
    expect(spec.p2).toEqual([...PLAYER2_COLORS]);
    expect(spec.themeMix).toBe(0);
  });

  it('levels 2–5 are the fixed themes; co-op gets them unvaried', () => {
    expect(themeForLevel(2, { solo: false }).spec).toBe(THEMES.CLUB);
    expect(themeForLevel(3, { solo: false }).spec).toBe(THEMES.TOXIC);
    expect(themeForLevel(4, { solo: false }).spec).toBe(THEMES.CANDY);
    expect(themeForLevel(5, { solo: false }).spec).toBe(THEMES.MONO);
  });

  it('single player gets a slight variation, but keeps the theme', () => {
    const v = themeForLevel(3, { solo: true, rng: seq(0.9, 0.5) }).spec;
    expect(v.id).toBe('toxic');
    expect(v.solo).not.toEqual(THEMES.TOXIC.solo);
    const [h0] = hexToHsl(THEMES.TOXIC.solo[0]);
    const [h1] = hexToHsl(v.solo[0]);
    expect(Math.abs(h1 - h0)).toBeLessThan(13);
  });

  it('level 5 stays black and white in single player and flips sides', () => {
    const v = themeForLevel(5, { solo: true, rng: seq(0.95, 0.1) }).spec;
    for (const c of v.solo) expect(hexToHsl(c)[1]).toBeLessThan(0.05);
    const light = invertSpec(v);
    expect(light.inverted).toBe(true);
    expect(hexToHsl(light.solo[0])[2]).toBeLessThan(0.2);
    expect(invertSpec(light).inverted).toBeFalsy();
    // P2 is grey on both sides
    for (const t of [v, light]) for (const c of t.p2) expect(hexToHsl(c)[2]).toBeGreaterThan(0.35);
  });

  it('level 6+ picks a strong hue, never the one before, P2 complementary', () => {
    const a = themeForLevel(6, { solo: true, rng: seq(0) });
    expect(PRIMARY_HUES).toContain(a.hue);
    const b = themeForLevel(7, { solo: true, rng: seq(0), prevHue: a.hue });
    expect(b.hue).not.toBe(a.hue);
    const [h1] = hexToHsl(b.spec.p1[2]);
    const [h2] = hexToHsl(b.spec.p2[2]);
    // angular distance between the two hues: ~180° apart
    const d = Math.abs(((h2 - h1 + 540) % 360) - 180);
    expect(d).toBeGreaterThan(155);
  });

  it('hsl round-trips', () => {
    for (const hex of ['#ff1f4f', '#39ff14', '#3ac8ff', '#808080']) {
      const [h, s, l] = hexToHsl(hex);
      expect(hsl(h, s, l)).toBe(hex);
    }
  });
});

describe('music levels', () => {
  const defs: LayerDef[] = [
    { id: 'kick', segments: [] },
    { id: 'a', segments: [], levels: [1] },
    { id: 'b', segments: [], levels: [2] },
    { id: 'c', segments: [], levels: [6] },
  ];
  it('untagged layers play on every level', () => {
    expect(layerOnLevel(defs[0], 4)).toBe(true);
    expect(layerOnLevel(defs[1], 2)).toBe(false);
    expect(layerOnLevel(defs[2], 2)).toBe(true);
    expect(layerOnLevel(defs[2], null)).toBe(true);
  });
  it('levels past the last tagged one reuse it', () => {
    expect(musicLevelFor(defs, 9)).toBe(6);
    expect(musicLevelFor(defs, 3)).toBe(3);
    expect(musicLevelFor([{ id: 'x', segments: [] }], 4)).toBe(4);
  });
});
