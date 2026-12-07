/**
 * Unified input: keyboard, gamepad (standard mapping) and touch gestures → actions.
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
const MENUKEYS: Record<string, MenuAction> = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  Enter: 'confirm', Space: 'confirm', Escape: 'back', Backspace: 'back',
};

// standard gamepad buttons
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

type Held = { t: number; repeat: number };

export class Input {
  mode: 'game' | 'menu' = 'menu';
  onGame: (a: GameAction) => void = () => {};
  onMenu: (a: MenuAction) => void = () => {};
  /** fires on any gamepad/keyboard activity (to switch UI hints) */
  onDevice: (d: 'keyboard' | 'gamepad' | 'touch') => void = () => {};

  private held = new Map<GameAction, Held>();
  private keysDown = new Set<string>();
  private padPrev: boolean[] = [];
  private padAxisPrev = { x: 0, y: 0 };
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
    const a = KEYMAP[e.code];
    if (!a) return;
    e.preventDefault();
    if (e.repeat || this.keysDown.has(e.code)) return;
    this.keysDown.add(e.code);
    this.press(a);
  }

  private keyUp(e: KeyboardEvent) {
    this.keysDown.delete(e.code);
    const a = KEYMAP[e.code];
    if (a) this.release(a);
  }

  private press(a: GameAction) {
    this.onGame(a);
    if (a === 'left' || a === 'right' || a === 'softDrop') {
      if (a === 'left') this.held.delete('right');
      if (a === 'right') this.held.delete('left');
      this.held.set(a, { t: 0, repeat: a === 'softDrop' ? 0.09 : DAS });
    }
  }

  private release(a: GameAction) {
    this.held.delete(a);
  }

  // ── per-frame: DAS + gamepad polling ─────────────────────
  update(dt: number) {
    this.pollPad(dt);
    if (this.mode !== 'game') {
      this.held.clear();
      return;
    }
    for (const [a, h] of this.held) {
      h.t += dt;
      while (h.t >= h.repeat) {
        h.t -= h.repeat;
        h.repeat = a === 'softDrop' ? SOFT_ARR : ARR;
        this.onGame(a);
      }
    }
  }

  private pollPad(dt: number) {
    const pads = navigator.getGamepads?.() ?? [];
    const pad = [...pads].find((p) => p && p.connected);
    if (!pad) return;
    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const sx = ax < -0.5 ? -1 : ax > 0.5 ? 1 : 0;
    const sy = ay < -0.6 ? -1 : ay > 0.6 ? 1 : 0;
    const now: boolean[] = pad.buttons.map((b) => b.pressed);
    const edge = (i: number) => btn(i) && !this.padPrev[i];
    const up = (i: number) => !btn(i) && this.padPrev[i];
    if (now.some((v, i) => v && !this.padPrev[i]) || sx !== this.padAxisPrev.x || sy !== this.padAxisPrev.y) {
      this.onDevice('gamepad');
      this.padConnected = true;
    }

    if (this.mode === 'menu') {
      const dir = (btn(B.UP) || sy < 0) ? 'up' : (btn(B.DOWN) || sy > 0) ? 'down' : (btn(B.LEFT) || sx < 0) ? 'left' : (btn(B.RIGHT) || sx > 0) ? 'right' : null;
      if (dir) {
        this.padMenuRepeat -= dt;
        const fresh = (dir === 'up' && (edge(B.UP) || (sy < 0 && this.padAxisPrev.y >= 0))) ||
          (dir === 'down' && (edge(B.DOWN) || (sy > 0 && this.padAxisPrev.y <= 0))) ||
          (dir === 'left' && (edge(B.LEFT) || (sx < 0 && this.padAxisPrev.x >= 0))) ||
          (dir === 'right' && (edge(B.RIGHT) || (sx > 0 && this.padAxisPrev.x <= 0)));
        if (fresh) {
          this.onMenu(dir);
          this.padMenuRepeat = 0.35;
        } else if (this.padMenuRepeat <= 0) {
          this.onMenu(dir);
          this.padMenuRepeat = 0.12;
        }
      }
      if (edge(B.A) || edge(B.START)) this.onMenu('confirm');
      if (edge(B.B) || edge(B.BACK)) this.onMenu('back');
    } else {
      const map: [number, GameAction][] = [
        [B.LEFT, 'left'], [B.RIGHT, 'right'], [B.DOWN, 'softDrop'],
        [B.A, 'rotateCW'], [B.RB, 'rotateCW'], [B.B, 'rotateCCW'], [B.X, 'rotateCCW'], [B.LB, 'rotateCCW'],
        [B.UP, 'hardDrop'], [B.Y, 'hardDrop'], [B.RT, 'hardDrop'],
        [B.START, 'pause'], [B.BACK, 'pause'],
      ];
      for (const [i, a] of map) {
        if (edge(i)) this.press(a);
        if (up(i)) this.release(a);
      }
      // analog stick as d-pad
      if (sx !== this.padAxisPrev.x) {
        if (this.padAxisPrev.x < 0) this.release('left');
        if (this.padAxisPrev.x > 0) this.release('right');
        if (sx < 0) this.press('left');
        if (sx > 0) this.press('right');
      }
      if (sy !== this.padAxisPrev.y) {
        if (this.padAxisPrev.y > 0) this.release('softDrop');
        if (sy > 0) this.press('softDrop');
      }
    }
    this.padPrev = now;
    this.padAxisPrev = { x: sx, y: sy };
  }

  rumble(strength = 0.5, ms = 120) {
    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p && p.connected);
    const act = (pad as Gamepad & { vibrationActuator?: { playEffect: (t: string, o: object) => Promise<unknown> } })?.vibrationActuator;
    act?.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength * 0.6 }).catch(() => {});
    if (!pad && 'vibrate' in navigator && this.lastDevice === 'touch') navigator.vibrate?.(Math.min(60, ms / 3));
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
      for (let i = 0; i < Math.abs(n); i++) this.onGame(n > 0 ? 'right' : 'left');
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
      this.onGame('softDrop');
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
    if (t.vy > 1.2 && dy > 40 && Math.abs(dy) > Math.abs(dx)) return this.onGame('hardDrop');
    if (dy < -50 && Math.abs(dy) > Math.abs(dx) * 1.5 && dt < 400) return this.onGame('rotateCCW');
    if (!t.moved && dt < 300 && Math.hypot(dx, dy) < 14) {
      this.onGame(e.clientX < window.innerWidth / 3 ? 'rotateCCW' : 'rotateCW');
    }
  }
}
