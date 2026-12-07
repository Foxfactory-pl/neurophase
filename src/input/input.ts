import { DEFAULT_BINDINGS, padSeat, type Bindings } from './bindings';

/**
 * Unified input: keyboard, gamepad (standard mapping) and touch gestures → actions.
 *
 * With one player every device drives player 0. With two (co-op) the keyboard
 * splits into WASD and arrow halves and each gamepad drives the player it is
 * seated as in `bindings`.
 *
 * Game actions auto-repeat (DAS) for left/right/soft drop.
 * Menu actions (up/down/left/right/confirm/back) are emitted for UI navigation.
 */

export type GameAction = 'left' | 'right' | 'rotateCW' | 'rotateCCW' | 'softDrop' | 'hardDrop' | 'pause';
export type MenuAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back';

const DAS = 0.17;
const ARR = 0.05;
const SOFT_ARR = 0.035;

const KEYMAP: Record<string, GameAction> = {
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  ArrowUp: 'rotateCW', KeyW: 'rotateCW', KeyX: 'rotateCW',
  KeyZ: 'rotateCCW', KeyQ: 'rotateCCW', ControlLeft: 'rotateCCW',
  ArrowDown: 'softDrop', KeyS: 'softDrop',
  Space: 'hardDrop',
  Escape: 'pause', KeyP: 'pause',
};
/** co-op: left half of the keyboard */
export const WASD_KEYS: Record<string, GameAction> = {
  KeyA: 'left', KeyD: 'right', KeyW: 'rotateCW', KeyE: 'rotateCW', KeyQ: 'rotateCCW',
  KeyS: 'softDrop', Space: 'hardDrop', ShiftLeft: 'hardDrop',
};
/** co-op: right half of the keyboard */
export const ARROW_KEYS: Record<string, GameAction> = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'rotateCW', Period: 'rotateCW',
  Slash: 'rotateCCW', ShiftRight: 'rotateCCW', ControlRight: 'rotateCCW',
  ArrowDown: 'softDrop', Enter: 'hardDrop', NumpadEnter: 'hardDrop', Numpad0: 'hardDrop',
};
/** co-op: pause works from anywhere */
const PAUSE_KEYS = new Set(['Escape', 'KeyP']);

const MENUKEYS: Record<string, MenuAction> = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  Enter: 'confirm', Space: 'confirm', Escape: 'back', Backspace: 'back',
};

// standard gamepad buttons
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

type Held = { t: number; repeat: number };
type PadState = { prev: boolean[]; axis: { x: number; y: number } };

export class Input {
  mode: 'game' | 'menu' = 'menu';
  /**
   * `player` is the 0-based player slot the action belongs to. Everything maps to
   * player 0 for now; local multiplayer will assign keyboard halves / gamepads to slots.
   */
  onGame: (a: GameAction, player: number) => void = () => {};
  /** how many players are on the field (1 = everything is player 0) */
  players = 1;
  /** device → player seats for multiplayer (see bindings.ts) */
  bindings: Bindings = DEFAULT_BINDINGS;
  /** fires when a specific gamepad (by slot index) is touched, so settings can point it out */
  onPadActivity: (index: number) => void = () => {};
  onMenu: (a: MenuAction) => void = () => {};
  /** fires on any gamepad/keyboard activity (to switch UI hints) */
  onDevice: (d: 'keyboard' | 'gamepad' | 'touch') => void = () => {};

  /** auto-repeat state per player */
  private held = new Map<number, Map<GameAction, Held>>();
  /** held key → the action and player it was pressed for */
  private keysDown = new Map<string, { a: GameAction; player: number }>();
  private pads = new Map<number, PadState>();
  private padMenuRepeat = 0;
  private touch: { id: number; x: number; y: number; sx: number; sy: number; t: number; moved: boolean; softRows: number; lastY: number; lastT: number; vy: number } | null = null;
  cellPixels = 30;
  padConnected = false;

  constructor(touchTarget: HTMLElement) {
    window.addEventListener('keydown', (e) => this.keyDown(e));
    window.addEventListener('keyup', (e) => this.keyUp(e));
    window.addEventListener('blur', () => {
      this.keysDown.clear();
      this.held.clear();
    });
    window.addEventListener('gamepadconnected', () => {
      this.padConnected = true;
      this.onDevice('gamepad');
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.padConnected = [...(navigator.getGamepads?.() ?? [])].some(Boolean);
    });
    touchTarget.addEventListener('pointerdown', (e) => this.pDown(e));
    touchTarget.addEventListener('pointermove', (e) => this.pMove(e));
    touchTarget.addEventListener('pointerup', (e) => this.pUp(e));
    touchTarget.addEventListener('pointercancel', () => (this.touch = null));
  }

  private heldOf(player: number) {
    let m = this.held.get(player);
    if (!m) this.held.set(player, (m = new Map()));
    return m;
  }

