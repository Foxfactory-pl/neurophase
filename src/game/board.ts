import type { Shape } from './shapes';

/**
 * The well. y = 0 is the top row. Cells store 0 for empty, otherwise a packed
 * block style (see encodeCell in blockStyle.ts) so the renderer can colour them.
 */
export class Board {
  readonly w: number;
  readonly h: number;
  readonly cells: Uint16Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.cells = new Uint16Array(w * h);
  }

  get(x: number, y: number): number {
    return this.cells[y * this.w + x];
  }

  set(x: number, y: number, v: number) {
    this.cells[y * this.w + x] = v;
  }

  /** Cells above the top (y < 0) are allowed so pieces can spawn partly hidden. */
  canPlace(shape: Shape, ox: number, oy: number): boolean {
    for (const [cx, cy] of shape.cells) {
      const x = ox + cx;
      const y = oy + cy;
      if (x < 0 || x >= this.w || y >= this.h) return false;
      if (y >= 0 && this.get(x, y) !== 0) return false;
    }
    return true;
  }

  /** Writes the piece; returns false if any cell ended above the top (lock-out). */
  place(shape: Shape, ox: number, oy: number, value: number): boolean {
    let inside = true;
    for (const [cx, cy] of shape.cells) {
      const y = oy + cy;
      if (y < 0) inside = false;
      else this.set(ox + cx, y, value);
    }
    return inside;
  }

  fullRows(): number[] {
    const rows: number[] = [];
    for (let y = 0; y < this.h; y++) {
      let full = true;
      for (let x = 0; x < this.w; x++) if (this.get(x, y) === 0) { full = false; break; }
      if (full) rows.push(y);
    }
    return rows;
  }

  /**
   * Removes the given rows and collapses everything above them.
   * Returns the removed cells and, for every surviving cell that moved, how far it dropped.
   */
  clearRows(rows: number[]): {
    removed: { x: number; y: number; v: number }[];
    drops: { x: number; fromY: number; toY: number }[];
  } {
    const removed: { x: number; y: number; v: number }[] = [];
    const drops: { x: number; fromY: number; toY: number }[] = [];
    if (rows.length === 0) return { removed, drops };
    const rowSet = new Set(rows);
    for (const y of rows) for (let x = 0; x < this.w; x++) removed.push({ x, y, v: this.get(x, y) });

    const next = new Uint16Array(this.cells.length);
    let target = this.h - 1;
    for (let y = this.h - 1; y >= 0; y--) {
      if (rowSet.has(y)) continue;
      for (let x = 0; x < this.w; x++) {
        const v = this.get(x, y);
        next[target * this.w + x] = v;
        if (v && target !== y) drops.push({ x, fromY: y, toY: target });
      }
      target--;
    }
    this.cells.set(next);
    return { removed, drops };
  }

  isEmpty(): boolean {
    return this.cells.every((v) => v === 0);
  }

  /** Height of the stack (0 = empty), used for "danger" visuals and music. */
  stackHeight(): number {
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) if (this.get(x, y)) return this.h - y;
    return 0;
  }

  reset() {
    this.cells.fill(0);
  }
}
