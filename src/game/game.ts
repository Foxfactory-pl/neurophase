import { Board } from './board';
import { CONFIG, type GameConfig } from './config';
import type { ModeRules, PlayerSlot } from './modes';
import { encodeCell, randomStyle, type PaletteId } from './blockStyle';
import { Spawner, isAnomaly, pickAnomalyCycle, type PieceKind, type Rng } from './spawner';
import { ANOMALY_CYCLES, type Shape } from './shapes';

export interface ActivePiece {
  /** 0-based player slot that controls this piece */
  player: number;
  kind: PieceKind;
  r: number;
  x: number;
  y: number;
  /** anomaly pieces only: the upcoming shape change */
  morph?: MorphState;
}

/** Anomaly piece schedule: what it turns into next and when. */
export interface MorphState {
  /** music beat at which the piece changes shape */
  at: number;
  /** rotation cycle of the next form, and which rotation of it */
  next: Shape[];
  nextR: number;
  /** last whole beat a `glitch` event was sent for */
  glitchBeat: number;
}

export type GameEvent =
  | { type: 'start' }
  | { type: 'spawn'; piece: ActivePiece }
  | { type: 'step'; piece: ActivePiece } // gravity jump on the beat
  | { type: 'move'; piece: ActivePiece; dx: number }
  | { type: 'rotate'; piece: ActivePiece }
  | { type: 'blocked' } // move/rotate refused
  | { type: 'softDrop'; piece: ActivePiece }
  | { type: 'hardDrop'; piece: ActivePiece; fromY: number; toY: number }
  | { type: 'lock'; piece: ActivePiece; cells: { x: number; y: number }[] }
  | {
      type: 'clear';
      rows: number[];
      removed: { x: number; y: number; v: number }[];
      drops: { x: number; fromY: number; toY: number }[];
      points: number;
      combo: number;
      multiplier: number;
      allClear: boolean;
      /** player whose piece made the clear */
      player: number;
      /** consecutive clearing pieces by that player, this one included (2+ = chain bonus) */
      chain: number;
      /** chain bonus points (already included in `points`) */
      chainPoints: number;
    }
  | { type: 'comboEnd'; combo: number }
  /** a player's piece locked without clearing and broke a chain of `chain` (≥ 2) clearing pieces */
  | { type: 'chainEnd'; player: number; chain: number }
  | { type: 'overdrive'; on: boolean }
  | { type: 'levelUp'; level: number }
  | { type: 'glitch'; piece: ActivePiece; beatsLeft: number } // anomaly foreshadowing, once per beat
  | { type: 'morph'; piece: ActivePiece; from: { x: number; y: number }[]; to: { x: number; y: number }[] }
  /**
   * Battle: the opponent's cleared rows rained onto this board. Every column took one cell
   * per row (`row` = which wave it came with, 0 first); see receiveGarbage.
   */
  | { type: 'garbage'; rows: number; cells: { x: number; y: number; v: number; row: number }[] }
  | { type: 'gameOver'; score: number; lines: number; level: number };

export type GameState = 'idle' | 'playing' | 'paused' | 'over';

/** wall kicks tried in order when a rotation collides (dx, dy) */
export const KICKS: [number, number][] = [
  [0, 0], [-1, 0], [1, 0], [-2, 0], [2, 0], [0, -1], [-1, -1], [1, -1],
];

export interface GameOptions {
  /** board size; defaults to CONFIG.boardW × CONFIG.boardH */
  board?: { w: number; h: number };
  /** rule overrides applied on top of CONFIG (usually GameMode.rules) */
  rules?: ModeRules;
  /** players sharing this board (each gets its own spawn point, piece and queue); defaults to one */
  players?: PlayerSlot[];
  rng?: Rng;
}

/** Per-player piece state on a (possibly shared) board. */
interface PlayerState {
  slot: PlayerSlot;
  active: ActivePiece | null;
  queue: PieceKind[];
  groundedSince: number | null;
  spawnAtBeat: number | null;
  lastTick: number;
  /** consecutive locked pieces that cleared at least one row */
  chain: number;
}

