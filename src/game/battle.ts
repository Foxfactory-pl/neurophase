import type { Game } from './game';
import type { ModeRules } from './modes';
import type { Rng } from './spawner';

/**
 * CROSSTALK: two boards, one per player, wired together. Every row a player clears
 * rains down on the other board (Game.receiveGarbage: one cell per column per row).
 * The first board to top out loses; the other one is halted where it stands.
 *
 * Both boards draw their pieces from the same seed, so neither player gets a luckier
 * sequence (anomaly shape changes stay random).
 */
export class Battle {
  /** rows each player has sent to the other */
  sent: number[];
  /** player index of the winner, null while the match runs */
  winner: number | null = null;
  /** fires once when a board tops out */
  onEnd: (winner: number) => void = () => {};

  constructor(
    readonly games: Game[],
    private garbageRng: Rng = Math.random,
  ) {
    this.sent = games.map(() => 0);
    games.forEach((g, i) => {
      g.on((e) => {
        if (this.winner !== null) return;
        if (e.type === 'clear') this.attack(i, e.rows.length);
        else if (e.type === 'gameOver') this.end(this.opponent(i));
      });
    });
  }

  opponent(i: number) {
    return (i + 1) % this.games.length;
  }

  private attack(from: number, rows: number) {
    this.sent[from] += rows;
    const palette = this.games[from].players[0].slot.palette;
    this.games[this.opponent(from)].receiveGarbage(rows, palette, this.garbageRng);
  }

  private end(winner: number) {
    this.winner = winner;
    for (const g of this.games) g.halt();
    this.onEnd(winner);
  }

  start(beat: number, rules?: ModeRules, seed = Math.floor(Math.random() * 2 ** 32)) {
    this.winner = null;
    this.sent = this.games.map(() => 0);
    for (const g of this.games) {
      g.reseed(mulberry32(seed));
      g.start(beat, rules);
    }
  }

  pause() {
    for (const g of this.games) g.pause();
  }

  resume() {
    for (const g of this.games) g.resume();
  }
}

/** small seeded PRNG (same seed → same sequence on both boards) */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
