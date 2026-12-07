import * as THREE from 'three';
import { randomStyle } from '../game/blockStyle';
import { CellLayer, lookOf, makeCellMaterial, type CellLook } from './cells';
import { GLYPH_H, LOGO_COLS, dropOrder, logoLayout, mulberry32, type LogoPiece } from './logoLayout';

/**
 * 3D "NEUROPHASE" logo built from real game blocks (same shader, colours and
 * textures as the board, driven brighter).
 *
 * It is part of the game scene: `group` lives in the renderer's board space, so
 * it lies on the board plane with the board's tilt, perspective, camera drift
 * and bloom. The HTML `.logo` slot of the active screen is only an empty
 * placeholder that says where on screen the logo goes; with no slot on screen
 * (e.g. while playing) the logo is hidden.
 * - intro: pieces drop down the board in random order, stacking from the ground up (~1.5 s)
 * - now and then a short glitch (row tearing)
 * - very occasionally one whole piece flickers as if losing power
 */

const BUILD_SPREAD = 1.1;   // seconds over which pieces are released
const FALL_TIME = 0.32;     // seconds for one piece to fall
const FALL_HEIGHT = 9;      // rows above its slot a piece starts from
const INTENSITY = 1.9;      // block brightness vs. the board (1)
const REF_WIDTH = 980;      // css px the logo spans (capped at 94% of the viewport)…
const REF_ROW = 0.35;       // …measured at this height of the viewport
const PARK_ROW = 0.07;      // where it waits on menu screens without a logo slot
const GLIDE = 6;            // 1/s, easing rate between menu positions
const ENTER_ABOVE = 8;      // cells beyond the board's far end it comes back from
const EXIT_ACCEL = 45;      // cells/s² while flowing down the board on game start
const EXIT_BELOW = 4;       // cells past the near edge where it has faded out

interface PieceState {
  cells: [number, number][]; // logo-space positions (x right, y up), centred
  look: CellLook;
  release: number;           // seconds after start when it begins falling
  power: number;
  flash: number;
  off: number;               // current drop offset (rows)
  alpha: number;
  landed: boolean;
}
interface Flicker { piece: number; keys: [number, number][]; t: number }

export class Logo {
  /** add to the renderer's board group */
  readonly group = new THREE.Group();
  private mat: THREE.ShaderMaterial;
  private layer: CellLayer;
  private pieces: PieceState[] = [];
  private placeholder: HTMLDivElement;
  private host: HTMLElement | null = null;
  /** viewport the scale/plane were computed for ('' = recompute) */
  private viewKey = '';
  /** screen point the current target was computed for */
  private targetKey = '';
  /** logo centre on the board plane (board space): current, and where it is heading */
  private pos = new THREE.Vector2();
  private target = new THREE.Vector2();
  private vel = 0;
  /** menu: sitting under / gliding to its slot; exit: flowing down the board; gone: off screen */
  private mode: 'menu' | 'exit' | 'gone' = 'menu';
  private placed = false;
  /** 0..1 overall opacity (fade in when coming back, out when leaving) */
  private fade = 1;
  private holeScreen: HTMLElement | null = null;
  private clock = 0;
  private lastNow = 0;
  private buildT = -0.15;
  private built = false;
  private glitch = { t: 0, dur: 0, next: 2.5, seed: 0 };
  private flicker: Flicker | null = null;
  private nextFlicker = 3;
  private reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private ray = new THREE.Raycaster();
  private plane = new THREE.Plane();
  /** 0..1, mirrors the FX intensity setting */
  fxLevel = 1;

  constructor() {
    this.placeholder = document.createElement('div');
    this.placeholder.className = 'logo-canvas';
    this.placeholder.setAttribute('aria-hidden', 'true');
    const layout = logoLayout();
    this.mat = makeCellMaterial({ intensity: INTENSITY, fog: 0 });
    this.layer = new CellLayer(layout.reduce((n, p) => n + p.cells.length, 0), this.mat);
    this.layer.mesh.renderOrder = 1;
    this.group.add(this.layer.mesh);
    this.group.visible = false;
    this.build(layout);
  }

  private build(layout: LogoPiece[]) {
    const rng = mulberry32(Date.now() & 0xffff);
    const order = dropOrder(layout, rng) ?? layout.map((_, i) => i);
    const rank = new Map(order.map((p, r) => [p, r] as const));
    let prevColor = -1;
    layout.forEach((piece, pi) => {
      // random board look per piece, but never the same colour twice in a row
      let style = randomStyle(Math.floor(rng() * 3), rng);
      for (let k = 0; k < 4 && style.color === prevColor; k++) style = randomStyle(style.tier, rng);
      prevColor = style.color;
      this.pieces.push({
        cells: piece.cells.map(([x, y]) => [x - (LOGO_COLS - 1) / 2, (GLYPH_H - 1) / 2 - y]),
        look: lookOf(style),
        release: (rank.get(pi)! / Math.max(layout.length - 1, 1)) * BUILD_SPREAD,
        power: 1,
        flash: 0,
        off: FALL_HEIGHT,
        alpha: 0,
        landed: false,
      });
    });
  }