/**
 * One board's worth of game: a well, its piece queue(s), score and timers.
 * Modes with several boards (split screen) run one Game per board; a shared
 * board (co-op) runs several players in one Game, each with their own spawn
 * point, active piece and queue, sharing score, level and overdrive.
 */
export class Game {
  readonly board: Board;
  /** CONFIG merged with the overrides from the constructor / last start() */
  rules: GameConfig;
  private baseRules: GameConfig;
  private spawner: Spawner;
  private rng: Rng;
  private listeners: ((e: GameEvent) => void)[] = [];

  state: GameState = 'idle';
  readonly players: PlayerState[];

  score = 0;
  lines = 0;
  level = 1;
  pieces = 0;
  combo = 0;
  maxCombo = 0;
  /** longest chain of consecutive clearing pieces this game */
  maxChain = 0;
  comboTimer = 0;
  comboWindow: number;
  /** seconds since start (only while playing) */
  time = 0;

  private beat = 0;
  private wasOverdrive = false;
  /** music beat at which the level-up slow motion ends (null = not in slow motion) */
  private slowmoUntil: number | null = null;

  constructor(opts: GameOptions = {}) {
    const w = opts.board?.w ?? CONFIG.boardW;
    const h = opts.board?.h ?? CONFIG.boardH;
    this.baseRules = { ...CONFIG, ...opts.rules, boardW: w, boardH: h };
    this.rules = this.baseRules;
    this.comboWindow = this.rules.comboWindow.start;
    this.board = new Board(w, h);
    this.rng = opts.rng ?? Math.random;
    this.spawner = new Spawner(this.rng, (t, d) => this.rules.tierWeight(t, d));
    const slots = opts.players?.length ? opts.players : [{ index: 0, palette: 'default' as const }];
    this.players = slots.map((slot) => ({
      slot, active: null, queue: [], groundedSince: null, spawnAtBeat: null, lastTick: Number.NaN, chain: 0,
    }));
  }

  /** player 0's piece (the only one in solo modes) */
  get active(): ActivePiece | null {
    return this.players[0].active;
  }
  set active(p: ActivePiece | null) {
    this.players[0].active = p;
  }
  /** player 0's upcoming pieces */
  get queue(): PieceKind[] {
    return this.players[0].queue;
  }
  /** every player's falling piece */
  get actives(): ActivePiece[] {
    return this.players.flatMap((p) => (p.active ? [p.active] : []));
  }
  /**
   * Draw pieces from a different random source from now on (battle: both boards get
   * the same seeded piece sequence). Anomaly shape changes keep using the original rng.
   */
  reseed(rng: Rng) {
    this.spawner = new Spawner(rng, (t, d) => this.rules.tierWeight(t, d));
  }

  /** stop this board without a game over (battle: the other board lost first) */
  halt() {
    if (this.state === 'playing' || this.state === 'paused') this.state = 'over';
  }

  /** clear every falling piece (back to menu) */
  clearActive() {
    for (const p of this.players) p.active = null;
  }

  on(fn: (e: GameEvent) => void) {
    this.listeners.push(fn);
    return () => (this.listeners = this.listeners.filter((l) => l !== fn));
  }

  private emit(e: GameEvent) {
    for (const l of this.listeners) l(e);
  }

  // ── derived values ───────────────────────────────────────
  get difficulty(): number {
    const d = (this.level - 1) / (this.rules.levelForFullDifficulty - 1);
    return Math.min(this.rules.maxDifficulty, d);
  }
  /** 0..1, how far into the game we are (feeds the music) */
  get progress(): number {
    return Math.min(1, this.difficulty);
  }
  get multiplier(): number {
    if (this.combo <= 0) return 1;
    return Math.min(this.rules.comboMultMax, 1 + (this.combo - 1) * this.rules.comboMultStep);
  }
  /** how fast the overdrive timer melts (1 = real time); slower at higher multipliers */
  get comboDecayRate(): number {
    return Math.max(this.rules.comboDecayMin, 1 / (1 + (this.multiplier - 1) * this.rules.comboDecayEase));
  }
  get overdrive(): boolean {
    return this.combo >= this.rules.overdriveAt;
  }
  get gravityBeats(): number {
    const g = this.rules.gravityBeats(this.difficulty);
    return this.slowmo ? g / this.rules.levelUpSlowmo.factor : g;
  }
  /** true during the short level-up slow motion */
  get slowmo(): boolean {
    return this.slowmoUntil !== null;
  }
  shapeOf(p: ActivePiece): Shape {
    return p.kind.cycle[p.r];
  }
  get danger(): number {
    return this.board.stackHeight() / this.board.h;
  }

