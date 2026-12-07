import { Board } from './board';
import { CONFIG } from './config';
import { Spawner, type PieceKind, type Rng } from './spawner';
import type { Shape } from './shapes';

export interface ActivePiece {
  kind: PieceKind;
  r: number;
  x: number;
  y: number;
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
    }
  | { type: 'comboEnd'; combo: number }
  | { type: 'overdrive'; on: boolean }
  | { type: 'levelUp'; level: number }
  | { type: 'gameOver'; score: number; lines: number; level: number };

export type GameState = 'idle' | 'playing' | 'paused' | 'over';

const KICKS: [number, number][] = [
  [0, 0], [-1, 0], [1, 0], [-2, 0], [2, 0], [0, -1], [-1, -1], [1, -1],
];

export class Game {
  readonly board = new Board(CONFIG.boardW, CONFIG.boardH);
  private spawner: Spawner;
  private listeners: ((e: GameEvent) => void)[] = [];

  state: GameState = 'idle';
  active: ActivePiece | null = null;
  queue: PieceKind[] = [];

  score = 0;
  lines = 0;
  level = 1;
  pieces = 0;
  combo = 0;
  maxCombo = 0;
  comboTimer = 0;
  comboWindow: number = CONFIG.comboWindow.start;
  /** seconds since start (only while playing) */
  time = 0;

  private beat = 0;
  private lastTick = Number.NaN;
  private groundedSince: number | null = null;
  private spawnAtBeat: number | null = null;
  private wasOverdrive = false;

  constructor(rng?: Rng) {
    this.spawner = new Spawner(rng);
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
    const d = (this.level - 1) / (CONFIG.levelForFullDifficulty - 1);
    return Math.min(CONFIG.maxDifficulty, d);
  }
  /** 0..1, how far into the game we are (feeds the music) */
  get progress(): number {
    return Math.min(1, this.difficulty);
  }
  get multiplier(): number {
    if (this.combo <= 0) return 1;
    return Math.min(CONFIG.comboMultMax, 1 + (this.combo - 1) * CONFIG.comboMultStep);
  }
  get overdrive(): boolean {
    return this.combo >= CONFIG.overdriveAt;
  }
  get gravityBeats(): number {
    return CONFIG.gravityBeats(this.difficulty);
  }
  shapeOf(p: ActivePiece): Shape {
    return p.kind.cycle[p.r];
  }
  get danger(): number {
    return this.board.stackHeight() / this.board.h;
  }

  // ── lifecycle ────────────────────────────────────────────
  start(beat = 0) {
    this.board.reset();
    this.spawner.reset();
    Object.assign(this, {
      score: 0, lines: 0, level: 1, pieces: 0, combo: 0, maxCombo: 0, comboTimer: 0, time: 0,
    });
    this.comboWindow = CONFIG.comboWindow.start;
    this.queue = [];
    while (this.queue.length < CONFIG.previewCount) this.queue.push(this.spawner.next(0));
    this.state = 'playing';
    this.beat = beat;
    this.lastTick = Number.NaN;
    this.wasOverdrive = false;
    this.emit({ type: 'start' });
    this.spawn();
  }

  pause() {
    if (this.state === 'playing') this.state = 'paused';
  }

  resume() {
    if (this.state === 'paused') {
      this.state = 'playing';
      this.lastTick = Number.NaN; // resync to the clock, no catch-up burst
    }
  }

  /**
   * Advance the game. `beat` is the continuous beat position of the music clock;
   * gravity jumps happen when it crosses a multiple of `gravityBeats`.
   */
  update(dt: number, beat: number) {
    if (this.state !== 'playing') return;
    this.time += dt;
    this.beat = beat;

    // overdrive timer runs in real time
    if (this.combo > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        const c = this.combo;
        this.combo = 0;
        this.comboTimer = 0;
        this.emit({ type: 'comboEnd', combo: c });
        this.checkOverdrive();
      }
    }

    if (!this.active) {
      if (this.spawnAtBeat !== null && beat >= this.spawnAtBeat) this.spawn();
      return;
    }

