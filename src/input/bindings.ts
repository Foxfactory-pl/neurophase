/**
 * Which device controls which player in local multiplayer.
 *
 * Keyboard is split in two halves (WASD and arrows), each always belonging to
 * player 1 or player 2. Gamepads (by browser slot index) can be player 1,
 * player 2 or unassigned ("center" in the settings screen).
 *
 * Single-player modes ignore this: every device drives player 1.
 */

export type KeyboardScheme = 'wasd' | 'arrows';
/** 0 = player 1, 1 = player 2, null = unassigned (gamepads only) */
export type Seat = 0 | 1 | null;

export interface Bindings {
  wasd: 0 | 1;
  arrows: 0 | 1;
  /** gamepad slot index (Gamepad.index) → seat; missing = default for that slot */
  pads: Record<string, Seat>;
}

export const DEFAULT_BINDINGS: Bindings = { wasd: 0, arrows: 1, pads: {} };

/** first pad → P1, second → P2, the rest unassigned */
export function defaultPadSeat(index: number): Seat {
  return index === 0 ? 0 : index === 1 ? 1 : null;
}

export function padSeat(b: Bindings, index: number): Seat {
  const v = b.pads[String(index)];
  return v === undefined ? defaultPadSeat(index) : v;
}

const isPlayer = (v: unknown): v is 0 | 1 => v === 0 || v === 1;

/** Accepts anything (localStorage / server JSON) and returns valid bindings. */
export function normalizeBindings(raw: unknown): Bindings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Bindings, unknown>>;
  const pads: Record<string, Seat> = {};
  if (r.pads && typeof r.pads === 'object') {
    for (const [k, v] of Object.entries(r.pads as Record<string, unknown>)) {
      if (/^\d{1,2}$/.test(k) && (v === null || isPlayer(v))) pads[k] = v;
    }
  }
  return {
    wasd: isPlayer(r.wasd) ? r.wasd : DEFAULT_BINDINGS.wasd,
    arrows: isPlayer(r.arrows) ? r.arrows : DEFAULT_BINDINGS.arrows,
    pads,
  };
}

/**
 * Move a device one step left (-1) or right (+1) between P1 · (unassigned) · P2.
 * Keyboard halves skip the middle: they always belong to someone.
 */
export function shiftSeat(seat: Seat, dir: -1 | 1, allowNone: boolean): Seat {
  const order: Seat[] = allowNone ? [0, null, 1] : [0, 1];
  const i = order.indexOf(seat);
  return order[Math.max(0, Math.min(order.length - 1, (i < 0 ? 0 : i) + dir))];
}