  // ── lifecycle ────────────────────────────────────────────
  /**
   * Start a fresh game. `rules` swaps the rule overrides for this run (e.g. a
   * different single-player mode on the same board); board size is fixed per Game.
   */
  start(beat = 0, rules?: ModeRules) {
    if (rules) this.rules = { ...this.baseRules, ...rules, boardW: this.board.w, boardH: this.board.h };
    this.board.reset();
    this.spawner.reset();
    Object.assign(this, {
      score: 0, lines: 0, level: 1, pieces: 0, combo: 0, maxCombo: 0, maxChain: 0, comboTimer: 0, time: 0,
    });
    this.comboWindow = this.rules.comboWindow.start;
    for (const pl of this.players) {
      pl.active = null;
      pl.queue = [];
      pl.groundedSince = null;
      pl.spawnAtBeat = null;
      pl.lastTick = Number.NaN;
      pl.chain = 0;
      while (pl.queue.length < this.rules.previewCount) pl.queue.push(this.spawner.next(0, pl.slot.palette));
    }
    this.state = 'playing';
    this.beat = beat;
    this.wasOverdrive = false;
    this.slowmoUntil = null;
    this.emit({ type: 'start' });
    for (const pl of this.players) if (this.state === 'playing') this.spawn(pl);
  }

  /** move every beat-anchored timestamp by `shift` beats (the clock jumped) */
  private rebase(shift: number) {
    if (this.slowmoUntil !== null) this.slowmoUntil += shift;
    for (const pl of this.players) {
      if (pl.spawnAtBeat !== null) pl.spawnAtBeat += shift;
      if (pl.groundedSince !== null) pl.groundedSince += shift;
      const m = pl.active?.morph;
      if (m) {
        m.at += shift;
        if (!Number.isNaN(m.glitchBeat)) m.glitchBeat += Math.round(shift);
      }
    }
    this.resyncTicks();
  }

  private resyncTicks() {
    for (const pl of this.players) pl.lastTick = Number.NaN;
  }

  pause() {
    if (this.state === 'playing') this.state = 'paused';
  }

  resume() {
    if (this.state === 'paused') {
      this.state = 'playing';
      this.resyncTicks(); // resync to the clock, no catch-up burst
    }
  }

  /**
   * Advance the game. `beat` is the continuous beat position of the music clock;
   * gravity jumps happen when it crosses a multiple of `gravityBeats`.
   */
  update(dt: number, beat: number) {
    if (this.state !== 'playing') return;
    this.time += dt;
    // The music clock can jump backwards (AudioContext briefly not running → fallback clock and
    // back, the song restarting). Everything scheduled in beats would then wait for the old
    // beat to come round again: e.g. no piece spawning for many seconds. Shift it all along.
    if (beat < this.beat - 0.25) this.rebase(beat - this.beat);
    this.beat = beat;

    if (this.slowmoUntil !== null && beat >= this.slowmoUntil) {
      this.slowmoUntil = null;
      this.resyncTicks(); // gravity interval changed: resync to the clock
    }

    // overdrive timer runs in real time (slower during the level-up slow motion)
    if (this.combo > 0) {
      const slow = this.slowmo ? this.rules.levelUpSlowmo.factor : 1;
      this.comboTimer -= dt * this.comboDecayRate * slow;
      if (this.comboTimer <= 0) {
        const c = this.combo;
        this.combo = 0;
        this.comboTimer = 0;
        this.emit({ type: 'comboEnd', combo: c });
        this.checkOverdrive();
      }
    }

    for (const pl of this.players) {
      if (this.state !== 'playing') return;
      this.updatePlayer(pl, beat);
    }
  }

