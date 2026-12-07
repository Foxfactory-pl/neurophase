import * as THREE from 'three';
import type { Game, GameEvent, ActivePiece } from '../game/game';
import type { PieceKind } from '../game/spawner';
import { Background } from './background';
import { CellLayer, makeCellMaterial, sharedUniforms, tierColor } from './cells';
import { Particles } from './particles';
import { PostFX } from './postfx';

const WHITE = new THREE.Color(1, 1, 1);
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

export interface PopupSink {
  popup(text: string, sx: number, sy: number, cls?: string): void;
}

interface Dying {
  x: number;
  y: number;
  color: THREE.Color;
  t: number;
  shimmer: number;
}

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  private post: PostFX;
  private bg = new Background();
  private particles = new Particles(5000);
  private locked: CellLayer;
  private active: CellLayer;
  private ghost: CellLayer;
  private dyingLayer: CellLayer;
  private preview: CellLayer;
  private frame = new THREE.Group();
  private frameMat: THREE.ShaderMaterial;
  private beam: THREE.Mesh;
  private rowFlashes: { mesh: THREE.Mesh; t: number }[] = [];
  private world = new THREE.Group();

  private W: number;
  private H: number;
  private dropOffset: Float32Array;
  private dropT: Float32Array;
  private lockFlash: Float32Array;
  private dying: Dying[] = [];

  // active piece animation state (in cell units)
  private ax = 0;
  private ay = 0;
  private jumpFrom = 0;
  private jumpTo = 0;
  private jumpT = 1;
  private jumpDur = 0.12;
  private rotAnim = 0;
  private squash = 0;
  private spawnT = 1;

  private shake = 0;
  private flash = 0;
  private flashColor = new THREE.Color();
  private chromaKick = 0;
  private overdrive = 0;
  private travel = 0;
  private time = 0;
  private previewShift = 0;
  private layout = { landscape: false, previewX: 0, previewY: 0, previewScale: 0.55, previewStep: 0 };
  private cellPx = 30;
  private camBase = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private pixelRatio = 1;
  /** 0..1 user setting scaling shake / aberration / warp / bloom */
  fxLevel = 1;

  constructor(
    canvas: HTMLCanvasElement,
    private game: Game,
    private popups: PopupSink,
  ) {
    this.W = game.board.w;
    this.H = game.board.h;
    const n = this.W * this.H;
    this.dropOffset = new Float32Array(n);
    this.dropT = new Float32Array(n).fill(1);
    this.lockFlash = new Float32Array(n);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene.add(this.bg.mesh);
    this.scene.add(this.world);

    this.locked = new CellLayer(n, makeCellMaterial());
    this.active = new CellLayer(32, makeCellMaterial({ intensity: 1.35 }));
    this.ghost = new CellLayer(32, makeCellMaterial({ ghost: true }));
    this.dyingLayer = new CellLayer(n, makeCellMaterial({ intensity: 1.5 }));
    this.preview = new CellLayer(64, makeCellMaterial({ intensity: 0.9 }));
    this.ghost.mesh.renderOrder = 2;
    for (const l of [this.locked, this.active, this.ghost, this.dyingLayer, this.preview]) this.world.add(l.mesh);
    this.world.add(this.particles.points);

    // frame + column beam
    this.frameMat = new THREE.ShaderMaterial({
      uniforms: { ...sharedUniforms, uColor: { value: new THREE.Color('#5a7dff') } },
      vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uTime, uBeatPulse, uOverdrive, uDanger; varying vec3 vW;
        void main(){
          float flow = 0.5 + 0.5 * sin(vW.y * 1.2 - uTime * 6.0 + vW.x);
          vec3 c = uColor * (0.7 + 0.8 * uBeatPulse + 0.4 * flow);
          c = mix(c, vec3(1.0, 0.15, 0.3) * (1.0 + flow), uDanger * 0.8);
          c = mix(c, 0.6 + 0.6 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + uTime * 0.4 + vW.y * 0.05)), uOverdrive * 0.8);
          gl_FragColor = vec4(c * 1.1, 1.0);
        }`,
    });
    this.buildFrame();

    const beamMat = new THREE.ShaderMaterial({
      uniforms: { ...sharedUniforms, uColor: { value: new THREE.Color() } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uBeatPulse, uTime; varying vec2 vUv;
        void main(){ float e = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
          float lines = 0.5 + 0.5 * sin(vUv.y * 80.0 + uTime * 10.0);
          gl_FragColor = vec4(uColor * (0.02 + 0.025 * uBeatPulse + 0.01 * lines) * e, 1.0); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beam = new THREE.Mesh(new THREE.PlaneGeometry(1, this.H), beamMat);
    this.beam.position.z = -0.6;
    this.world.add(this.beam);

    this.post = new PostFX(this.renderer, this.scene, this.camera);
    game.on((e) => this.onEvent(e));
    this.resize();
  }

  private cellToWorld(x: number, y: number): [number, number] {
    return [x - this.W / 2 + 0.5, this.H / 2 - y - 0.5];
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
    const grid = new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ color: new THREE.Color('#2a3a8a'), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.frame.add(grid);
    // dark glass backing so pieces read clearly against the tunnel
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: 0x02010a, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    back.position.z = -0.55;
    back.renderOrder = -10;
    this.frame.add(back);
    this.world.add(this.frame);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.pixelRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h, this.pixelRatio);
    this.bg.uniforms.uAspect.value = w / h;
    const aspect = w / h;
    this.camera.aspect = aspect;

    const landscape = aspect > 0.9;
    let fitW: number, fitH: number, cx: number, cy: number;
    if (landscape) {
      this.layout = { landscape, previewX: this.W / 2 + 2.6, previewY: this.H / 2 - 2.5, previewScale: 0.62, previewStep: 3.6 };
      fitW = this.W + 16; // leave room for the HTML HUD on the left
      fitH = this.H + 3;
      cx = 0;
      cy = 0;
    } else {
      const s = 0.42;
      this.layout = { landscape, previewX: -this.W / 2 + 1.2, previewY: this.H / 2 + 1.6, previewScale: s, previewStep: 2.4 };
      fitW = this.W + 1.4;
      fitH = this.H + 3.4 + 4.2; // preview strip + space for HUD at top
      cx = 0;
      cy = 1.9 + 1.2;
    }
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const distH = fitH / 2 / Math.tan(vfov / 2);
    const distW = fitW / 2 / (Math.tan(vfov / 2) * aspect);
    const dist = Math.max(distH, distW);
    this.camBase.set(cx, cy - 1.2, dist);
    this.lookAt.set(cx, cy, 0);
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.camBase);
    this.camera.lookAt(this.lookAt);
    this.camera.updateMatrixWorld();
    // pixel size of one cell at z=0
    this.cellPx = h / (2 * Math.tan(vfov / 2) * dist);
    this.particles.setScale(this.cellPx * dist * this.pixelRatio);
  }

  /** Size of one grid cell on screen in CSS px (for touch gestures). */
  get cellPixels() {
    return this.cellPx;
  }

  project(wx: number, wy: number): [number, number] {
    const v = new THREE.Vector3(wx, wy, 0).project(this.camera);
    return [((v.x + 1) / 2) * window.innerWidth, ((1 - v.y) / 2) * window.innerHeight];
  }

  // ── events → animations ──────────────────────────────────
  private onEvent(e: GameEvent) {
    switch (e.type) {
      case 'start':
        this.dropOffset.fill(0);
        this.lockFlash.fill(0);
        this.dying = [];
        break;
      case 'spawn':
        this.ax = e.piece.x;
        this.ay = e.piece.y - 1.5;
        this.jumpFrom = this.ay;
        this.jumpTo = e.piece.y;
        this.jumpT = 0;
        this.jumpDur = 0.18;
        this.spawnT = 0;
        this.previewShift = 1;
        break;
      case 'step':
        this.jumpFrom = this.currentY();
        this.jumpTo = e.piece.y;
        this.jumpT = 0;
        this.jumpDur = Math.min(0.14, (60 / 128) * this.game.gravityBeats * 0.45);
        this.squash = 1;
        this.emitTrail(e.piece, 4, 1);
        break;
      case 'softDrop':
        this.jumpFrom = this.currentY();
        this.jumpTo = e.piece.y;
        this.jumpT = 0;
        this.jumpDur = 0.06;
        break;
      case 'rotate':
        this.rotAnim = 0.5;
        break;
      case 'hardDrop': {
        const s = e.piece.kind.cycle[e.piece.r];
        const col = tierColor(e.piece.kind.tier);
        for (const [cx, cy] of s.cells) {
          for (let y = e.fromY; y <= e.toY; y++) {
            const [wx, wy] = this.cellToWorld(e.piece.x + cx, y + cy);
            if (Math.random() < 0.5)
              this.particles.emit(wx + (Math.random() - 0.5) * 0.8, wy, 0.2, col, { vy: 8, spread: 1, life: 0.35, size: 0.2, gravity: 0 });
          }
        }
        this.shake = Math.max(this.shake, 0.35);
        this.chromaKick = Math.max(this.chromaKick, 0.6);
        break;
      }
      case 'lock': {
        const col = tierColor(e.piece.kind.tier);
        for (const c of e.cells) {
          if (c.y >= 0) this.lockFlash[c.y * this.W + c.x] = 1;
          const [wx, wy] = this.cellToWorld(c.x, c.y);
          this.particles.burst(wx, wy - 0.45, 0.3, col, 3, 3, { life: 0.4, size: 0.18 });
        }
        this.shake = Math.max(this.shake, 0.12);
        break;
      }
      case 'clear':
        this.onClear(e);
        break;
      case 'levelUp': {
        const [sx, sy] = this.project(0, 2);
        this.popups.popup(`LEVEL ${e.level}`, sx, sy, 'level');
        this.flash = 0.6;
        this.flashColor.set('#7d5cff');
        break;
      }
      case 'overdrive':
        if (e.on) {
          this.flash = 0.8;
          this.flashColor.set('#ff2bd6');
          this.chromaKick = 1.5;
          const [sx, sy] = this.project(0, 0);
          this.popups.popup('OVERDRIVE', sx, sy, 'overdrive');
        }
        break;
      case 'gameOver':
        this.flash = 1;
        this.flashColor.set('#ff1a3c');
        this.shake = 0.8;
        for (let y = 0; y < this.H; y++)
          for (let x = 0; x < this.W; x++) {
            const v = this.game.board.get(x, y);
            if (!v) continue;
            const [wx, wy] = this.cellToWorld(x, y);
            this.particles.burst(wx, wy, 0, tierColor(v - 1), 4, 9, { life: 1.6, size: 0.3 });
          }
        break;
    }
  }

  private onClear(e: Extract<GameEvent, { type: 'clear' }>) {
    for (const r of e.removed) {
      const [wx, wy] = this.cellToWorld(r.x, r.y);
      this.dying.push({ x: wx, y: wy, color: tierColor(r.v - 1), t: 0, shimmer: r.v === 4 ? 1 : 0 });
    }
    // surviving cells: animate the collapse
    const off = new Float32Array(this.W * this.H);
    for (const d of e.drops) off[d.toY * this.W + d.x] = d.toY - d.fromY;
    this.dropOffset.set(off);
    this.dropT.fill(0);
    this.lockFlash.fill(0);

    // row beams
    for (const row of e.rows) {
      const [, wy] = this.cellToWorld(0, row);
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(this.W + 6, 1.1),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(2.5, 2.5, 2.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      m.position.set(0, wy, 0.6);
      this.world.add(m);
      this.rowFlashes.push({ mesh: m, t: 0 });
    }
    const n = e.rows.length;
    this.shake = Math.max(this.shake, 0.25 + n * 0.15);
    this.chromaKick = Math.max(this.chromaKick, 0.8 + n * 0.4);
    if (n >= 3 || e.allClear) {
      this.flash = 0.5 + n * 0.1;
      this.flashColor.set(n >= 4 ? '#ffffff' : '#00eaff');
    }
    const [, wy] = this.cellToWorld(0, e.rows[Math.floor(e.rows.length / 2)]);
    const [sx, sy] = this.project(0, wy);
    const label = e.allClear ? 'ALL CLEAR' : ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'QUAD', 'PENTA'][Math.min(n, 5)];
    this.popups.popup(`${label} +${e.points.toLocaleString()}`, sx, sy, `clear c${Math.min(n, 4)}`);
    if (e.multiplier > 1) this.popups.popup(`×${e.multiplier.toFixed(1)}`, sx, sy + 46, 'mult');
  }

  private emitTrail(p: ActivePiece, count: number, speed: number) {
    const s = p.kind.cycle[p.r];
    const col = tierColor(p.kind.tier);
    for (let i = 0; i < count; i++) {
      const [cx, cy] = s.cells[Math.floor(Math.random() * s.cells.length)];
      const [wx, wy] = this.cellToWorld(p.x + cx, p.y + cy - 1);
      this.particles.emit(wx + (Math.random() - 0.5) * 0.8, wy, -0.2, col, { vy: speed * 3, spread: 0.6, life: 0.4, size: 0.15, gravity: 0 });
    }
  }

  private currentY() {
    const t = Math.min(1, this.jumpT);
    return this.jumpFrom + (this.jumpTo - this.jumpFrom) * easeOutBack(t);
  }

  // ── frame ────────────────────────────────────────────────
  update(dt: number, beat: number, bands: [number, number, number]) {
    this.time += dt;
    const frac = beat - Math.floor(beat);
    const pulse = Math.exp(-frac * 5);
    const g = this.game;
    const odTarget = g.overdrive ? 1 : 0;
    this.overdrive += (odTarget - this.overdrive) * Math.min(1, dt * 3);
    const danger = Math.max(0, (g.danger - 0.55) / 0.35);

    sharedUniforms.uTime.value = this.time;
    sharedUniforms.uBeatPulse.value = pulse;
    sharedUniforms.uOverdrive.value = this.overdrive;
    sharedUniforms.uDanger.value = g.state === 'playing' ? Math.min(1, danger) : 0;

    const bu = this.bg.uniforms;
    const speed = 0.25 + g.progress * 0.5 + this.overdrive * 1.2 + bands[0] * 0.4;
    this.travel += dt * speed;
    bu.uTime.value = this.time;
    bu.uTravel.value = this.travel;
    bu.uBeatPulse.value = pulse;
    bu.uBass.value = bands[0];
    bu.uOverdrive.value = this.overdrive;
    bu.uDanger.value = sharedUniforms.uDanger.value;
    bu.uProgress.value = g.progress;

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
        this.world.remove(f.mesh);
        f.mesh.geometry.dispose();
        m.dispose();
        this.rowFlashes.splice(i, 1);
      }
    }

    this.particles.update(dt);

    // camera: slow drift + beat breathing + shake
    this.shake *= Math.exp(-dt * 7);
    const sh = this.shake * (0.3 + 0.7 * this.fxLevel);
    const drift = 0.25 + this.overdrive * 0.5;
    this.camera.position.set(
      this.camBase.x + Math.sin(this.time * 0.31) * drift + (Math.random() - 0.5) * sh,
      this.camBase.y + Math.cos(this.time * 0.23) * drift * 0.6 + (Math.random() - 0.5) * sh,
      this.camBase.z * (1 - pulse * 0.006 - this.overdrive * 0.02),
    );
    this.camera.lookAt(this.lookAt);
    this.camera.rotation.z += Math.sin(this.time * 0.17) * 0.01 * (1 + this.overdrive * 3);

    // post
    this.chromaKick *= Math.exp(-dt * 4);
    this.flash *= Math.exp(-dt * 5);
    const fu = this.post.final.uniforms;
    fu.uTime.value = this.time;
    fu.uChroma.value = (0.0015 + this.chromaKick * 0.004 + this.overdrive * 0.003 + pulse * 0.0008) * this.fxLevel;
    fu.uWarp.value = (0.06 + this.overdrive * 0.12 + pulse * 0.03) * this.fxLevel;
    fu.uFlash.value = this.flash;
    fu.uFlashColor.value.copy(this.flashColor);
    this.post.bloom.strength = 0.45 + (0.3 + pulse * 0.2 + this.overdrive * 0.45 + bands[0] * 0.15) * this.fxLevel;

    this.post.render(dt);
  }

  private drawLocked(dt: number) {
    const b = this.game.board;
    this.locked.begin();
    for (let y = 0; y < this.H; y++)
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
        this.lockFlash[i] = Math.max(0, this.lockFlash[i] - dt * 4);
        const [wx, wy] = this.cellToWorld(x, y);
        this.locked.push(wx, wy + off, 0, tierColor(v - 1), {
          flash: this.lockFlash[i] * 0.8,
          shimmer: v === 4 ? 1 : 0,
          scale: 1 - this.lockFlash[i] * 0.12,
        });
      }
    this.locked.end();
  }

  private drawActive(dt: number) {
    const g = this.game;
    const p = g.active;
    this.active.begin();
    this.ghost.begin();
    if (p && g.state !== 'over') {
      const s = p.kind.cycle[p.r];
      const col = tierColor(p.kind.tier);
      this.ax += (p.x - this.ax) * Math.min(1, dt * 28);
      this.jumpT += dt / this.jumpDur;
      if (this.jumpTo !== p.y && this.jumpT >= 1) {
        // state changed without an animation event (e.g. rotation kick): snap smoothly
        this.jumpFrom = this.currentY();
        this.jumpTo = p.y;
        this.jumpT = 0;
        this.jumpDur = 0.08;
      }
      const vy = this.currentY();
      this.rotAnim *= Math.exp(-dt * 18);
      this.squash *= Math.exp(-dt * 12);
      this.spawnT = Math.min(1, this.spawnT + dt * 5);
      const cxm = (s.w - 1) / 2;
      const cym = (s.h - 1) / 2;
      const ang = this.rotAnim * Math.PI * 0.5;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const sx = 1 + this.squash * 0.06, sy = 1 - this.squash * 0.1;
      for (const [cx, cy] of s.cells) {
        const lx = (cx - cxm) * sx, ly = (cy - cym) * sy;
        const rx = lx * ca - ly * sa;
        const ry = lx * sa + ly * ca;
        const [wx, wy] = this.cellToWorld(this.ax + cxm + rx, vy + cym + ry);
        this.active.push(wx, wy, 0.05, col, {
          shimmer: p.kind.tier === 3 ? 1 : 0,
          flash: (1 - this.spawnT) * 0.9,
          scale: 0.6 + 0.4 * easeOutBack(this.spawnT),
          rotZ: ang,
        });
      }
      const gy = g.ghostY();
      if (gy > p.y) for (const [cx, cy] of s.cells) {
        const [wx, wy] = this.cellToWorld(p.x + cx, gy + cy);
        this.ghost.push(wx, wy, 0, col, { alpha: 1 });
      }
      // column guide beam
      const [bx] = this.cellToWorld(this.ax + (s.w - 1) / 2, 0);
      this.beam.visible = true;
      this.beam.position.x = bx;
      this.beam.scale.x = s.w;
      ((this.beam.material as THREE.ShaderMaterial).uniforms.uColor.value as THREE.Color).copy(col);
    } else {
      this.beam.visible = false;
    }
    this.active.end();
    this.ghost.end();
  }

  private drawDying(dt: number) {
    this.dyingLayer.begin();
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i];
      const before = d.t;
      d.t += dt;
      const FLASH = 0.14;
      if (before < FLASH && d.t >= FLASH) {
        this.particles.burst(d.x, d.y, 0, d.color, 9, 7, { life: 1.0, size: 0.32 });
        this.particles.burst(d.x, d.y, 0, WHITE, 2, 4, { life: 0.5, size: 0.4 });
      }
      if (d.t > FLASH + 0.18) {
        this.dying.splice(i, 1);
        continue;
      }
      const k = d.t < FLASH ? 0 : (d.t - FLASH) / 0.18;
      this.dyingLayer.push(d.x, d.y, 0.1, d.color, {
        flash: d.t < FLASH ? 1 : 1 - k,
        scale: d.t < FLASH ? 1 + d.t * 1.2 : (1 + FLASH * 1.2) * (1 - k),
        shimmer: d.shimmer,
        rotZ: k * 1.5,
      });
    }
    this.dyingLayer.end();
  }

  private drawPreview(dt: number) {
    const q = this.game.queue;
    this.previewShift *= Math.exp(-dt * 10);
    this.preview.begin();
    const L = this.layout;
    q.forEach((kind: PieceKind, i: number) => {
      const s = kind.cycle[0];
      const col = tierColor(kind.tier);
      const sc = L.previewScale * (i === 0 ? 1 : 0.85);
      const slot = i + this.previewShift;
      const ox = L.landscape ? L.previewX : L.previewX + slot * L.previewStep;
      const oy = L.landscape ? L.previewY - slot * L.previewStep : L.previewY;
      for (const [cx, cy] of s.cells) {
        const wx = ox + (cx - (s.w - 1) / 2) * sc;
        const wy = oy - (cy - (s.h - 1) / 2) * sc;
        this.preview.push(wx, wy, 0, col, {
          scale: sc,
          shimmer: kind.tier === 3 ? 1 : 0,
          alpha: i === 0 ? 1 : 0.7,
        });
      }
    });
    this.preview.end();
  }

  /** world position of the preview area (for HUD label placement) */
  previewAnchor(): [number, number] {
    const L = this.layout;
    return this.project(L.previewX, L.previewY + (L.landscape ? 2.0 : 1.4));
  }

  get isLandscape() {
    return this.layout.landscape;
  }
}