  /** The camera or viewport changed: recompute scale and target on the next frame. */
  invalidate() {
    this.viewKey = '';
  }

  /** Find the visible `.logo` slot (if any) and put the placeholder in it. */
  private attach(): HTMLElement | null {
    const slot = document.querySelector<HTMLElement>('.screen.active .logo');
    if (slot === this.host) return slot;
    this.host?.classList.remove('has-3d');
    this.host = slot;
    this.targetKey = '';
    if (slot) {
      slot.appendChild(this.placeholder);
      slot.classList.add('has-3d');
    }
    return slot;
  }

  /** Screen px → point on the board plane (board space z = 0), seen from `cam`. */
  private hit(cam: THREE.Camera, board: THREE.Object3D, px: number, py: number) {
    this.ray.setFromCamera(new THREE.Vector2((px / window.innerWidth) * 2 - 1, 1 - (py / window.innerHeight) * 2), cam);
    const p = this.ray.ray.intersectPlane(this.plane, new THREE.Vector3());
    return p ? board.worldToLocal(p) : null;
  }

  /**
   * One fixed size for every screen: REF_WIDTH css px wide at REF_ROW of the
   * viewport, measured on the board plane from the camera's resting pose.
   */
  private measure(cam: THREE.Camera, board: THREE.Object3D) {
    board.updateWorldMatrix(true, false);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(board.matrixWorld);
    this.plane.setFromNormalAndCoplanarPoint(normal, board.localToWorld(new THREE.Vector3()));
    const w = window.innerWidth, row = window.innerHeight * REF_ROW;
    const refW = Math.min(REF_WIDTH, w * 0.94);
    const a = this.hit(cam, board, w / 2 - refW / 2, row), b = this.hit(cam, board, w / 2 + refW / 2, row);
    if (a && b) this.group.scale.setScalar(a.distanceTo(b) / (LOGO_COLS + 1));
  }

  /** Keep a soft clear window in the screen's dim/blur overlay over the logo (screens with a logo slot only). */
  private updateHole(screen: HTMLElement | null, cam: THREE.Camera, board: THREE.Object3D) {
    if (screen !== this.holeScreen) {
      this.holeScreen?.classList.remove('logo-hole');
      this.holeScreen = screen;
    }
    if (!screen) return;
    const v = board.localToWorld(new THREE.Vector3(this.pos.x, this.pos.y, 0)).project(cam);
    const sr = screen.getBoundingClientRect();
    const refW = Math.min(REF_WIDTH, window.innerWidth * 0.94);
    screen.style.setProperty('--logo-x', `${((v.x + 1) / 2) * window.innerWidth - sr.left}px`);
    screen.style.setProperty('--logo-y', `${((1 - v.y) / 2) * window.innerHeight - sr.top}px`);
    screen.style.setProperty('--logo-rx', `${refW * 0.72}px`);
    screen.style.setProperty('--logo-ry', `${(refW / 6.4) * 1.1}px`);
    screen.classList.add('logo-hole');
  }

  private updateBuild(dt: number) {
    this.buildT += dt;
    let all = true;
    for (const p of this.pieces) {
      const t = this.reduced ? 1 : THREE.MathUtils.clamp((this.buildT - p.release) / FALL_TIME, 0, 1);
      p.off = (1 - t * t) * FALL_HEIGHT; // accelerating fall
      p.alpha = Math.min(1, t * 4);
      if (t >= 1 && !p.landed) {
        p.landed = true;
        p.flash = this.reduced ? 0 : 1;
      }
      if (!p.landed) all = false;
    }
    if (all) this.built = true;
  }

