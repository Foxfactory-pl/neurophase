import * as THREE from 'three';
import type { Game, GameEvent, ActivePiece } from '../game/game';
import { isAnomaly, type PieceKind } from '../game/spawner';
import { ANOMALY_CYCLES } from '../game/shapes';
import { decodeCell } from '../game/blockStyle';
import {
  ANOMALY_GLOW_FALLING, CellLayer, lookOf, makeBoardUniforms, makeCellMaterial, sharedUniforms,
  type BoardUniforms, type CellLook,
} from './cells';
import { Particles } from './particles';
import { Mist } from './mist';
import { PlasmaFx } from './plasma';
import { gfx } from './graphics';
import { onInvert, themeState, themeUniforms } from './theme';

const WHITE = new THREE.Color(1, 1, 1);
/** RGB-split echo colours: live theme colours (theme.ts recolours them in place) */
export const GLITCH_A = themeState.glitch[0];
export const GLITCH_B = themeState.glitch[1];
const HIT_RED = new THREE.Color(2.2, 0.15, 0.25);
const SPARK_COLORS = themeState.sparks;
const sparkTmp = new THREE.Color();
/** spark colour i; the third one is the HDR "white-hot" spark (boosted past 1 so bloom catches it) */
const sparkColor = (i: number) => (i === 2 ? sparkTmp.copy(SPARK_COLORS[2]).multiplyScalar(1.6) : SPARK_COLORS[i]);
/** cheap deterministic 0..1 hash (for quantized-time glitch decisions) */
const hash1 = (n: number) => {
  const x = Math.sin(n) * 43758.5453;
  return x - Math.floor(x);
};
const easeOutBack = (t: number) => {
  const c1 = 1.9, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeOutBounce = (t: number) => {
  const n1 = 7.5625, d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
  if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
  return n1 * (t -= 2.625 / d1) * t + 0.984375;
};

/** seconds a garbage cell takes to fall in */
const GARBAGE_FALL = 0.36;
/** seconds the hard-drop shockwave takes to run down through the stack */
const QUAKE_LIFE = 0.55;

export interface PopupSink {
  popup(text: string, sx: number, sy: number, cls?: string): void;
  /** "CHAIN ×n" call-out (n ≥ 2): bigger and glitchier with every step */
  chain?(n: number, sx: number, sy: number): void;
}

/** What a board needs from the renderer that owns the scene: screen-wide effects and timing. */
export interface BoardHost {
  readonly popups: PopupSink;
  readonly fxLevel: number;
  readonly time: number;
  readonly beat: number;
  /** raise the screen-wide effects (each to at least the given value) */
  kick(k: { shake?: number; chroma?: number; flash?: number; flashColor?: THREE.ColorRepresentation }): void;
  /** world point → screen px */
  projectWorld(v: THREE.Vector3): [number, number];
}

interface Dying {
  x: number;
  y: number;
  look: CellLook;
  t: number;
}

/** anomaly piece: continuous low-level twitching that turns frantic before each shape change */
type AnomalyFx = { step: number; twitch: boolean; showNext: boolean; hideCur: boolean; jitter: Float32Array };

type Glitch = { t: number; dur: number; amp: number; split: number; slices: number; seed: number; step: number; blink: boolean; gi: number; jitter: Float32Array; splitDir: number };

/**
 * Battle hit: the board blinks red and glitches for a moment. Each hit rolls its own
 * mix of slice tearing, row shifts and RGB-split echoes so no two look the same.
 */
type Hit = { t: number; dur: number; step: number; seed: number; slices: number; rows: number; split: number; gi: number; rowJit: Float32Array };

/** One player's falling piece on screen: its own layer/material (for the spawn glitch), beam and animation state. */
interface PieceView {
  layer: CellLayer;
  mat: THREE.ShaderMaterial;
  beam: THREE.Mesh;
  // animation state (in cell units)
  ax: number;
  ay: number;
  jumpFrom: number;
  jumpTo: number;
  jumpT: number;
  jumpDur: number;
  rotAnim: number;
  squash: number;
  spawnT: number;
  glitch: Glitch;
  anom: AnomalyFx;
  previewShift: number;
}

/** where one player's preview queue is drawn (untilted world space) */
export interface PreviewSlot {
  x: number;
  y: number;
  scale: number;
  step: number;
  /** true: pieces run left→right; false: top→bottom */
  horizontal: boolean;
}

const BEAM_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`;
const BEAM_FRAG = `uniform vec3 uColor; uniform float uBeatPulse, uTime; varying vec2 vUv;
        void main(){ float e = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
          float lines = 0.5 + 0.5 * sin(vUv.y * 80.0 + uTime * 10.0);
          gl_FragColor = vec4(uColor * (0.02 + 0.025 * uBeatPulse + 0.01 * lines) * e, 1.0); }`;

/**
 * Everything drawn for one Game's well: locked stack, falling pieces, ghosts, clear
 * and power-down animations, frame, haze, particles and the preview queue(s).
 * Battle draws two of these side by side; the other modes draw one.
 */
export class BoardView {
  /** board space (cellToWorld coordinates); sits inside the renderer's tilt group */
  readonly board = new THREE.Group();
  readonly W: number;
  readonly H: number;
  readonly uniforms: BoardUniforms = makeBoardUniforms();
  /** preview slot per player on this board (set by the renderer's layout) */
  previews: PreviewSlot[] = [];

  private locked: CellLayer;
  private lockedMat: THREE.ShaderMaterial;
  private ghost: CellLayer;
  private dyingLayer: CellLayer;
  private preview: CellLayer;
  private frame = new THREE.Group();
  private frameMat: THREE.ShaderMaterial;
  private gridMat!: THREE.LineBasicMaterial;
  private backMat!: THREE.MeshBasicMaterial;
  private offInvert: () => void = () => {};
  private views: PieceView[];
  private rowFlashes: { mesh: THREE.Mesh; t: number }[] = [];
  private mist: Mist;
  readonly particles = new Particles(3500);
  private unsubscribe: () => void;

  private dropOffset: Float32Array;
  private dropT: Float32Array;
  private lockFlash: Float32Array;
  /** battle garbage falling in: distance left to fall (cells) and progress (< 0 = still waiting) */
  private garbageOff: Float32Array;
  private garbageT: Float32Array;
  /** game-over power-down: seconds since game over (-1 = powered), per-cell delay and own clock */
  private powerOffT = -1;
  private offDelay: Float32Array;
  private cellClock: Float32Array;
  private sparked: Uint8Array;
  private dying: Dying[] = [];
  private hit: Hit;
  /** hard-drop plasma cannon: bolts down the columns, plus a shockwave running down through the stack per column */
  private plasma: PlasmaFx;
  private quakeT: Float32Array;
  private quakeY: Int16Array;
  private quakeK: Float32Array;
  /** smoothed overdrive (0..1) */
  overdrive = 0;

  constructor(
    readonly game: Game,
    private host: BoardHost,
    private worldParent: THREE.Object3D,
  ) {
    this.W = game.board.w;
    this.H = game.board.h;
    const n = this.W * this.H;
    this.dropOffset = new Float32Array(n);
    this.dropT = new Float32Array(n).fill(1);
    this.lockFlash = new Float32Array(n);
    this.garbageOff = new Float32Array(n);
    this.garbageT = new Float32Array(n).fill(1);
    this.offDelay = new Float32Array(n);
    this.cellClock = new Float32Array(n);
    this.sparked = new Uint8Array(n);
    this.quakeT = new Float32Array(this.W).fill(99);
    this.quakeY = new Int16Array(this.W);
    this.quakeK = new Float32Array(this.W);
    this.hit = { t: 1, dur: 0, step: -1, seed: 0, slices: 0, rows: 0, split: 0, gi: 0, rowJit: new Float32Array(this.H) };

    const board = this.uniforms;
    this.ghost = new CellLayer(64, makeCellMaterial({ ghost: true, board }));
    this.ghost.mesh.renderOrder = 2;
    this.lockedMat = makeCellMaterial({ board });
    this.locked = new CellLayer(n * 2, this.lockedMat);
    this.dyingLayer = new CellLayer(n, makeCellMaterial({ intensity: 1.5, board }));
    this.preview = new CellLayer(160, makeCellMaterial({ intensity: 0.9, board }));
    this.board.add(this.ghost.mesh, this.locked.mesh, this.dyingLayer.mesh, this.particles.points);
    worldParent.add(this.preview.mesh);
    this.plasma = new PlasmaFx(this.board, this.particles);

    this.views = game.players.map(() => this.makeView());

    this.mist = new Mist(this.W, this.H, board);
    this.board.add(this.mist.mesh);

    this.frameMat = new THREE.ShaderMaterial({
      uniforms: { ...sharedUniforms, ...board, ...themeUniforms },
      vertexShader: `
        uniform float uBeatPulse, uFrameBlink, uFrameAggro;
        varying vec3 vW;
        void main(){
          // the thin axes of each bar thicken on the beat (blinking / aggressive themes)
          float k = (uFrameAggro * 2.2 + uFrameBlink * 1.2) * uBeatPulse * uBeatPulse;
          vec3 p = position * mix(vec3(1.0), vec3(1.0 + k), step(abs(position), vec3(0.1)));
          vec4 w = modelMatrix * vec4(p, 1.);
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        uniform vec3 uFrameColor, uFrameColor2;
        uniform float uTime, uBeat, uBeatPulse, uOverdrive, uDanger, uHit, uFrameSpeed, uFrameBlink, uFrameAggro, uFrameRainbow;
        varying vec3 vW;
        float h1(float n) { return fract(sin(n) * 43758.5453); }
        void main(){
          float flow = 0.5 + 0.5 * sin(vW.y * 1.2 - uTime * 6.0 * uFrameSpeed + vW.x);
          vec3 base = mix(uFrameColor, uFrameColor2, 0.5 + 0.5 * sin(vW.y * 0.35 + uTime * 1.3 * uFrameSpeed));
          vec3 c = base * (0.7 + 0.8 * uBeatPulse + 0.4 * flow);
          // blink: dark between beats, a hard flash on each one
          c = mix(c, base * (0.12 + 2.8 * uBeatPulse * uBeatPulse), uFrameBlink);
          // aggressive: saw-tooth segments racing round the frame, jumping on the beat, plus jitter
          float seg = fract(vW.y * 0.55 + vW.x * 0.3 - uTime * 3.2 * uFrameSpeed - floor(uBeat) * 0.37);
          float saw = smoothstep(0.0, 0.04, seg) * smoothstep(0.45, 0.15, seg);
          float jit = step(0.72, h1(floor(vW.y * 3.0 + vW.x * 2.0) * 91.3 + floor(uTime * 22.0)));
          c = mix(c, base * (0.18 + 2.6 * saw + 1.2 * jit * uBeatPulse), uFrameAggro);
          // rainbow: hues running along the frame
          c = mix(c, (0.6 + 0.6 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + uTime * 0.5 * uFrameSpeed + vW.y * 0.08))) * (0.8 + 0.6 * uBeatPulse), uFrameRainbow);
          c = mix(c, vec3(1.0, 0.15, 0.3) * (1.0 + flow), uDanger * 0.8);
          c = mix(c, 0.6 + 0.6 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + uTime * 0.4 + vW.y * 0.05)), uOverdrive * 0.8);
          c = mix(c, vec3(2.8, 0.06, 0.08) * (0.8 + 0.4 * flow), uHit);
          gl_FragColor = vec4(c * 1.1, 1.0);
        }`,
    });
    this.buildFrame();
    this.board.add(this.frame);

    // the light side of level 5: additive glows vanish on white, so they switch to normal blending
    const ghostMat = this.ghost.mesh.material as THREE.ShaderMaterial;
    this.offInvert = onInvert((inv) => {
      ghostMat.blending = inv ? THREE.NormalBlending : THREE.AdditiveBlending;
      this.gridMat.blending = inv ? THREE.NormalBlending : THREE.AdditiveBlending;
      this.particles.setInverted(inv);
    });

    this.unsubscribe = game.on((e) => this.onEvent(e));
  }

  dispose() {
    this.unsubscribe();
    this.offInvert();
    this.plasma.dispose();
    this.board.parent?.remove(this.board);
    this.worldParent.remove(this.preview.mesh);
    this.board.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.preview.mesh.geometry.dispose();
    (this.preview.mesh.material as THREE.Material).dispose();
  }

  private makeView(): PieceView {
    const mat = makeCellMaterial({ intensity: 1.35, board: this.uniforms });
    const layer = new CellLayer(128, mat);
    const beam = new THREE.Mesh(
      new THREE.PlaneGeometry(1, this.H),
      new THREE.ShaderMaterial({
        uniforms: { ...sharedUniforms, uColor: { value: new THREE.Color() } },
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    beam.position.z = -0.6;
    beam.visible = false;
    this.board.add(layer.mesh, beam);
    return {
      layer, mat, beam,
      ax: 0, ay: 0, jumpFrom: 0, jumpTo: 0, jumpT: 1, jumpDur: 0.12, rotAnim: 0, squash: 0, spawnT: 1,
      glitch: { t: 1, dur: 0.35, amp: 0.5, split: 0.3, slices: 0.5, seed: 0, step: -1, blink: false, gi: 0, jitter: new Float32Array(64), splitDir: 1 },
      anom: { step: -1, twitch: false, showNext: false, hideCur: false, jitter: new Float32Array(16) },
      previewShift: 0,
    };
  }

  cellToWorld(x: number, y: number): [number, number] {
    return [x - this.W / 2 + 0.5, this.H / 2 - y - 0.5];
  }

  /** board-space point → world */
  toWorld(wx: number, wy: number, wz = 0): THREE.Vector3 {
    return this.board.localToWorld(new THREE.Vector3(wx, wy, wz));
  }

  /** board-space point → screen px */
  project(wx: number, wy: number): [number, number] {
    return this.host.projectWorld(this.toWorld(wx, wy));
  }

  private buildFrame() {
    const t = 0.08;
    const w = this.W, h = this.H;
    const bars: [number, number, number, number][] = [
      [-w / 2 - t / 2, 0, t, h + t * 2],
      [w / 2 + t / 2, 0, t, h + t * 2],
      [0, -h / 2 - t / 2, w + t * 2, t],
    ];
    for (const [x, y, bw, bh] of bars) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, t), this.frameMat);
      m.position.set(x, y, 0);
      this.frame.add(m);
    }
    // faint back grid
    const pts: number[] = [];
    for (let x = 0; x <= w; x++) pts.push(x - w / 2, -h / 2, -0.5, x - w / 2, h / 2, -0.5);
    for (let y = 0; y <= h; y++) pts.push(-w / 2, y - h / 2, -0.5, w / 2, y - h / 2, -0.5);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.gridMat = new THREE.LineBasicMaterial({ color: themeState.grid.clone(), transparent: true, opacity: themeState.gridOpacity, blending: THREE.AdditiveBlending, depthWrite: false });
    const grid = new THREE.LineSegments(g, this.gridMat);
    this.frame.add(grid);
    // dark glass backing so pieces read clearly against the tunnel
    this.backMat = new THREE.MeshBasicMaterial({ color: themeState.back.clone(), transparent: true, opacity: themeState.backOpacity, depthWrite: false });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.backMat);
    back.position.z = -0.55;
    back.renderOrder = -10;
    this.frame.add(back);
  }

  // ── events → animations ──────────────────────────────────
  private onEvent(e: GameEvent) {
    const host = this.host;
    switch (e.type) {
      case 'start':
        this.quakeT.fill(99);
        this.dropOffset.fill(0);
        this.lockFlash.fill(0);
        this.garbageOff.fill(0);
        this.dying = [];
        this.powerOffT = -1;
        this.hit.t = this.hit.dur;
        break;
      case 'spawn': {
        const v = this.views[e.piece.player];
        if (!v) break;
        v.ax = e.piece.x;
        v.ay = e.piece.y - 1.5;
        v.jumpFrom = v.ay;
        v.jumpTo = e.piece.y;
        v.jumpT = 0;
        v.jumpDur = 0.18;
        v.spawnT = 0;
        v.previewShift = 1;
        this.startGlitch(v.glitch);
        break;
      }
      case 'step': {
        const v = this.views[e.piece.player];
        if (!v) break;
        v.jumpFrom = this.currentY(v);
        v.jumpTo = e.piece.y;
        v.jumpT = 0;
        v.jumpDur = Math.min(0.14, (60 / 128) * this.game.gravityBeats * 0.45);
        v.squash = 1;
        this.emitTrail(e.piece, 4, 1);
        break;
      }
      case 'softDrop': {
        const v = this.views[e.piece.player];
        if (!v) break;
        v.jumpFrom = this.currentY(v);
        v.jumpTo = e.piece.y;
        v.jumpT = 0;
        v.jumpDur = 0.06;
        break;
      }
      case 'rotate': {
        const v = this.views[e.piece.player];
        if (v) v.rotAnim = 0.5;
        break;
      }
      case 'hardDrop': {
        const s = e.piece.kind.cycle[e.piece.r];
        const col = lookOf(e.piece.kind).color;
        for (const [cx, cy] of s.cells) {
          for (let y = e.fromY; y <= e.toY; y++) {
            const [wx, wy] = this.cellToWorld(e.piece.x + cx, y + cy);
            if (Math.random() < 0.5)
              this.particles.emit(wx + (Math.random() - 0.5) * 0.8, wy, 0.2, col, { vy: 8, spread: 1, life: 0.35, size: 0.2, gravity: 0 });
          }
        }
        this.firePlasma(e);
        break;
      }
      case 'lock': {
        const col = lookOf(e.piece.kind).color;
        for (const c of e.cells) {
          if (c.y >= 0) this.lockFlash[c.y * this.W + c.x] = 1;
          const [wx, wy] = this.cellToWorld(c.x, c.y);
          this.particles.burst(wx, wy - 0.45, 0.3, col, 3, 3, { life: 0.4, size: 0.18 });
        }
        host.kick({ shake: 0.12 });
        break;
      }
      case 'clear':
        this.onClear(e);
        break;
      case 'garbage':
        this.onGarbage(e);
        break;
      case 'morph':
        this.onMorph(e);
        break;
      case 'glitch': {
        // a crackle of sparks off the piece on each foreshadowing beat
        const s = e.piece.kind.cycle[e.piece.r];
        for (let i = 0; i < 2 + (4 - Math.min(4, e.beatsLeft)); i++) {
          const [cx, cy] = s.cells[Math.floor(Math.random() * s.cells.length)];
          const [wx, wy] = this.cellToWorld(e.piece.x + cx + (Math.random() - 0.5) * 0.8, e.piece.y + cy + (Math.random() - 0.5) * 0.8);
          this.spark(wx, wy, 0.35, 3);
        }
        host.kick({ chroma: 0.3 + (4 - e.beatsLeft) * 0.12 });
        break;
      }
      case 'levelUp':
        // the "LEVEL N" banner itself is DOM (UI.levelBanner); this is the 3D side of the hit
        host.kick({ flash: 1, flashColor: themeState.flash.level, shake: 0.7, chroma: 3 });
        break;
      case 'overdrive':
        if (e.on) {
          host.kick({ flash: 0.8, flashColor: themeState.flash.overdrive, chroma: 1.5 });
          const [sx, sy] = this.project(0, 0);
          host.popups.popup('OVERDRIVE', sx, sy, 'overdrive');
        }
        break;
      case 'gameOver':
        host.kick({ flash: 1, flashColor: '#ff1a3c', shake: 0.8 });
        // every block switches off on its own, a little apart (see drawLocked)
        this.powerOffT = 0;
        for (let i = 0; i < this.offDelay.length; i++) this.offDelay[i] = 0.15 + Math.random() * 0.9;
        this.cellClock.fill(host.time);
        this.sparked.fill(0);
        break;
    }
  }

  /** hard drop → a white plasma bolt down every column the piece occupies, from where it was dropped */
  private firePlasma(e: Extract<GameEvent, { type: 'hardDrop' }>) {
    const s = e.piece.kind.cycle[e.piece.r];
    const dist = e.toY - e.fromY;
    const k = Math.min(1, 0.35 + dist / 14);
    // lowest/highest cell of the piece in each column it occupies
    const span = new Map<number, { lo: number; hi: number }>();
    for (const [cx, cy] of s.cells) {
      const x = e.piece.x + cx, y = e.toY + cy;
      const c = span.get(x);
      if (!c) span.set(x, { lo: y, hi: y });
      else { c.lo = Math.max(c.lo, y); c.hi = Math.min(c.hi, y); }
    }
    const cols: { x: number; bottom: number; top: number }[] = [];
    for (const [x, c] of span) {
      const [wx, bottom] = this.cellToWorld(x, c.lo);
      // the shot starts where the piece's top cell in this column was before the drop
      const [, top] = this.cellToWorld(x, Math.max(0, c.hi - dist));
      cols.push({ x: wx, bottom, top });
      if (x >= 0 && x < this.W) {
        this.quakeT[x] = 0;
        this.quakeY[x] = c.lo;
        this.quakeK[x] = k;
      }
    }
    this.plasma.fire(cols, k, lookOf(e.piece.kind).color, this.host.fxLevel);
    this.host.kick({ shake: 0.4 + 0.35 * k, chroma: 1.2 + 1.6 * k, flash: 0.25 + 0.3 * k, flashColor: '#dff1ff' });
  }

  private onClear(e: Extract<GameEvent, { type: 'clear' }>) {
    for (const r of e.removed) {
      const [wx, wy] = this.cellToWorld(r.x, r.y);
      this.dying.push({ x: wx, y: wy, look: lookOf(decodeCell(r.v)), t: 0 });
    }
    // surviving cells: animate the collapse
    const off = new Float32Array(this.W * this.H);
    for (const d of e.drops) off[d.toY * this.W + d.x] = d.toY - d.fromY;
    this.dropOffset.set(off);
    this.dropT.fill(0);
    this.lockFlash.fill(0);
    // cells still raining in would now sit at the wrong index: let them land
    this.garbageOff.fill(0);

    // row beams
    for (const row of e.rows) {
      const [, wy] = this.cellToWorld(0, row);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(this.W + 6, 1.1),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(2.5, 2.5, 2.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      m.position.set(0, wy, 0.6);
      this.board.add(m);
      this.rowFlashes.push({ mesh: m, t: 0 });
    }
    const n = e.rows.length;
    this.host.kick({ shake: 0.25 + n * 0.15, chroma: 0.8 + n * 0.4 });
    if (n >= 3 || e.allClear) this.host.kick({ flash: 0.5 + n * 0.1, flashColor: n >= 4 ? themeState.flash.quad : themeState.flash.clear });
    const [, wy] = this.cellToWorld(0, e.rows[Math.floor(e.rows.length / 2)]);
    const [sx, sy] = this.project(0, wy);
    const label = e.allClear ? 'ALL CLEAR' : ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'QUAD', 'PENTA'][Math.min(n, 5)];
    this.host.popups.popup(`${label} +${e.points.toLocaleString()}`, sx, sy, `clear c${Math.min(n, 4)}`);
    if (e.multiplier > 1) this.host.popups.popup(`×${e.multiplier.toFixed(1)}`, sx, sy + 46, 'mult');
    if (e.chain >= 2) {
      // chain bonus: call-out in the upper part of the well, a hit that grows with the chain
      const k = Math.min(1, (e.chain - 1) / 6);
      this.host.kick({ chroma: 1.2 + k * 2.5, shake: 0.2 + k * 0.4, flash: 0.25 + k * 0.4, flashColor: themeState.flash.chain });
      const [, cy] = this.cellToWorld(0, Math.round(this.H * 0.28));
      const [cx2, cy2] = this.project(0, cy);
      this.host.popups.chain?.(e.chain, cx2, cy2);
    }
  }

  /** opponent's rows raining in: every cell falls from above the well, a little staggered */
  private onGarbage(e: Extract<GameEvent, { type: 'garbage' }>) {
    const colDelay = Array.from({ length: this.W }, () => Math.random() * 0.12);
    for (const c of e.cells) {
      const i = c.y * this.W + c.x;
      this.garbageOff[i] = c.y + 2 + c.row * 0.6;
      this.garbageT[i] = -(colDelay[c.x] + c.row * 0.08) / GARBAGE_FALL;
      this.dropOffset[i] = 0;
    }
    this.startHit(e.rows);
    // static crackling along the rim the rows came over
    for (let k = 0; k < 6 + e.rows * 3; k++) {
      const [wx, wy] = this.cellToWorld(Math.random() * this.W - 0.5, -0.5);
      this.spark(wx, wy, 0.35, 3, 9);
    }
    this.host.kick({ shake: 0.3 + e.rows * 0.12, chroma: 1 + e.rows * 0.35 });
  }

  /** red blink + a randomly composed glitch, stronger for bigger attacks */
  private startHit(rows: number) {
    const r = Math.random;
    const H = this.hit;
    H.t = 0;
    H.dur = 0.6 + Math.min(4, rows) * 0.08 + r() * 0.15;
    H.step = -1;
    H.seed = r() * 1000;
    const kinds = [r() < 0.7, r() < 0.7, r() < 0.6];
    if (!kinds.some(Boolean)) kinds[Math.floor(r() * 3)] = true;
    H.slices = kinds[0] ? 0.25 + r() * 0.4 : 0;
    H.rows = kinds[1] ? 0.15 + r() * 0.35 : 0;
    H.split = kinds[2] ? 0.12 + r() * 0.25 : 0;
  }

  private updateHit(dt: number) {
    const H = this.hit;
    const u = this.lockedMat.uniforms;
    if (H.t >= H.dur) {
      this.uniforms.uHit.value = 0;
      u.uGlitch.value = 0;
      H.gi = 0;
      return;
    }
    H.t += dt;
    const k = Math.min(1, H.t / H.dur);
    const g = 1 - k;
    // three hard red blinks that fade out
    const blink = Math.cos(k * Math.PI * 6) > -0.2 ? 1 : 0.15;
    this.uniforms.uHit.value = blink * g * (0.55 + 0.45 * g);
    const step = Math.floor(H.t * 26); // glitch "frames" stutter at ~26 Hz
    if (step !== H.step) {
      H.step = step;
      const r = Math.random;
      for (let y = 0; y < this.H; y++) H.rowJit[y] = r() < 0.22 ? (r() - 0.5) * 2 : 0;
      H.gi = r() < 0.75 ? g * (0.4 + 0.6 * r()) : 0;
    }
    u.uGlitch.value = H.gi * H.slices * this.host.fxLevel;
    u.uGlitchSeed.value = H.seed + H.step * 17.0;
  }

  private onMorph(e: Extract<GameEvent, { type: 'morph' }>) {
    const pts = [...e.from, ...e.to].map((c) => this.cellToWorld(c.x, c.y));
    for (const [wx, wy] of pts) this.spark(wx, wy, 0.3, 5);
    const from = e.from.map((c) => this.cellToWorld(c.x, c.y));
    const to = e.to.map((c) => this.cellToWorld(c.x, c.y));
    for (let i = 0; i < 5; i++) {
      const [ax, ay] = from[Math.floor(Math.random() * from.length)];
      const [bx, by] = to[Math.floor(Math.random() * to.length)];
      if (Math.hypot(bx - ax, by - ay) < 0.5) {
        const a = Math.random() * Math.PI * 2;
        this.bolt(ax, ay, ax + Math.cos(a) * 1.6, ay + Math.sin(a) * 1.6);
      } else this.bolt(ax, ay, bx, by);
    }
    const v = this.views[e.piece.player];
    if (v) {
      this.startGlitch(v.glitch);
      v.spawnT = 0.55;
    }
    this.host.kick({ flash: 0.22, flashColor: GLITCH_A, chroma: 1.4, shake: 0.18 });
  }

  /** a few fast, short-lived electric sparks from one point */
  private spark(x: number, y: number, z: number, count: number, speed = 11) {
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.4 + Math.random() * 0.6);
      this.particles.emit(x, y, z, sparkColor(Math.floor(Math.random() * SPARK_COLORS.length)), {
        vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: (Math.random() - 0.3) * v * 0.4,
        spread: 0.3, life: 0.22 + Math.random() * 0.12, size: 0.1 + Math.random() * 0.1, drag: 7, gravity: -3,
      });
    }
  }

  /** jagged electric arc from a to b, drawn as a dotted line of brief particles */
  private bolt(ax: number, ay: number, bx: number, by: number) {
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const segs = Math.max(4, Math.round(len * 6));
    let off = 0;
    const col = (Math.random() < 0.5 ? SPARK_COLORS[0] : sparkColor(2)).clone();
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      off = (off + (Math.random() - 0.5) * 0.35) * 0.8 * Math.sin(t * Math.PI + 0.2);
      this.particles.emit(ax + dx * t + nx * off, ay + dy * t + ny * off, 0.4, col, {
        spread: 0.15, life: 0.14 + Math.random() * 0.08, size: 0.12, drag: 10, gravity: 0,
      });
    }
  }

  /** every spawn gets its own randomized glitch "profile" */
  private startGlitch(G: Glitch) {
    const r = Math.random;
    G.t = 0;
    G.dur = 0.22 + r() * 0.3;
    G.amp = 0.3 + r() * 0.9;
    G.split = r() < 0.8 ? 0.2 + r() * 0.45 : 0;
    G.slices = r() < 0.85 ? 0.35 + r() * 0.65 : 0;
    G.seed = r() * 1000;
    G.splitDir = r() < 0.5 ? -1 : 1;
    G.step = -1;
    this.host.kick({ chroma: 0.25 + r() * 0.35 });
  }

  private updateGlitch(v: PieceView, dt: number) {
    const G = v.glitch;
    const u = v.mat.uniforms;
    if (G.t >= G.dur) {
      G.gi = 0;
      u.uGlitch.value = 0;
      return;
    }
    G.t += dt;
    const g = Math.max(0, 1 - G.t / G.dur);
    const step = Math.floor(G.t * 28); // glitch "frames" stutter at ~28 Hz
    if (step !== G.step) {
      G.step = step;
      const r = Math.random;
      for (let i = 0; i < G.jitter.length; i++) G.jitter[i] = r() < 0.35 ? (r() - 0.5) * 2 : 0;
      G.blink = r() < 0.18 * g;
      G.gi = g * (0.35 + 0.65 * r());
      if (r() < 0.3) G.splitDir = -G.splitDir;
    }
    u.uGlitch.value = G.gi * G.slices;
    u.uGlitchSeed.value = G.seed + G.step * 17.0;
  }

  private emitTrail(p: ActivePiece, count: number, speed: number) {
    const s = p.kind.cycle[p.r];
    const col = lookOf(p.kind).color;
    for (let i = 0; i < count; i++) {
      const [cx, cy] = s.cells[Math.floor(Math.random() * s.cells.length)];
      const [wx, wy] = this.cellToWorld(p.x + cx, p.y + cy - 1);
      this.particles.emit(wx + (Math.random() - 0.5) * 0.8, wy, -0.2, col, { vy: speed * 3, spread: 0.6, life: 0.4, size: 0.15, gravity: 0 });
    }
  }

  private currentY(v: PieceView) {
    const t = Math.min(1, v.jumpT);
    return v.jumpFrom + (v.jumpTo - v.jumpFrom) * easeOutBack(t);
  }

  // ── frame ────────────────────────────────────────────────
  update(dt: number) {
    const g = this.game;
    const odTarget = g.overdrive ? 1 : 0;
    this.overdrive += (odTarget - this.overdrive) * Math.min(1, dt * 3);
    this.uniforms.uOverdrive.value = this.overdrive;
    this.uniforms.uDanger.value = g.state === 'playing' ? this.danger : 0;
    this.updateHit(dt);

    this.drawLocked(dt);
    this.drawActive(dt);
    this.drawDying(dt);
    this.drawPreview(dt);

    for (let i = this.rowFlashes.length - 1; i >= 0; i--) {
      const f = this.rowFlashes[i];
      f.t += dt;
      const k = f.t / 0.45;
      const m = f.mesh.material as THREE.MeshBasicMaterial;
      f.mesh.scale.set(1 + k * 0.4, Math.max(0.01, 1 - k), 1);
      m.opacity = Math.max(0, 1 - k);
      if (k >= 1) {
        this.board.remove(f.mesh);
        f.mesh.geometry.dispose();
        m.dispose();
        this.rowFlashes.splice(i, 1);
      }
    }
    this.plasma.update(dt);
    for (let x = 0; x < this.W; x++) if (this.quakeT[x] < QUAKE_LIFE) this.quakeT[x] += dt;
    this.particles.update(dt);
    this.mist.mesh.visible = gfx.mist;
    this.gridMat.color.copy(themeState.grid);
    this.gridMat.opacity = themeState.gridOpacity;
    this.backMat.color.copy(themeState.back);
    this.backMat.opacity = themeState.backOpacity;
  }

  /** 0..1 stack danger as the visuals use it */
  get danger(): number {
    return Math.min(1, Math.max(0, (this.game.danger - 0.55) / 0.35));
  }

  private drawLocked(dt: number) {
    const b = this.game.board;
    const fx = this.host.fxLevel;
    const H = this.hit;
    const hitG = H.t < H.dur ? 1 - H.t / H.dur : 0;
    if (this.powerOffT >= 0) this.powerOffT += dt;
    this.locked.begin();
    for (let y = 0; y < this.H; y++) {
      // battle hit: some rows tear sideways for a frame or two
      const rowShift = hitG > 0 && H.gi > 0 ? H.rowJit[y] * H.rows * hitG * fx : 0;
      for (let x = 0; x < this.W; x++) {
        const v = b.get(x, y);
        if (!v) continue;
        const i = y * this.W + x;
        let off = 0;
        if (this.dropOffset[i] > 0) {
          this.dropT[i] = Math.min(1, this.dropT[i] + dt / 0.32);
          const t = Math.max(0, (this.dropT[i] - 0.25) / 0.75);
          off = this.dropOffset[i] * (1 - easeOutBounce(t));
          if (this.dropT[i] >= 1) this.dropOffset[i] = 0;
        }
        const [wx, wy0] = this.cellToWorld(x, y);
        const look = lookOf(decodeCell(v));
        if (this.garbageOff[i] > 0) {
          const before = this.garbageT[i];
          this.garbageT[i] = Math.min(1, before + dt / GARBAGE_FALL);
          if (this.garbageT[i] < 0) continue; // not dropped yet
          const t = this.garbageT[i];
          off += this.garbageOff[i] * (1 - easeOutBounce(t));
          if (before < 0.36 && t >= 0.36) {
            // first touchdown of the bounce
            this.lockFlash[i] = 0.8;
            this.particles.burst(wx, wy0 - 0.45, 0.3, look.color, 2, 2.5, { life: 0.3, size: 0.14 });
          }
          if (t >= 1) this.garbageOff[i] = 0;
        }
        this.lockFlash[i] = Math.max(0, this.lockFlash[i] - dt * 4);
        // plasma shockwave: a bright front running down the column below the impact, jolting cells as it passes
        let quake = 0;
        const qt = this.quakeT[x];
        if (qt < QUAKE_LIFE && y > this.quakeY[x]) {
          const d = y - this.quakeY[x] - qt * 26;
          quake = Math.exp(-d * d * 0.6) * this.quakeK[x] * (1 - qt / QUAKE_LIFE);
          off -= quake * 0.14 * fx;
        }
        const wy = wy0 + off;
        let power = 1;
        let time: number | undefined;
        if (this.powerOffT >= 0) {
          // like a bulb switched off: its animation slows to a stop, it flickers once or twice,
          // a warm afterglow fades out and it stays dark
          const ts = this.powerOffT - this.offDelay[i];
          if (ts > 0) {
            const speed = Math.max(0, 1 - ts / 0.9);
            this.cellClock[i] += dt * speed * speed;
            power = Math.exp(-ts * 4.5);
            if (ts < 0.3 && Math.random() < 0.35) power *= 0.3;
            if (power < 0.01) power = 0;
            if (!this.sparked[i]) {
              this.sparked[i] = 1;
              this.particles.burst(wx, wy, 0.3, look.color, 2, 2.5, { life: 0.35, size: 0.12 });
            }
          } else this.cellClock[i] += dt;
          time = this.cellClock[i];
        }
        const sx = wx + rowShift;
        this.locked.pushLook(sx, wy, 0, look, {
          flash: Math.min(1, this.lockFlash[i] * 0.8 + quake),
          scale: 1 - this.lockFlash[i] * 0.12 + quake * 0.08,
          power,
          time,
        });
        if (rowShift !== 0 && H.split > 0) {
          // RGB-split echoes on the torn rows
          const o = H.split * hitG * fx * (H.rowJit[y] > 0 ? 1 : -1);
          this.locked.push(sx - o, wy, -0.08, GLITCH_A, { alpha: 0.5 * hitG, scale: 0.95 });
          this.locked.push(sx + o, wy, -0.1, HIT_RED, { alpha: 0.6 * hitG, scale: 0.95 });
        }
      }
    }
    this.locked.end();
  }

  private drawActive(dt: number) {
    const g = this.game;
    this.ghost.begin();
    this.views.forEach((v, i) => this.drawPiece(v, g.players[i]?.active ?? null, i, dt));
    this.ghost.end();
  }

  private drawPiece(v: PieceView, p: ActivePiece | null, player: number, dt: number) {
    const g = this.game;
    const fxLevel = this.host.fxLevel;
    const time = this.host.time;
    v.layer.begin();
    if (p && g.state !== 'over') {
      const s = p.kind.cycle[p.r];
      const base = lookOf(p.kind);
      // the falling anomaly glows hot; it calms down once it lands (lookOf default)
      const look = isAnomaly(p.kind) ? { ...base, special: ANOMALY_GLOW_FALLING } : base;
      const col = look.color;
      v.ax += (p.x - v.ax) * Math.min(1, dt * 28);
      v.jumpT += dt / v.jumpDur;
      if (v.jumpTo !== p.y && v.jumpT >= 1) {
        // state changed without an animation event (e.g. rotation kick): snap smoothly
        v.jumpFrom = this.currentY(v);
        v.jumpTo = p.y;
        v.jumpT = 0;
        v.jumpDur = 0.08;
      }
      const vy = this.currentY(v);
      v.rotAnim *= Math.exp(-dt * 18);
      v.squash *= Math.exp(-dt * 12);
      v.spawnT = Math.min(1, v.spawnT + dt * 5);
      const cxm = (s.w - 1) / 2;
      const cym = (s.h - 1) / 2;
      const ang = v.rotAnim * Math.PI * 0.5;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const sx = 1 + v.squash * 0.06, sy = 1 - v.squash * 0.1;
      this.updateGlitch(v, dt);
      const G = v.glitch;
      const gi = G.gi * fxLevel;
      // anomaly: twitches now and then; in the window before a shape change it goes frantic and
      // keeps flashing the shape it is about to become
      const A = v.anom;
      const k = p.morph ? g.glitchLevel(p, this.host.beat) : 0;
      if (p.morph) {
        const step = Math.floor(time * (12 + 18 * k));
        if (step !== A.step) {
          A.step = step;
          const r = Math.random;
          A.twitch = r() < 0.05 + 0.65 * k;
          A.showNext = k > 0 && r() < 0.25 + 0.6 * k;
          A.hideCur = k > 0 && r() < 0.06 + 0.3 * k * k;
          for (let i = 0; i < A.jitter.length; i++) A.jitter[i] = r() < 0.45 ? (r() - 0.5) * 2 : 0;
        }
        if (A.twitch) {
          const u = v.mat.uniforms;
          u.uGlitch.value = Math.max(u.uGlitch.value, (0.12 + 0.45 * k) * fxLevel);
          if (!G.gi) u.uGlitchSeed.value = A.step * 13.7;
        }
        const tgt = g.morphTarget(p);
        if (tgt && k > 0) {
          const dx = tgt.x - p.x, dy = tgt.y - p.y;
          let ni = 0;
          for (const [cx, cy] of tgt.shape.cells) {
            const [wx0, wy] = this.cellToWorld(v.ax + dx + cx, vy + dy + cy);
            const j = A.jitter[(ni + 7) % A.jitter.length] * 0.25 * k * fxLevel;
            const c = (ni + A.step) % 2 ? GLITCH_A : GLITCH_B;
            if (A.showNext) v.layer.pushLook(wx0 + j, wy, -0.12, look, { alpha: 0.35 + 0.45 * k, scale: 0.92, flash: 0.25 * k });
            else v.layer.push(wx0 + j, wy, -0.14, c, { alpha: 0.12 + 0.25 * k, scale: 0.85 });
            ni++;
          }
        }
      }
      const twitchAmp = A.twitch && p.morph ? (0.06 + 0.3 * k) * fxLevel : 0;
      let ci = 0;
      for (const [cx, cy] of s.cells) {
        const lx = (cx - cxm) * sx, ly = (cy - cym) * sy;
        const rx = lx * ca - ly * sa;
        const ry = lx * sa + ly * ca;
        const [wx0, wy] = this.cellToWorld(v.ax + cxm + rx, vy + cym + ry);
        const wx = wx0 + G.jitter[ci % G.jitter.length] * G.amp * gi + A.jitter[ci % A.jitter.length] * twitchAmp;
        ci++;
        const scale = 0.6 + 0.4 * easeOutBack(v.spawnT);
        v.layer.pushLook(wx, wy, 0.05, look, {
          flash: (1 - v.spawnT) * 0.9,
          scale,
          rotZ: ang,
          alpha: G.blink || (p.morph && A.hideCur) ? 0.15 : 1,
        });
        if (twitchAmp > 0.1) {
          v.layer.push(wx - twitchAmp * 0.8, wy, -0.08, GLITCH_A, { alpha: 0.45, scale, rotZ: ang });
          v.layer.push(wx + twitchAmp * 0.8, wy, -0.1, GLITCH_B, { alpha: 0.45, scale, rotZ: ang });
        }
        if (gi > 0.02 && G.split > 0) {
          // RGB-split echoes either side
          const o = G.split * gi * G.splitDir;
          v.layer.push(wx - o, wy, -0.08, GLITCH_A, { alpha: 0.55 * gi, scale, rotZ: ang });
          v.layer.push(wx + o, wy, -0.1, GLITCH_B, { alpha: 0.55 * gi, scale, rotZ: ang });
        }
      }
      const gy = g.ghostY(player);
      if (gy > p.y) for (const [cx, cy] of s.cells) {
        const [wx, wy] = this.cellToWorld(p.x + cx, gy + cy);
        this.ghost.push(wx, wy, 0, col, { alpha: 1 });
      }
      // column guide beam
      const [bx] = this.cellToWorld(v.ax + (s.w - 1) / 2, 0);
      v.beam.visible = true;
      v.beam.position.x = bx;
      v.beam.scale.x = s.w;
      ((v.beam.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).copy(col);
    } else {
      v.beam.visible = false;
    }
    v.layer.end();
  }

  private drawDying(dt: number) {
    this.dyingLayer.begin();
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i];
      const before = d.t;
      d.t += dt;
      const FLASH = 0.14;
      if (before < FLASH && d.t >= FLASH) {
        this.particles.burst(d.x, d.y, 0, d.look.color, 9, 7, { life: 1.0, size: 0.32 });
        this.particles.burst(d.x, d.y, 0, WHITE, 2, 4, { life: 0.5, size: 0.4 });
      }
      if (d.t > FLASH + 0.18) {
        this.dying.splice(i, 1);
        continue;
      }
      const k = d.t < FLASH ? 0 : (d.t - FLASH) / 0.18;
      this.dyingLayer.pushLook(d.x, d.y, 0.1, d.look, {
        flash: d.t < FLASH ? 1 : 1 - k,
        scale: d.t < FLASH ? 1 + d.t * 1.2 : (1 + FLASH * 1.2) * (1 - k),
        rotZ: k * 1.5,
      });
    }
    this.dyingLayer.end();
  }

  private drawPreview(dt: number) {
    const time = this.host.time;
    const fxLevel = this.host.fxLevel;
    this.preview.begin();
    this.game.players.forEach((pl, pi) => {
      const v = this.views[pi];
      const L = this.previews[pi];
      if (!v || !L) return;
      v.previewShift *= Math.exp(-dt * 10);
      pl.queue.forEach((kind: PieceKind, i: number) => {
        let s = kind.cycle[0];
        const look = lookOf(kind);
        const sc = L.scale * (i === 0 ? 1 : 0.85);
        const slot = i + v.previewShift;
        const ox = L.horizontal ? L.x + slot * L.step : L.x;
        const oy = L.horizontal ? L.y : L.y - slot * L.step;
        const anomaly = isAnomaly(kind);
        let fr = 0, twitch = 0;
        if (anomaly) {
          // never shows its real face: flips through random forms at an irregular, fast pace
          const seed = i * 7.31 + pi * 3.17;
          const st = Math.floor(time * 8 + hash1(Math.floor(time * 3) + seed) * 0.9);
          const cyc = ANOMALY_CYCLES[Math.floor(hash1(st * 12.9898 + seed) * ANOMALY_CYCLES.length)];
          s = cyc[Math.floor(hash1(st * 4.1414 + seed) * cyc.length)];
          fr = Math.floor(time * 24);
          twitch = hash1(fr * 1.618 + seed) < 0.45 ? 1 : 0;
        }
        let ci = 0;
        for (const [cx, cy] of s.cells) {
          let wx = ox + (cx - (s.w - 1) / 2) * sc;
          const wy = oy - (cy - (s.h - 1) / 2) * sc;
          let alpha = i === 0 ? 1 : 0.7;
          if (anomaly) {
            const h = hash1(fr * 3.3 + ci * 17.7 + i * 5.1 + pi);
            wx += twitch * (h - 0.5) * 0.7 * sc * fxLevel;
            if (h > 0.88) alpha *= 0.2;
            if (twitch) {
              const o = (0.25 + 0.3 * h) * sc;
              this.preview.push(wx - o, wy, -0.05, GLITCH_A, { alpha: 0.5, scale: sc });
              this.preview.push(wx + o, wy, -0.06, GLITCH_B, { alpha: 0.5, scale: sc });
            }
          }
          ci++;
          this.preview.pushLook(wx, wy, 0, look, {
            scale: sc,
            alpha,
            flash: anomaly && twitch && ci % 3 === 0 ? 0.5 : 0,
          });
        }
      });
    });
    this.preview.end();
  }
}
