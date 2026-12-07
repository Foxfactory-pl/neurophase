/**
 * All gameplay tuning in one place.
 */
export const CONFIG = {
  boardW: 10,
  boardH: 20,
  /** how many upcoming pieces are previewed */
  previewCount: 3,
  /** rotation on/off (pieces always spawn in a random orientation either way) */
  allowRotation: true,

  /** lines cleared per level */
  linesPerLevel: 10,
  /** level at which difficulty reaches 1.0; it keeps rising slowly afterwards up to maxDifficulty */
  levelForFullDifficulty: 15,
  maxDifficulty: 1.4,

  /**
   * Gravity: how many beats between one-row "jumps", by difficulty.
   * The beat itself comes from the music's tempo map, so the game also speeds up
   * when the track's BPM rises.
   */
  gravityBeats(d: number): number {
    if (d < 0.2) return 2;
    if (d < 0.55) return 1;
    if (d < 0.95) return 0.5;
    return 0.25;
  },
  /** beats a grounded piece may slide before it locks (at least one gravity step) */
  lockBeats: 1,

  /**
   * Spawn weight per tier as a function of difficulty d.
   * Early game: mostly simple. Weird shapes appear around d≈0.12, anomalies at d≈0.42,
   * and both keep getting more frequent.
   */
  tierWeight(tier: number, d: number): number {
    const ramp = (from: number, to: number) => Math.min(1, Math.max(0, (d - from) / (to - from)));
    switch (tier) {
      case 0:
        return 10 - 7 * ramp(0, 1); // 10 → 3
      case 1:
        return 3 + 4 * ramp(0, 0.6); // 3 → 7
      case 2:
        return 4.5 * ramp(0.12, 0.9) + 1.5 * ramp(1, 1.4); // 0 → 6
      case 3:
        return 3 * ramp(0.42, 1.1) + 2 * ramp(1.1, 1.4); // 0 → 5
      default:
        return 0;
    }
  },

  // ── scoring ──────────────────────────────────────────────
  softDropPoints: 1,
  hardDropPoints: 2,
  /** base points by number of rows cleared at once (index = rows), multiplied by level */
  linePoints: [0, 100, 300, 500, 800, 1200],
  allClearBonus: 2500,

  // ── overdrive (time-limited bonus for fast clears) ───────
  /** seconds the bonus survives without another clear, at difficulty 0 and at full difficulty */
  comboWindow: { start: 10, end: 6 },
  /** score multiplier = 1 + combo * comboMultStep (capped) */
  comboMultStep: 0.5,
  comboMultMax: 8,
  /** combo at which the game is "in overdrive" (visual + music threshold) */
  overdriveAt: 3,
};

export type GameConfig = typeof CONFIG;