  private startFlicker() {
    // a few on/off sputters, sometimes a longer outage, always back on at the end
    const keys: [number, number][] = [];
    const n = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      keys.push([0.03 + Math.random() * 0.1, Math.random() < 0.3 ? 0.35 : 0]);
      keys.push([0.02 + Math.random() * 0.07, 1]);
    }
    if (Math.random() < 0.3) keys.push([0.4 + Math.random() * 0.7, 0], [0.05, 1], [0.06, 0]);
    keys.push([0.01, 1]);
    this.flicker = { piece: Math.floor(Math.random() * this.pieces.length), keys, t: 0 };
  }

  private updateFlicker(dt: number) {
    if (!this.flicker) {
      this.nextFlicker -= dt;
      if (this.nextFlicker <= 0) this.startFlicker();
      return;
    }
    const f = this.flicker;
    f.t += dt;
    let acc = 0, power = 1, done = true;
    for (const [d, p] of f.keys) {
      acc += d;
      if (f.t < acc) { power = p; done = false; break; }
    }
    this.pieces[f.piece].power = done ? 1 : power;
    if (done) {
      this.flicker = null;
      this.nextFlicker = 3 + Math.random() * 6;
    }
  }

  private updateGlitch(dt: number) {
    const g = this.glitch;
    const lvl = this.reduced ? 0 : this.fxLevel;
    const u = this.mat.uniforms;
    if (g.t > 0) {
      g.t -= dt;
      const k = Math.max(g.t, 0) / g.dur;
      const amp = (0.3 + 0.4 * Math.random()) * Math.sin(Math.PI * (1 - k)) * lvl;
      if (Math.random() < 0.5) g.seed = Math.random() * 100;
      u.uGlitch.value = g.t > 0 ? amp : 0;
      u.uGlitchSeed.value = g.seed;
      return;
    }
    g.next -= dt;
    if (g.next <= 0 && lvl > 0) {
      g.dur = g.t = 0.08 + Math.random() * 0.2;
      g.seed = Math.random() * 100;
      g.next = 2.5 + Math.random() * 5;
    }
  }

  /**
   * Per frame, from the game renderer. `restCam` is the camera without
   * drift/shake; `boardH` the board height in cells.
   */
  update(dt: number, restCam: THREE.Camera, board: THREE.Object3D, boardH: number) {
    const screen = document.querySelector<HTMLElement>('.screen.active');
    const name = screen?.dataset.screen;
    const slot = this.attach();
    // a screen with a logo slot brings it (back); slot-less menu screens only keep it if it is already here
    const inMenu = !!screen && name !== 'pause' && name !== 'over' && (!!slot || this.mode === 'menu');
    const w = window.innerWidth, h = window.innerHeight;
    const viewKey = `${w}x${h}`;
    if (viewKey !== this.viewKey) {
      this.viewKey = viewKey;
      this.targetKey = '';
      this.measure(restCam, board);
    }

    if (inMenu) {
      // head for the slot's centre, or park near the top on screens without one
      let px = w / 2, py = h * PARK_ROW;
      const r = slot && this.placeholder.getBoundingClientRect();
      if (r && r.width) {
        px = r.left + r.width / 2;
        py = r.top + r.height / 2;
      }
      const key = `${Math.round(px)},${Math.round(py)}`;
      if (key !== this.targetKey) {
        this.targetKey = key;
        const t = this.hit(restCam, board, px, py);
        if (t) this.target.set(t.x, t.y);
      }
      if (!this.placed) {
        this.placed = true;
        this.pos.copy(this.target);
      }
      if (this.mode !== 'menu') {
        // back from a game: come in from the far (top) end of the board
        if (this.mode === 'gone') {
          this.pos.set(this.target.x, boardH / 2 + ENTER_ABOVE);
          this.fade = 0;
        }
        this.mode = 'menu';
      }
      this.pos.lerp(this.target, this.reduced ? 1 : 1 - Math.exp(-dt * GLIDE));
      this.fade = Math.min(1, this.fade + dt * 2.5);
    } else if (this.mode === 'menu' && this.placed) {
      this.mode = 'exit';
      this.vel = 0;
    }
    if (this.mode === 'exit') {
      // flow down the board, speeding up, and out past the near edge
      this.vel += dt * EXIT_ACCEL;
      this.pos.y -= this.vel * dt;
      if (this.reduced || this.pos.y < -boardH / 2 - EXIT_BELOW) this.fade -= dt * 4;
      if (this.fade <= 0) this.mode = 'gone';
    }
    this.updateHole(inMenu && slot ? screen : null, restCam, board);
    if (this.mode === 'gone' || !this.placed || document.hidden) {
      this.group.visible = false;
      this.lastNow = 0;
      return;
    }
    this.group.position.set(this.pos.x, this.pos.y, 0);
    this.group.visible = true;
    this.clock += dt;
    const now = performance.now();
    const wall = this.lastNow ? Math.min((now - this.lastNow) / 1000, 0.25) : 0;
    this.lastNow = now;

    // build runs on wall-clock time so it lasts ~1.5 s even on slow devices
    if (!this.built) this.updateBuild(wall);
    else {
      this.updateGlitch(dt);
      this.updateFlicker(dt);
    }
    this.layer.begin();
    for (const p of this.pieces) {
      p.flash = Math.max(0, p.flash - dt * 4);
      if (p.alpha <= 0) continue;
      for (const [x, y] of p.cells) {
        this.layer.pushLook(x, y + p.off, 0, p.look, {
          alpha: p.alpha * this.fade, flash: p.flash * 0.6, power: p.power, time: this.clock,
        });
      }
    }
    this.layer.end();
  }
}