  private updatePlayer(pl: PlayerState, beat: number) {
    if (!pl.active) {
      if (pl.spawnAtBeat !== null && beat >= pl.spawnAtBeat) this.spawn(pl);
      return;
    }
    if (pl.active.morph) this.updateMorph(pl, beat);

    const interval = this.gravityBeats;
    const tick = Math.floor(beat / interval + 1e-6);
    if (Number.isNaN(pl.lastTick) || tick < pl.lastTick) {
      pl.lastTick = tick;
      return;
    }
    // at most a couple of steps per frame even if the tab hiccuped
    let steps = Math.min(2, tick - pl.lastTick);
    pl.lastTick = tick;
    while (steps-- > 0 && pl.active) this.gravityStep(pl);
  }

  // ── anomaly ──────────────────────────────────────────────
  /** plan the next shape change `morphBeats` after `fromBeat` */
  private planMorph(p: ActivePiece, fromBeat: number) {
    const next = pickAnomalyCycle(this.rng, this.shapeOf(p).base);
    p.morph = {
      at: fromBeat + this.rules.anomaly.morphBeats,
      next,
      nextR: Math.min(next.length - 1, Math.floor(this.rng() * next.length)),
      glitchBeat: Number.NaN,
    };
  }

  private updateMorph(pl: PlayerState, beat: number) {
    const p = pl.active!;
    const m = p.morph!;
    if (beat >= m.at - 1e-6) {
      this.morph(pl);
      return;
    }
    if (beat >= m.at - this.rules.anomaly.glitchBeats - 1e-6) {
      const b = Math.floor(beat + 1e-6);
      if (b !== m.glitchBeat) {
        m.glitchBeat = b;
        this.emit({ type: 'glitch', piece: p, beatsLeft: Math.round(m.at - b) });
      }
    }
  }

  /** where the next form would sit before wall kicks (centred on the current shape) */
  morphTarget(p: ActivePiece): { shape: Shape; x: number; y: number } | null {
    const m = p.morph;
    if (!m) return null;
    const old = this.shapeOf(p);
    const shape = m.next[m.nextR];
    return { shape, x: p.x + Math.floor((old.w - shape.w) / 2), y: p.y + Math.floor((old.h - shape.h) / 2) };
  }

  /** 0..1 how far into the pre-change glitch window the piece is (0 = calm) */
  glitchLevel(p: ActivePiece, beat = this.beat): number {
    const m = p.morph;
    if (!m) return 0;
    const g = this.rules.anomaly.glitchBeats;
    return Math.min(1, Math.max(0, (beat - (m.at - g)) / g));
  }

  /**
   * Change the anomaly into its planned form (with wall kicks). If that form cannot
   * fit, other forms are tried; if nothing fits it keeps its shape this time.
   */
  private morph(pl: PlayerState) {
    const p = pl.active!;
    const m = p.morph!;
    const old = this.shapeOf(p);
    const from = old.cells.map(([cx, cy]) => ({ x: p.x + cx, y: p.y + cy }));
    const tryCycle = (cycle: Shape[], r: number): boolean => {
      const next = cycle[r];
      const bx = p.x + Math.floor((old.w - next.w) / 2);
      const by = p.y + Math.floor((old.h - next.h) / 2);
      for (const [kx, ky] of KICKS) {
        if (this.fits(next, bx + kx, by + ky, p.player)) {
          p.kind = { ...p.kind, cycle };
          p.r = r;
          p.x = bx + kx;
          p.y = by + ky;
          return true;
        }
      }
      return false;
    };
    let ok = tryCycle(m.next, m.nextR);
    if (!ok) {
      // planned form is blocked: any other form that fits will do
      for (const cycle of shuffle(allAnomalyCycles(old.base), this.rng)) {
        if (tryCycle(cycle, Math.floor(this.rng() * cycle.length))) {
          ok = true;
          break;
        }
      }
    }
    const shape = this.shapeOf(p);
    const to = shape.cells.map(([cx, cy]) => ({ x: p.x + cx, y: p.y + cy }));
    this.planMorph(p, m.at);
    if (ok) this.emit({ type: 'morph', piece: p, from, to });
  }