    const interval = this.gravityBeats;
    const tick = Math.floor(beat / interval + 1e-6);
    if (Number.isNaN(this.lastTick) || tick < this.lastTick) {
      this.lastTick = tick;
      return;
    }
    // at most a couple of steps per frame even if the tab hiccuped
    let steps = Math.min(2, tick - this.lastTick);
    this.lastTick = tick;
    while (steps-- > 0 && this.active) this.gravityStep();
  }

  private gravityStep() {
    const p = this.active!;
    const s = this.shapeOf(p);
    if (this.board.canPlace(s, p.x, p.y + 1)) {
      p.y++;
      this.groundedSince = null;
      this.emit({ type: 'step', piece: p });
      return;
    }
    if (this.groundedSince === null) {
      this.groundedSince = this.beat;
      return;
    }
    const need = Math.max(CONFIG.lockBeats, this.gravityBeats);
    if (this.beat - this.groundedSince >= need - 1e-6) this.lock();
  }

  private spawn() {
    this.spawnAtBeat = null;
    const kind = this.queue.shift()!;
    this.queue.push(this.spawner.next(this.difficulty));
    const shape = kind.cycle[0];
    const piece: ActivePiece = { kind, r: 0, x: Math.floor((this.board.w - shape.w) / 2), y: 0 };
    if (!this.board.canPlace(shape, piece.x, piece.y)) {
      piece.y = -1;
      if (!this.board.canPlace(shape, piece.x, piece.y)) {
        this.active = piece;
        return this.gameOver();
      }
    }
    this.active = piece;
    this.groundedSince = null;
    this.lastTick = Number.NaN;
    this.pieces++;
    this.emit({ type: 'spawn', piece });
  }

  private lock() {
    const p = this.active!;
    const s = this.shapeOf(p);
    const inside = this.board.place(s, p.x, p.y, p.kind.tier + 1);
    const cells = s.cells.map(([cx, cy]) => ({ x: p.x + cx, y: p.y + cy }));
    this.active = null;
    this.emit({ type: 'lock', piece: p, cells });
    if (!inside) return this.gameOver();

    const rows = this.board.fullRows();
    if (rows.length) {
      const { removed, drops } = this.board.clearRows(rows);
      this.combo += rows.length;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.comboTimer = this.comboWindow;
      const mult = this.multiplier;
      const allClear = this.board.isEmpty();
      const base = CONFIG.linePoints[Math.min(rows.length, CONFIG.linePoints.length - 1)] * this.level;
      const points = Math.round(base * mult) + (allClear ? CONFIG.allClearBonus * this.level : 0);
      this.score += points;
      this.lines += rows.length;
      this.emit({
        type: 'clear', rows, removed, drops, points, combo: this.combo, multiplier: mult, allClear,
      });
      this.checkOverdrive();
      const newLevel = 1 + Math.floor(this.lines / CONFIG.linesPerLevel);
      if (newLevel > this.level) {
        this.level = newLevel;
        const t = Math.min(1, this.difficulty);
        this.comboWindow = CONFIG.comboWindow.start + (CONFIG.comboWindow.end - CONFIG.comboWindow.start) * t;
        this.emit({ type: 'levelUp', level: newLevel });
      }
    }
    // next piece lands on the musical grid: next half beat (a full beat after a clear)
    const q = rows.length ? 1 : 0.5;
    this.spawnAtBeat = Math.floor(this.beat / q + 1e-6) * q + q;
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

  // ── player actions ───────────────────────────────────────
  move(dx: number): boolean {
    const p = this.active;
    if (this.state !== 'playing' || !p) return false;
    if (!this.board.canPlace(this.shapeOf(p), p.x + dx, p.y)) {
      this.emit({ type: 'blocked' });
      return false;
    }
    p.x += dx;
    this.emit({ type: 'move', piece: p, dx });
    return true;
  }

  rotate(dir: 1 | -1): boolean {
    const p = this.active;
    if (this.state !== 'playing' || !p || !CONFIG.allowRotation) return false;
    const n = p.kind.cycle.length;
    if (n === 1) return false;
    const old = this.shapeOf(p);
    const r = (p.r + dir + n) % n;
    const next = p.kind.cycle[r];
    const bx = p.x + Math.floor((old.w - next.w) / 2);
    const by = p.y + Math.floor((old.h - next.h) / 2);
    for (const [kx, ky] of KICKS) {
      if (this.board.canPlace(next, bx + kx, by + ky)) {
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

  softDrop(): boolean {
    const p = this.active;
    if (this.state !== 'playing' || !p) return false;
    if (this.board.canPlace(this.shapeOf(p), p.x, p.y + 1)) {
      p.y++;
      this.score += CONFIG.softDropPoints;
      this.groundedSince = null;
      this.emit({ type: 'softDrop', piece: p });
      return true;
    }
    this.lock();
    return false;
  }

  hardDrop() {
    const p = this.active;
    if (this.state !== 'playing' || !p) return;
    const fromY = p.y;
    const toY = this.ghostY();
    p.y = toY;
    this.score += (toY - fromY) * CONFIG.hardDropPoints;
    this.emit({ type: 'hardDrop', piece: p, fromY, toY });
    this.lock();
  }

  ghostY(): number {
    const p = this.active;
    if (!p) return 0;
    const s = this.shapeOf(p);
    let y = p.y;
    while (this.board.canPlace(s, p.x, y + 1)) y++;
    return y;
  }
}