  /** key → action + player for the current player count */
  private mapKey(code: string): { a: GameAction; player: number } | null {
    if (this.players <= 1) {
      const a = KEYMAP[code];
      return a ? { a, player: 0 } : null;
    }
    if (WASD_KEYS[code]) return { a: WASD_KEYS[code], player: this.bindings.wasd };
    if (ARROW_KEYS[code]) return { a: ARROW_KEYS[code], player: this.bindings.arrows };
    if (PAUSE_KEYS.has(code)) return { a: 'pause', player: 0 };
    return null;
  }

  // ── keyboard ─────────────────────────────────────────────
  private keyDown(e: KeyboardEvent) {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    this.onDevice('keyboard');
    if (this.mode === 'menu') {
      const m = MENUKEYS[e.code];
      if (m) {
        e.preventDefault();
        this.onMenu(m);
      }
      return;
    }
    const k = this.mapKey(e.code);
    if (!k) return;
    e.preventDefault();
    if (e.repeat || this.keysDown.has(e.code)) return;
    this.keysDown.set(e.code, k);
    this.press(k.a, k.player);
  }

  private keyUp(e: KeyboardEvent) {
    const k = this.keysDown.get(e.code);
    this.keysDown.delete(e.code);
    if (k) this.release(k.a, k.player);
  }

  private emitGame(a: GameAction, player = 0) {
    this.onGame(a, player);
  }

  private press(a: GameAction, player = 0) {
    this.emitGame(a, player);
    if (a === 'left' || a === 'right' || a === 'softDrop') {
      const held = this.heldOf(player);
      if (a === 'left') held.delete('right');
      if (a === 'right') held.delete('left');
      held.set(a, { t: 0, repeat: a === 'softDrop' ? 0.09 : DAS });
    }
  }

  private release(a: GameAction, player = 0) {
    this.held.get(player)?.delete(a);
  }

  // ── per-frame: DAS + gamepad polling ─────────────────────
  update(dt: number) {
    this.pollPad(dt);
    if (this.mode !== 'game') {
      this.held.clear();
      return;
    }
    for (const [player, held] of this.held)
      for (const [a, h] of held) {
        h.t += dt;
        while (h.t >= h.repeat) {
          h.t -= h.repeat;
          h.repeat = a === 'softDrop' ? SOFT_ARR : ARR;
          this.emitGame(a, player);
        }
      }
  }

  /** connected gamepads by slot index (for the settings screen) */
  connectedPads(): { index: number; id: string }[] {
    return [...(navigator.getGamepads?.() ?? [])]
      .filter((p): p is Gamepad => !!p && p.connected)
      .map((p) => ({ index: p.index, id: p.id }));
  }

  private pollPad(dt: number) {
    const pads = [...(navigator.getGamepads?.() ?? [])].filter((p): p is Gamepad => !!p && p.connected);
    let menuDirSeen = false;
    for (const pad of pads) menuDirSeen = this.pollOnePad(pad, dt, menuDirSeen) || menuDirSeen;
  }

  /** returns true if this pad is holding a menu direction (so menu repeat only ticks once per frame) */
  private pollOnePad(pad: Gamepad, dt: number, menuDirSeen: boolean): boolean {
    let st = this.pads.get(pad.index);
    if (!st) this.pads.set(pad.index, (st = { prev: [], axis: { x: 0, y: 0 } }));
    const padPrev = st.prev;
    const padAxisPrev = st.axis;
    // with one player every pad is player 0; with more, the seat decides (null = spectator)
    const player = this.players <= 1 ? 0 : padSeat(this.bindings, pad.index);
    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const sx = ax < -0.5 ? -1 : ax > 0.5 ? 1 : 0;
    const sy = ay < -0.6 ? -1 : ay > 0.6 ? 1 : 0;
    const now: boolean[] = pad.buttons.map((b) => b.pressed);
    const edge = (i: number) => btn(i) && !padPrev[i];
    const up = (i: number) => !btn(i) && padPrev[i];
    if (now.some((v, i) => v && !padPrev[i]) || sx !== padAxisPrev.x || sy !== padAxisPrev.y) {
      this.onDevice('gamepad');
      this.onPadActivity(pad.index);
      this.padConnected = true;
    }

    let holdingDir = false;
    if (this.mode === 'menu') {
      const dir = (btn(B.UP) || sy < 0) ? 'up' : (btn(B.DOWN) || sy > 0) ? 'down' : (btn(B.LEFT) || sx < 0) ? 'left' : (btn(B.RIGHT) || sx > 0) ? 'right' : null;
      if (dir) {
        holdingDir = true;
        if (!menuDirSeen) this.padMenuRepeat -= dt;
        const fresh = (dir === 'up' && (edge(B.UP) || (sy < 0 && padAxisPrev.y >= 0))) ||
          (dir === 'down' && (edge(B.DOWN) || (sy > 0 && padAxisPrev.y <= 0))) ||
          (dir === 'left' && (edge(B.LEFT) || (sx < 0 && padAxisPrev.x >= 0))) ||
          (dir === 'right' && (edge(B.RIGHT) || (sx > 0 && padAxisPrev.x <= 0)));
        if (fresh) {
          this.onMenu(dir);
          this.padMenuRepeat = 0.35;
        } else if (!menuDirSeen && this.padMenuRepeat <= 0) {
          this.onMenu(dir);
          this.padMenuRepeat = 0.12;
        }
      }
      if (edge(B.A) || edge(B.START)) this.onMenu('confirm');
      if (edge(B.B) || edge(B.BACK)) this.onMenu('back');
    } else if (player === null) {
      // unseated pad: it can still pause, nothing else
      if (edge(B.START) || edge(B.BACK)) this.emitGame('pause', 0);
    } else {
      const map: [number, GameAction][] = [
        [B.LEFT, 'left'], [B.RIGHT, 'right'], [B.DOWN, 'softDrop'],
        [B.A, 'rotateCW'], [B.RB, 'rotateCW'], [B.B, 'rotateCCW'], [B.X, 'rotateCCW'], [B.LB, 'rotateCCW'],
        [B.UP, 'hardDrop'], [B.Y, 'hardDrop'], [B.RT, 'hardDrop'],
        [B.START, 'pause'], [B.BACK, 'pause'],
      ];
      for (const [i, a] of map) {
        if (edge(i)) this.press(a, player);
        if (up(i)) this.release(a, player);
      }
      // analog stick as d-pad
      if (sx !== padAxisPrev.x) {
        if (padAxisPrev.x < 0) this.release('left', player);
        if (padAxisPrev.x > 0) this.release('right', player);
        if (sx < 0) this.press('left', player);
        if (sx > 0) this.press('right', player);
      }
      if (sy !== padAxisPrev.y) {
        if (padAxisPrev.y > 0) this.release('softDrop', player);
        if (sy > 0) this.press('softDrop', player);
      }
    }
    st.prev = now;
    st.axis = { x: sx, y: sy };
    return holdingDir;
  }