  /** true if any cell of the shape at (ox, oy) overlaps another player's falling piece */
  private hitsOtherPiece(shape: Shape, ox: number, oy: number, player: number): boolean {
    for (const pl of this.players) {
      const o = pl.active;
      if (!o || o.player === player) continue;
      const os = this.shapeOf(o);
      for (const [cx, cy] of shape.cells) {
        const x = ox + cx - o.x, y = oy + cy - o.y;
        if (x < 0 || y < 0 || x >= os.w || y >= os.h) continue;
        if (os.cells.some(([ax, ay]) => ax === x && ay === y)) return true;
      }
    }
    return false;
  }

  /** board collision plus the other players' falling pieces */
  private fits(shape: Shape, ox: number, oy: number, player: number): boolean {
    return this.board.canPlace(shape, ox, oy) && !this.hitsOtherPiece(shape, ox, oy, player);
  }

  private gravityStep(pl: PlayerState) {
    const p = pl.active!;
    const s = this.shapeOf(p);
    if (this.fits(s, p.x, p.y + 1, p.player)) {
      p.y++;
      pl.groundedSince = null;
      this.emit({ type: 'step', piece: p });
      return;
    }
    // resting on the other player's falling piece, not on the stack: wait for it to move on
    if (this.board.canPlace(s, p.x, p.y + 1)) {
      pl.groundedSince = null;
      return;
    }
    // The piece has been resting since the previous gravity tick (it landed then, or was
    // slid/rotated onto a ledge in between), so count lock delay from there instead of
    // wasting a whole extra tick just noticing it is grounded.
    if (pl.groundedSince === null) pl.groundedSince = this.beat - this.gravityBeats;
    const need = Math.max(this.rules.lockBeats, this.gravityBeats);
    if (this.beat - pl.groundedSince >= need - 1e-6) this.lock(pl);
  }

  /** column a player's pieces appear at: the middle of that player's share of the width */
  spawnX(player: number, shapeW: number): number {
    const n = this.players.length;
    const lane = this.board.w / n;
    return Math.floor(player * lane + (lane - shapeW) / 2);
  }

  private spawn(pl: PlayerState) {
    pl.spawnAtBeat = null;
    const kind = pl.queue[0];
    const shape = kind.cycle[0];
    const player = pl.slot.index;
    const piece: ActivePiece = { player, kind, r: 0, x: this.spawnX(player, shape.w), y: 0 };
    if (!this.board.canPlace(shape, piece.x, piece.y)) {
      piece.y = -1;
      if (!this.board.canPlace(shape, piece.x, piece.y)) {
        pl.queue.shift();
        pl.active = piece;
        return this.gameOver();
      }
    }
    if (this.hitsOtherPiece(shape, piece.x, piece.y, player)) {
      // the other player's piece is parked over this spawn point: try again on the next half beat
      pl.spawnAtBeat = Math.floor(this.beat / 0.5 + 1e-6) * 0.5 + 0.5;
      return;
    }
    pl.queue.shift();
    pl.queue.push(this.spawner.next(this.difficulty, pl.slot.palette));
    pl.active = piece;
    pl.groundedSince = null;
    pl.lastTick = Number.NaN;
    if (isAnomaly(kind)) this.planMorph(piece, Math.round(this.beat));
    this.pieces++;
    this.emit({ type: 'spawn', piece });
  }

