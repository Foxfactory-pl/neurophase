import { CONFIG } from './config';
import { FAMILIES, type Shape } from './shapes';

export type Rng = () => number;

/** A spawned piece: which rotation cycle it uses. */
export interface PieceKind {
  family: string;
  tier: 0 | 1 | 2 | 3;
  cycle: Shape[];
}

/** Probability of each tier at difficulty d (useful for debug overlays and tests). */
export function tierProbabilities(d: number): number[] {
  const w = [0, 1, 2, 3].map((t) => CONFIG.tierWeight(t, d));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

/**
 * Weighted random pick by tier curve × per-shape weight, with a penalty for
 * repeating any of the last few families (keeps sequences feeling varied).
 */
export class Spawner {
  private history: string[] = [];
  constructor(private rng: Rng = Math.random) {}

  next(d: number): PieceKind {
    const weights = FAMILIES.map((f) => {
      let w = CONFIG.tierWeight(f.def.tier, d) * f.def.weight;
      const recent = this.history.lastIndexOf(f.def.id);
      if (recent >= 0) w *= recent === this.history.length - 1 ? 0.15 : 0.5;
      return w;
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.rng() * total;
    let fam = FAMILIES[FAMILIES.length - 1];
    for (let i = 0; i < FAMILIES.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        fam = FAMILIES[i];
        break;
      }
    }
    this.history.push(fam.def.id);
    if (this.history.length > 3) this.history.shift();
    const cycle = fam.cycles[Math.floor(this.rng() * fam.cycles.length)];
    return { family: fam.def.id, tier: fam.def.tier, cycle };
  }

  reset() {
    this.history = [];
  }
}