  /**
   * Shake the gamepad(s). `player` limits it to the pads seated as that player
   * (multiplayer); without it every connected pad rumbles.
   */
  rumble(strength = 0.5, ms = 120, player?: number) {
    const pads = [...(navigator.getGamepads?.() ?? [])].filter((p): p is Gamepad => !!p && p.connected);
    for (const pad of pads) {
      if (player !== undefined && this.players > 1 && padSeat(this.bindings, pad.index) !== player) continue;
      const act = (pad as Gamepad & { vibrationActuator?: { playEffect: (t: string, o: object) => Promise<unknown> } }).vibrationActuator;
      act?.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 }).catch(() => {});
    }
    if (!pads.length && 'vibrate' in navigator && this.lastDevice === 'touch') navigator.vibrate?.(Math.min(60, ms / 3));
  }

  private lastDevice: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';

  // ── touch gestures ───────────────────────────────────────
  // drag sideways: move column by column · drag down: soft drop
  // tap: rotate (left third = CCW) · fast flick down: hard drop · flick up: rotate CCW
  private pDown(e: PointerEvent) {
    if (this.mode !== 'game' || e.pointerType === 'mouse') return;
    this.lastDevice = 'touch';
    this.onDevice('touch');
    this.touch = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false, softRows: 0, lastY: e.clientY, lastT: performance.now(), vy: 0 };
  }

  private pMove(e: PointerEvent) {
    const t = this.touch;
    if (!t || t.id !== e.pointerId || this.mode !== 'game') return;
    const step = Math.max(18, this.cellPixels * 0.9);
    const dx = e.clientX - t.x;
    if (Math.abs(dx) >= step) {
      const n = Math.trunc(dx / step);
      for (let i = 0; i < Math.abs(n); i++) this.emitGame(n > 0 ? 'right' : 'left');
      t.x += n * step;
      t.moved = true;
    }
    const now = performance.now();
    const dtm = Math.max(1, now - t.lastT);
    t.vy = t.vy * 0.6 + ((e.clientY - t.lastY) / dtm) * 0.4;
    t.lastY = e.clientY;
    t.lastT = now;
    const dy = e.clientY - t.sy;
    // slow drag down → soft drop per cell (only if mostly vertical)
    if (dy > step * (t.softRows + 1) && Math.abs(e.clientX - t.sx) < dy && t.vy < 1.2) {
      t.softRows++;
      t.moved = true;
      this.emitGame('softDrop');
    }
  }

  private pUp(e: PointerEvent) {
    const t = this.touch;
    if (!t || t.id !== e.pointerId) return;
    this.touch = null;
    if (this.mode !== 'game') return;
    const dt = performance.now() - t.t;
    const dx = e.clientX - t.sx;
    const dy = e.clientY - t.sy;
    if (t.vy > 1.2 && dy > 40 && Math.abs(dy) > Math.abs(dx)) return this.emitGame('hardDrop');
    if (dy < -50 && Math.abs(dy) > Math.abs(dx) * 1.5 && dt < 400) return this.emitGame('rotateCCW');
    if (!t.moved && dt < 300 && Math.hypot(dx, dy) < 14) {
      this.emitGame(e.clientX < window.innerWidth / 3 ? 'rotateCCW' : 'rotateCW');
    }
  }
}