  private lock(pl: PlayerState) {
    const p = pl.active!;
    const s = this.shapeOf(p);
    const inside = this.board.place(s, p.x, p.y, encodeCell(p.kind));
    const cells = s.cells.map(([cx, cy]) => ({ x: p.x + cx, y: p.y + cy }));
    pl.active = null;
    this.emit({ type: 'lock', piece: p, cells });
    if (!inside) return this.gameOver();

    const rows = this.board.fullRows();
    if (rows.length) {
      const { removed, drops } = this.board.clearRows(rows);
      const chain = ++pl.chain;
      this.maxChain = Math.max(this.maxChain, chain);
      // every chain step past the first pushes overdrive harder: +1 extra combo at ×2, +2 at ×3…
      const chainSteps = chain - 1;
      this.combo += rows.length + chainSteps * this.rules.chainComboStep;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.comboTimer = this.comboWindow;
      const mult = this.multiplier;
      const allClear = this.board.isEmpty();
      const base = this.rules.linePoints[Math.min(rows.length, this.rules.linePoints.length - 1)] * this.level;
      const chainPoints = chainSteps * this.rules.chainPoints * this.level;
      const points = Math.round(base * mult) + chainPoints + (allClear ? this.rules.allClearBonus * this.level : 0);
      this.score += points;
      this.lines += rows.length;
      this.emit({
        type: 'clear', rows, removed, drops, points, combo: this.combo, multiplier: mult, allClear,
        player: p.player, chain, chainPoints,
      });
      this.checkOverdrive();
      const newLevel = 1 + Math.floor(this.lines / this.rules.linesPerLevel);
      if (newLevel > this.level) this.levelUp(newLevel);
      // the stack shifted under the other players' pieces: lift any that now overlap it
      this.liftPieces();
    } else if (pl.chain > 0) {
      const c = pl.chain;
      pl.chain = 0;
      if (c >= 2) this.emit({ type: 'chainEnd', player: p.player, chain: c });
    }
    // next piece lands on the musical grid: next half beat (a full beat after a clear)
    const q = rows.length ? 1 : 0.5;
    pl.spawnAtBeat = Math.floor(this.beat / q + 1e-6) * q + q;
  }

  /** push falling pieces up until they no longer overlap the stack */
  private liftPieces() {
    for (const o of this.players) {
      const a = o.active;
      if (!a) continue;
      const os = this.shapeOf(a);
      let lift = 0;
      while (!this.board.canPlace(os, a.x, a.y) && lift++ < os.h + 2) a.y--;
    }
  }

  /**
   * Battle attack: for each of `rows`, one cell drops into every column and lands on top of
   * that column's stack (holes underneath stay holes), so each column grows by one. Cells are
   * drawn in `palette` (the attacker's colours) with random looks.
   *
   * A wave never completes a row by itself: on a flat stack every column would land on the
   * same row, so in any row a wave would fill, one of its new cells (picked at random) is
   * left out. A column already full to the top means the board is topped out: game over.
   */
  receiveGarbage(rows: number, palette: PaletteId = 'default', rng: Rng = Math.random) {
    if (this.state !== 'playing' || rows <= 0) return;
    const b = this.board;
    const cells: { x: number; y: number; v: number; row: number }[] = [];
    let toppedOut = false;
    for (let row = 0; row < rows; row++) {
      const wave: { x: number; y: number; v: number; row: number }[] = [];
      for (let x = 0; x < b.w; x++) {
        let top = 0;
        while (top < b.h && b.get(x, top) === 0) top++;
        const y = top - 1;
        if (y < 0) {
          toppedOut = true;
          continue;
        }
        const v = encodeCell(randomStyle(0, rng, palette));
        b.set(x, y, v);
        wave.push({ x, y, v, row });
      }
      for (const y of new Set(wave.map((c) => c.y))) {
        let full = true;
        for (let x = 0; x < b.w && full; x++) if (b.get(x, y) === 0) full = false;
        if (!full) continue;
        const inRow = wave.filter((c) => c.y === y);
        const gap = inRow[Math.min(inRow.length - 1, Math.floor(rng() * inRow.length))];
        b.set(gap.x, gap.y, 0);
        wave.splice(wave.indexOf(gap), 1);
      }
      cells.push(...wave);
    }
    this.emit({ type: 'garbage', rows, cells });
    this.liftPieces();
    if (toppedOut) this.gameOver();
  }

  /** Dev tool (debug.ts, localhost only): jump straight to the next level. */
  debugNextLevel() {
    if (this.state !== 'playing') return;
    this.lines = this.level * this.rules.linesPerLevel;
    this.levelUp(this.level + 1);
  }

  /** Dev tool (debug.ts, localhost only): put an anomaly piece at the front of player `player`'s queue. */
  debugQueueAnomaly(player = 0) {
    const pl = this.players[player];
    if (this.state !== 'playing' || !pl) return;
    pl.queue.unshift(this.spawner.anomaly(pl.slot.palette));
    pl.queue.length = this.rules.previewCount;
  }

