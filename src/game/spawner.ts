import { CONFIG } from './config';
import { ANOMALY_CYCLES, FAMILIES, type Shape, type Tier } from './shapes';
import { ANOMALY_TIER, randomStyle, type PaletteId } from './blockStyle';

export type Rng = () => number;

/** A spawned piece: which rotation cycle it uses. */
export interface PieceKind {
  family: string;
  tier: Tier;
  cycle: Shape[];
  /** index into BLOCK_PALETTE */
  color: number;
  /** index into TEXTURES */
  texture: number;
}

/** family id of the shape-shifting anomaly piece */
export const ANOMALY_FAMILY = 'anomaly';
/** per-family weight of the anomaly inside its tier (it is a tier of one) */
const ANOMALY_WEIGHT = 1;

export const isAnomaly = (k: PieceKind) => k.tier === ANOMALY_TIER;

/** Probability of each tier at difficulty d (useful for debug overlays and tests). */
export type TierWeight = (tier: number, d: number) => number;

/** Probability of each tier at difficulty d (useful for debug overlays and tests). */
export function tierProbabilities(d: number, tierWeight: TierWeight = CONFIG.tierWeight): number[] {
  const w = [0, 1, 2, 3, 4].map((t) => tierWeight(t, d));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

/** Pick a rotation cycle of a different anomaly form than `current` (by base shape id). */
export function pickAnomalyCycle(rng: Rng, current?: string): Shape[] {
  const pool = current ? ANOMALY_CYCLES.filter((c) => c[0].base !== current) : ANOMALY_CYCLES;
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/**
 * Weighted random pick by tier curve × per-shape weight, with a penalty for
 * repeating any of the last few families (keeps sequences feeling varied).
 * The anomaly takes part as one extra pseudo-family.
 */
export class Spawner {
  private history: string[] = [];
  constructor(
    private rng: Rng = Math.random,
    private tierWeight: TierWeight = CONFIG.tierWeight,
  ) {}

  private penalty(id: string) {
    const recent = this.history.lastIndexOf(id);
    if (recent < 0) return 1;
    return recent === this.history.length - 1 ? 0.15 : 0.5;
  }

  next(d: number, palette: PaletteId = 'default'): PieceKind {
    const weights = FAMILIES.map((f) => this.tierWeight(f.def.tier, d) * f.def.weight * this.penalty(f.def.id));
    weights.push(this.tierWeight(ANOMALY_TIER, d) * ANOMALY_WEIGHT * this.penalty(ANOMALY_FAMILY));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.rng() * total;
    let pick = FAMILIES.length - 1;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    if (pick === FAMILIES.length) return this.anomaly(palette);
    const fam = FAMILIES[pick];
    this.remember(fam.def.id);
    const cycle = fam.cycles[Math.floor(this.rng() * fam.cycles.length)];
    const { color, texture } = randomStyle(fam.def.tier, this.rng, palette);
    return { family: fam.def.id, tier: fam.def.tier, cycle, color, texture };
  }

  /** a fresh anomaly piece (also used by the debug trigger) */
  anomaly(palette: PaletteId = 'default'): PieceKind {
    this.remember(ANOMALY_FAMILY);
    const { color, texture } = randomStyle(ANOMALY_TIER, this.rng, palette);
    return { family: ANOMALY_FAMILY, tier: ANOMALY_TIER, cycle: pickAnomalyCycle(this.rng), color, texture };
  }

  private remember(id: string) {
    this.history.push(id);
    if (this.history.length > 3) this.history.shift();
  }

  reset() {
    this.history = [];
  }
}
