import * as THREE from 'three';
import type { Game } from '../game/game';
import { Background } from './background';
import { Logo } from './logo';
import { sharedUniforms } from './cells';
import { PostFX } from './postfx';
import { CONFIG } from '../game/config';
import { gfx, GRAPHICS_PRESETS, type GraphicsSettings } from './graphics';
import { BoardView, type BoardHost, type PopupSink, type PreviewSlot } from './boardView';
import { ThemeDirector, themeState } from './theme';

export type { PopupSink };

/** gap between the two wells in battle, in cells */
const BATTLE_GAP = 6;

/**
 * Owns the scene, camera, post-processing and the screen-wide effects (shake, flash,
 * chromatic kick). Each Game on screen gets a BoardView; battle shows two side by side.
 */
export class GameRenderer implements BoardHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  private post: PostFX;
  private bg = new Background();
  private world = new THREE.Group();
  /** pivots on the bottom edge of the wells and leans them back */
  private tilt = new THREE.Group();
  private boards: BoardView[] = [];
  /** title logo, lying on the board plane; placed under the HTML `.logo` slot */
  readonly logo = new Logo();
  /** level look (classic / co-op): palette, board, background, effects, HUD colours */
  readonly theme = new ThemeDirector();
  /** board-space frame for the logo: centred like a single well, whatever the layout */
  private logoAnchor = new THREE.Group();
  /** camera at its resting pose (no drift/shake), for placing the logo */
  private restCam = new THREE.PerspectiveCamera();

  private shake = 0;
  private flash = 0;
  private flashColor = new THREE.Color();
  private chromaKick = 0;
  private travel = 0;
  time = 0;
  beat = 0;
  /** visual time scale: dips during the level-up slow motion */
  private timeScale = 1;
  private slowFx = 0;
  private landscape = false;
  private cellPx = 30;
  private camBase = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private pixelRatio = 1;
  /** 0..1 user setting scaling shake / aberration / warp / bloom */
  fxLevel = 1;
  private graphics: GraphicsSettings = { quality: 'high', ...GRAPHICS_PRESETS.high };

  constructor(
    canvas: HTMLCanvasElement,
    game: Game,
    readonly popups: PopupSink,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene.add(this.bg.mesh);
    this.scene.add(this.world);
    this.world.add(this.tilt);
    this.tilt.rotation.x = -THREE.MathUtils.degToRad(CONFIG.boardTiltDeg);
    this.tilt.add(this.logoAnchor);
    this.logoAnchor.add(this.logo.group);

    this.post = new PostFX(this.renderer, this.scene, this.camera);
    this.setGames([game]);
  }

  /** Show one board (solo, co-op). */
  setGame(game: Game) {
    this.setGames([game]);
  }

  /** Show these boards side by side (battle: two). Boards whose Game is unchanged are kept. */
  setGames(games: Game[]) {
    if (games.length === this.boards.length && games.every((g, i) => this.boards[i].game === g)) return;
    for (const b of this.boards) b.dispose();
    this.boards = games.map((g) => {
      const b = new BoardView(g, this, this.world);
      this.tilt.add(b.board);
      return b;
    });
    const H = this.boards[0].H;
    this.tilt.position.y = -H / 2;
    const n = this.boards.length;
    this.boards.forEach((b, i) => {
      const offset = n > 1 ? (i - (n - 1) / 2) * (b.W + BATTLE_GAP) : 0;
      b.board.position.set(offset, H / 2, 0);
    });
    this.logoAnchor.position.set(0, H / 2, 0);
    this.resize();
  }

  kick(k: { shake?: number; chroma?: number; flash?: number; flashColor?: THREE.ColorRepresentation }) {
    if (k.shake !== undefined) this.shake = Math.max(this.shake, k.shake);
    if (k.chroma !== undefined) this.chromaKick = Math.max(this.chromaKick, k.chroma);
    if (k.flash !== undefined && k.flash >= this.flash * 0.9) {
      this.flash = Math.max(this.flash, k.flash);
      if (k.flashColor !== undefined) this.flashColor.set(k.flashColor);
    }
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.pixelRatio = Math.max(0.5, Math.min(window.devicePixelRatio, 2) * this.graphics.resolution);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h, this.pixelRatio);
    this.bg.uniforms.uAspect.value = w / h;
    const aspect = w / h;
    this.camera.aspect = aspect;

    const landscape = aspect > 0.9;
    this.world.updateMatrixWorld(true);
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    this.camera.updateProjectionMatrix();

    let cx = 0, cy = 0, dist = 40;
    const place = () => {
      this.camera.position.set(cx, cy - 1.2, dist);
      this.camera.lookAt(cx, cy, 0);
      this.camera.updateMatrixWorld();
    };
    // where a world point appears, expressed as a point on the z=0 plane (for the untilted preview/HUD)
    const onZ0 = (v: THREE.Vector3) => {
      const n = v.clone().project(this.camera);
      const o = this.camera.position;
      const d = new THREE.Vector3(n.x, n.y, 0.5).unproject(this.camera).sub(o);
      return o.clone().addScaledVector(d, -o.z / d.z);
    };
    const battle = this.boards.length > 1;
    const pointsFor = (): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [];
      for (const b of this.boards) {
        const W = b.W, H = b.H;
        const bp = (x: number, y: number) => b.toWorld(x, y);
        pts.push(bp(-W / 2 - 0.6, -H / 2 - 0.9), bp(W / 2 + 0.6, -H / 2 - 0.9), bp(-W / 2 - 0.6, H / 2 + 0.6), bp(W / 2 + 0.6, H / 2 + 0.6));
        const tl = onZ0(bp(-W / 2, H / 2)), tr = onZ0(bp(W / 2, H / 2));
        const players = b.game.players.length;
        const ox = b.board.position.x;
        if (battle) {
          // one queue each, running left→right above its own well; room below for the tag
          b.previews = [{ x: tl.x + 1.2, y: tl.y + 1.6, scale: 0.42, step: 2.4, horizontal: true }];
          pts.push(new THREE.Vector3(ox - (W + 1.4) / 2, tl.y + 1.6 + 4.6, 0), new THREE.Vector3(ox + (W + 1.4) / 2, tl.y + 1.6 + 4.6, 0));
          pts.push(bp(0, -H / 2 - 3.2));
        } else if (players > 1) {
          // shared board: each player's queue runs left→right above their own spawn lane
          b.previews = [];
          for (let i = 0; i < players; i++) {
            const laneL = tl.x + ((tr.x - tl.x) * i) / players;
            b.previews.push({ x: laneL + 1.2, y: tl.y + 1.6, scale: 0.42, step: 2.4, horizontal: true });
          }
          pts.push(new THREE.Vector3(-(W + 1.4) / 2, tl.y + 1.6 + 4.6, 0), new THREE.Vector3((W + 1.4) / 2, tl.y + 1.6 + 4.6, 0));
          if (landscape) pts.push(new THREE.Vector3(-(W + 16) / 2, 0, 0), new THREE.Vector3((W + 16) / 2, 0, 0)); // room for the HTML HUD
        } else if (landscape) {
          b.previews = [{ x: tr.x + 2.4, y: tr.y - 2.5, scale: 0.62, step: 3.6, horizontal: false }];
          pts.push(new THREE.Vector3(-(W + 16) / 2, 0, 0), new THREE.Vector3((W + 16) / 2, 0, 0)); // room for the HTML HUD
          pts.push(new THREE.Vector3(0, tr.y + 1.2, 0));
        } else {
          b.previews = [{ x: tl.x + 1.2, y: tl.y + 1.6, scale: 0.42, step: 2.4, horizontal: true }];
          pts.push(new THREE.Vector3(-(W + 1.4) / 2, tl.y + 1.6 + 4.6, 0), new THREE.Vector3((W + 1.4) / 2, tl.y + 1.6 + 4.6, 0));
        }
      }
      return pts;
    };
    const fits = (pts: THREE.Vector3[]) => {
      place();
      for (const p of pts) {
        const n = p.clone().project(this.camera);
        if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1 || n.z > 1) return false;
      }
      return true;
    };
    for (let iter = 0; iter < 5; iter++) {
      place();
      const pts = pointsFor();
      // fit distance
      let lo = 5, hi = 200;
      for (let i = 0; i < 24; i++) {
        dist = (lo + hi) / 2;
        if (fits(pts)) hi = dist;
        else lo = dist;
      }
      dist = hi;
      place();
      // recentre vertically on the content
      let minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        const n = p.clone().project(this.camera);
        minY = Math.min(minY, n.y);
        maxY = Math.max(maxY, n.y);
      }
      cy += ((minY + maxY) / 2) * Math.tan(vfov / 2) * dist;
    }
    place();
    pointsFor();
    this.landscape = landscape;
    this.camBase.copy(this.camera.position);
    this.restCam.copy(this.camera);
    this.logo.invalidate();
    this.lookAt.set(cx, cy, 0);
    // pixel size of one cell at z=0
    this.cellPx = h / (2 * Math.tan(vfov / 2) * dist);
    for (const b of this.boards) b.particles.setScale(this.cellPx * dist * this.pixelRatio);
  }

  /** Apply graphics quality settings (resolution, post passes, background, particles, haze). */
  applyGraphics(g: GraphicsSettings) {
    const resChanged = g.resolution !== this.graphics.resolution;
    this.graphics = { ...g };
    this.post.bloom.enabled = g.bloom;
    this.post.final.enabled = g.postfx;
    this.bg.mesh.visible = g.background !== 'off';
    this.bg.uniforms.uOctaves.value = g.background === 'full' ? 5 : 2;
    gfx.mist = g.mist;
    gfx.particleDensity = g.particles === 'high' ? 1 : g.particles === 'low' ? 0.35 : 0;
    if (resChanged) this.resize();
  }

  /** Size of one grid cell on screen in CSS px (for touch gestures). */
  get cellPixels() {
    return this.cellPx;
  }

  /** board-space point of the first board → screen px */
  project(wx: number, wy: number): [number, number] {
    return this.boards[0].project(wx, wy);
  }

  projectWorld(v: THREE.Vector3): [number, number] {
    v = v.clone().project(this.camera);
    return [((v.x + 1) / 2) * window.innerWidth, ((1 - v.y) / 2) * window.innerHeight];
  }

  // ── frame ────────────────────────────────────────────────
  update(dt: number, beat: number, bands: [number, number, number]) {
    const games = this.boards.map((b) => b.game);
    const slowTarget = games.some((g) => g.slowmo) ? 1 : 0;
    this.slowFx += (slowTarget - this.slowFx) * Math.min(1, dt * (slowTarget ? 12 : 3));
    this.timeScale = 1 - this.slowFx * 0.65;
    dt *= this.timeScale;
    this.time += dt;
    this.beat = beat;
    const frac = beat - Math.floor(beat);
    const pulse = Math.exp(-frac * 5);

    this.theme.update(dt);
    for (const b of this.boards) b.update(dt);
    const overdrive = Math.max(...this.boards.map((b) => b.overdrive));
    const danger = Math.max(...this.boards.map((b) => b.uniforms.uDanger.value));
    const progress = Math.max(...games.map((g) => g.progress));

    sharedUniforms.uTime.value = this.time;
    sharedUniforms.uBeatPulse.value = pulse;
    sharedUniforms.uBeat.value = beat;
    sharedUniforms.uOverdrive.value = overdrive;
    sharedUniforms.uDanger.value = danger;

    const bu = this.bg.uniforms;
    const speed = 0.25 + progress * 0.5 + overdrive * 1.2 + bands[0] * 0.4;
    this.travel += dt * speed;
    bu.uTime.value = this.time;
    bu.uTravel.value = this.travel;
    bu.uBeatPulse.value = pulse;
    bu.uBass.value = bands[0];
    bu.uOverdrive.value = overdrive;
    bu.uDanger.value = danger;
    bu.uProgress.value = progress;
    bu.uBeat.value = beat;
    const tb = themeState.bg;
    bu.uThemeMix.value = tb.themeMix;
    bu.uBase.value.copy(tb.base);
    bu.uColA.value.copy(tb.a);
    bu.uColB.value.copy(tb.b);
    bu.uPulse.value = tb.pulse;
    bu.uBubbles.value = tb.bubbles;
    bu.uShapes.value = tb.shapes;
    bu.uMono.value = tb.mono;
    bu.uInvert.value = tb.invert;

    this.logo.update(dt, this.restCam, this.logoAnchor, this.boards[0].H);

    // camera: slow drift + beat breathing + shake
    this.shake *= Math.exp(-dt * 7);
    const sh = this.shake * (0.3 + 0.7 * this.fxLevel);
    const drift = 0.25 + overdrive * 0.5;
    this.camera.position.set(
      this.camBase.x + Math.sin(this.time * 0.31) * drift + (Math.random() - 0.5) * sh,
      this.camBase.y + Math.cos(this.time * 0.23) * drift * 0.6 + (Math.random() - 0.5) * sh,
      this.camBase.z * (1 - pulse * 0.006 - overdrive * 0.02),
    );
    this.camera.lookAt(this.lookAt);
    this.camera.rotation.z += Math.sin(this.time * 0.17) * 0.01 * (1 + overdrive * 3);

    // post
    this.chromaKick *= Math.exp(-dt * 4);
    this.flash *= Math.exp(-dt * 5);
    const fu = this.post.final.uniforms;
    fu.uTime.value = this.time;
    fu.uChroma.value = (0.0015 + this.chromaKick * 0.004 + overdrive * 0.003 + pulse * 0.0008 + this.slowFx * 0.004) * this.fxLevel;
    fu.uWarp.value = (0.06 + overdrive * 0.12 + pulse * 0.03 + this.slowFx * 0.25) * this.fxLevel;
    fu.uFlash.value = this.flash;
    fu.uFlashColor.value.copy(this.flashColor);
    this.post.bloom.strength = (0.45 + (0.3 + pulse * 0.2 + overdrive * 0.45 + bands[0] * 0.15) * this.fxLevel) * themeState.bloom;

    // with both post passes off, skip the composer (and its render targets) entirely
    // a theme with no bloom (light side of level 5) skips the pass, as if it were switched off
    this.post.bloom.enabled = this.graphics.bloom && themeState.bloom > 0.01;
    if (this.post.bloom.enabled || this.post.final.enabled) this.post.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /** screen positions for each player's "NEXT" label, board by board */
  previewAnchors(): [number, number][] {
    return this.boards.flatMap((b) =>
      b.previews.map((L: PreviewSlot) => this.projectWorld(new THREE.Vector3(L.x, L.y + (L.horizontal ? 1.4 : 2.0), 0))),
    );
  }

  /** world position of player 1's preview area (for HUD label placement) */
  previewAnchor(): [number, number] {
    return this.previewAnchors()[0] ?? [0, 0];
  }

  /** screen x of the (first) well's left edge, vertically centred (for placing the HUD beside a wide board) */
  boardLeftEdge(): [number, number] {
    const b = this.boards[0];
    return b.project(-b.W / 2 - 0.4, 0);
  }

  /** screen point just under board `i`'s bottom edge, centred (battle name tags) */
  boardFoot(i: number): [number, number] {
    const b = this.boards[i] ?? this.boards[0];
    return b.project(0, -b.H / 2 - 0.9);
  }

  get isLandscape() {
    return this.landscape;
  }
}