  private levelUp(level: number) {
    this.level = level;
    const t = Math.min(1, this.difficulty);
    this.comboWindow = this.rules.comboWindow.start + (this.rules.comboWindow.end - this.rules.comboWindow.start) * t;
    if (this.rules.levelUpSlowmo.beats > 0) {
      this.slowmoUntil = this.beat + this.rules.levelUpSlowmo.beats;
      this.resyncTicks(); // gravity interval changed: resync to the clock
    }
    this.emit({ type: 'levelUp', level });
  }

  private checkOverdrive() {
    const od = this.overdrive;
    if (od !== this.wasOverdrive) {
      this.wasOverdrive = od;
      this.emit({ type: 'overdrive', on: od });
    }
  }

  private gameOver() {
    this.state = 'over';
    this.emit({ type: 'gameOver', score: this.score, lines: this.lines, level: this.level });
  }

  // ── player actions (`player` = slot index; 0 in solo modes) ──
  private pieceOf(player: number): ActivePiece | null {
    return this.players[player]?.active ?? null;
  }

  move(dx: number, player = 0): boolean {
    const p = this.pieceOf(player);
    if (this.state !== 'playing' || !p) return false;
    if (!this.fits(this.shapeOf(p), p.x + dx, p.y, player)) {
      this.emit({ type: 'blocked' });
      return false;
    }
    p.x += dx;
    this.emit({ type: 'move', piece: p, dx });
    return true;
  }

  rotate(dir: 1 | -1, player = 0): boolean {
    const p = this.pieceOf(player);
    if (this.state !== 'playing' || !p || !this.rules.allowRotation) return false;
    const n = p.kind.cycle.length;
    if (n === 1) return false;
    const old = this.shapeOf(p);
    const r = (p.r + dir + n) % n;
    const next = p.kind.cycle[r];
    const bx = p.x + Math.floor((old.w - next.w) / 2);
    const by = p.y + Math.floor((old.h - next.h) / 2);
    for (const [kx, ky] of KICKS) {
      if (this.fits(next, bx + kx, by + ky, player)) {
        p.r = r;
        p.x = bx + kx;
        p.y = by + ky;
        this.emit({ type: 'rotate', piece: p });
        return true;
      }
    }
    this.emit({ type: 'blocked' });
    return false;
  }

  softDrop(player = 0): boolean {
    const pl = this.players[player];
    const p = pl?.active;
    if (this.state !== 'playing' || !p) return false;
    const s = this.shapeOf(p);
    if (this.fits(s, p.x, p.y + 1, player)) {
      p.y++;
      this.score += this.rules.softDropPoints;
      pl.groundedSince = null;
      this.emit({ type: 'softDrop', piece: p });
      return true;
    }
    // blocked only by the other player's piece: don't lock in mid-air
    if (this.board.canPlace(s, p.x, p.y + 1)) {
      this.emit({ type: 'blocked' });
      return false;
    }
    this.lock(pl);
    return false;
  }

  hardDrop(player = 0) {
    const pl = this.players[player];
    const p = pl?.active;
    if (this.state !== 'playing' || !p) return;
    const fromY = p.y;
    const toY = this.ghostY(player);
    p.y = toY;
    this.score += (toY - fromY) * this.rules.hardDropPoints;
    if (this.combo > 0 && toY > fromY) {
      const r = this.rules.hardDropComboRefill;
      this.comboTimer = Math.min(this.comboWindow, this.comboTimer + Math.min(r.max, (toY - fromY) * r.perRow));
    }
    this.emit({ type: 'hardDrop', piece: p, fromY, toY });
    this.lock(pl);
  }

  /** where the player's piece would land (stops on the stack or the other players' pieces) */
  ghostY(player = 0): number {
    const p = this.pieceOf(player);
    if (!p) return 0;
    const s = this.shapeOf(p);
    let y = p.y;
    while (this.fits(s, p.x, y + 1, player)) y++;
    return y;
  }
}

function shuffle<T>(xs: T[], rng: Rng): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** every anomaly rotation cycle except the given form's */
function allAnomalyCycles(exceptBase: string): Shape[][] {
  return ANOMALY_CYCLES.filter((c) => c[0].base !== exceptBase);
}
