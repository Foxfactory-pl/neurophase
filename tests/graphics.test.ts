import { describe, expect, it } from 'vitest';
import { defaultGraphics, GRAPHICS_PRESETS, graphicsLabel, matchPreset, sanitizeGraphics, stepGraphics } from '../src/render/graphics';

describe('graphics settings', () => {
  it('defaults to medium on touch or low-core devices, high otherwise', () => {
    expect(defaultGraphics({ coarse: true, cores: 8 }).quality).toBe('medium');
    expect(defaultGraphics({ coarse: false, cores: 4 }).quality).toBe('medium');
    expect(defaultGraphics({ coarse: false, cores: 8 })).toEqual({ quality: 'high', ...GRAPHICS_PRESETS.high });
  });

  it('choosing a preset applies all its knobs', () => {
    const high = defaultGraphics({ cores: 8 });
    const low = stepGraphics(high, 'quality', 1); // high → wraps to low
    expect(low).toEqual({ quality: 'low', ...GRAPHICS_PRESETS.low });
    expect(stepGraphics(low, 'quality', 1).quality).toBe('medium');
  });

  it('changing a knob by hand makes it custom, and back to a preset when it matches again', () => {
    const high = defaultGraphics({ cores: 8 });
    const noBloom = stepGraphics(high, 'bloom', 1);
    expect(noBloom.bloom).toBe(false);
    expect(noBloom.quality).toBe('custom');
    expect(graphicsLabel(noBloom, 'quality')).toBe('CUSTOM');
    expect(stepGraphics(noBloom, 'bloom', 1).quality).toBe('high');
  });

  it('stepping the preset from custom lands on an end of the list', () => {
    const custom = { ...defaultGraphics({ cores: 8 }), bloom: false, quality: 'custom' as const };
    expect(stepGraphics(custom, 'quality', 1).quality).toBe('low');
    expect(stepGraphics(custom, 'quality', -1).quality).toBe('high');
  });

  it('sanitizes stored values: keeps valid ones, drops junk, recomputes the preset', () => {
    const base = defaultGraphics({ cores: 8 });
    const g = sanitizeGraphics({ resolution: 0.5, bloom: 'yes', particles: 'off', mist: false, quality: 'high' }, base);
    expect(g.resolution).toBe(0.5);
    expect(g.bloom).toBe(true);
    expect(g.particles).toBe('off');
    expect(g.mist).toBe(false);
    expect(g.quality).toBe('custom');
    expect(sanitizeGraphics(null, base)).toEqual(base);
    expect(matchPreset(GRAPHICS_PRESETS.low)).toBe('low');
  });
});
