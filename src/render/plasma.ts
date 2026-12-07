import * as THREE from 'three';
import type { Particles } from './particles';

/** white-hot core with an ionised blue/violet fringe (HDR, so bloom catches the core) */
const CORE = new THREE.Color(2.6, 2.6, 2.8);
const ICE = new THREE.Color(1.3, 1.9, 2.6);
const CYAN = new THREE.Color(0.5, 1.5, 2.4);
const VIOLET = new THREE.Color(1.2, 0.7, 2.4);

/** seconds a column's beam stays visible */
export const PLASMA_LIFE = 0.5;
/** seconds the impact flare stays visible */
const FLARE_LIFE = 0.28;

const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`;
const BEAM_FRAG = /* glsl */ `
  uniform float uT, uK, uSeed, uLen;
  varying vec2 vUv;
  float h(float n){ return fract(sin(n) * 43758.5453); }
  void main(){
    float t = uT;
    // the bolt is fired from the top (y = 1) and reaches the impact (y = 0) in ~0.06s
    float reach = smoothstep(0.0, 0.06, t);
    float y = vUv.y;
    float front = 1.0 - reach;
    if (y < front) discard;
    // wide and violent at first, then collapsing to a thin white filament
    float width = mix(0.75, 0.16, smoothstep(0.05, 0.4, t));
    float x = abs(vUv.x - 0.5) * 2.0;
    // the filament writhes a little along its length
    x = abs(x + (h(floor(y * uLen * 2.0) + floor(t * 40.0) + uSeed) - 0.5) * 0.18 * smoothstep(0.08, 0.2, t));
    float core = exp(-pow(x / (width * 0.32), 2.0) * 2.0);
    float glow = exp(-pow(x / width, 2.0) * 1.5);
    // energy pulses streaming down the beam
    float flow = 0.7 + 0.3 * sin(y * uLen * 2.6 + t * 75.0);
    float flicker = 0.82 + 0.18 * h(floor(t * 60.0) + uSeed);
    float fade = 1.0 - smoothstep(0.12, ${PLASMA_LIFE.toFixed(2)}, t);
    // blinding head while the bolt is still travelling
    float head = exp(-pow((y - front) * uLen * 1.4, 2.0)) * (1.0 - smoothstep(0.05, 0.1, t));
    vec3 c = vec3(2.6, 2.6, 2.8) * core * 1.4 + vec3(0.5, 1.4, 2.4) * glow * flow * 0.8;
    c += vec3(3.0) * head * glow;
    gl_FragColor = vec4(c * fade * flicker * uK, 1.0);
  }`;
const FLARE_FRAG = /* glsl */ `
  uniform float uT, uK;
  varying vec2 vUv;
  void main(){
    float k = uT / ${FLARE_LIFE.toFixed(2)};
    vec2 d = (vUv - 0.5) * 2.0;
    // a thin horizontal lens-flare streak with a round hot spot in the middle
    float streak = exp(-d.y * d.y * 40.0) * (1.0 - abs(d.x));
    float spot = exp(-dot(d * vec2(3.0, 1.5), d * vec2(3.0, 1.5)) * 3.0);
    vec3 c = vec3(1.4, 2.0, 2.8) * streak + vec3(3.0) * spot;
    gl_FragColor = vec4(c * (1.0 - k) * (1.0 - k) * uK, 1.0);
  }`;

interface Fx {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  t: number;
  life: number;
  /** flare only: grows sideways as it fades */
  grow?: number;
}

/**
 * Hard-drop "plasma cannon": a white-hot bolt fires down each column the piece
 * occupies, from where it was dropped to where it lands, then collapses into a
 * writhing filament. The impact throws a white splash, a lens-flare streak and
 * molten droplets. Lives in board space.
 */
export class PlasmaFx {
  private fx: Fx[] = [];
  /** unit plane anchored at its bottom edge */
  private beamGeo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  private flareGeo = new THREE.PlaneGeometry(1, 1);

  constructor(private parent: THREE.Object3D, private particles: Particles) {}

  /**
   * @param cols per affected column: world x, world y where the shot starts (top) and lands (bottom cell)
   * @param k strength 0..1 (from drop distance)
   * @param fx effects level (0 = reduced)
   */
  fire(cols: { x: number; top: number; bottom: number }[], k: number, tint: THREE.Color, fx: number) {
    if (!cols.length) return;
    const P = this.particles;
    for (const c of cols) {
      const gy = c.bottom - 0.5; // impact: underside of the piece in this column
      const top = Math.max(c.top + 0.5, gy + 1.5);
      const len = top - gy;

      // impact splash
      P.burst(c.x, gy + 0.2, 0.35, CORE, 4 + Math.round(3 * k), 5 + 3 * k, { life: 0.3, size: 0.45 });
      P.burst(c.x, gy + 0.25, 0.35, CYAN, 4 + Math.round(4 * k), 4 + 3 * k, { life: 0.5, size: 0.3 });
      // molten droplets thrown up and out, falling back down
      for (let i = 0; i < 5 + 7 * k; i++) {
        const dir = Math.random() < 0.5 ? -1 : 1;
        P.emit(c.x, gy + 0.1, 0.35, i % 3 === 0 ? VIOLET : i % 3 === 1 ? ICE : CORE, {
          vx: dir * (1 + Math.random() * 4), vy: 4 + Math.random() * 6 * (0.5 + k), spread: 0.6,
          life: 0.5 + 0.3 * Math.random(), size: 0.16 + 0.08 * Math.random(), drag: 1.2, gravity: -22,
        });
      }
      // sizzle racing along the landing row
      for (let i = 0; i < 4 + 4 * k; i++) {
        P.emit(c.x, gy + 0.05, 0.4, i % 2 ? ICE : CORE, {
          vx: (i % 2 ? 1 : -1) * (8 + Math.random() * 6), vy: 0, spread: 0.3,
          life: 0.25, size: 0.18, drag: 4, gravity: 0,
        });
      }
      // plasma shedding off the length of the beam
      for (let i = 0; i < 4 + len * 0.8; i++) {
        P.emit(c.x + (Math.random() - 0.5) * 0.3, gy + Math.random() * len, 0.3, Math.random() < 0.12 ? tint : Math.random() < 0.5 ? ICE : CYAN, {
          vx: (Math.random() - 0.5) * 3, vy: -1 - Math.random() * 3, spread: 0.4,
          life: 0.3 + 0.25 * Math.random(), size: 0.14, drag: 3, gravity: 0,
        });
      }
      // muzzle flash where the shot came from
      P.burst(c.x, top, 0.3, ICE, 3, 2.5, { life: 0.2, size: 0.35 });

      if (fx > 0) {
        const kk = (0.6 + 0.4 * k) * (0.5 + 0.5 * fx);
        const beamMat = new THREE.ShaderMaterial({
          uniforms: { uT: { value: 0 }, uK: { value: kk }, uSeed: { value: Math.random() * 100 }, uLen: { value: len } },
          vertexShader: VERT, fragmentShader: BEAM_FRAG,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        const beam = new THREE.Mesh(this.beamGeo, beamMat);
        beam.position.set(c.x, gy, 0.45);
        beam.scale.set(1.7, len, 1);
        beam.renderOrder = 5;
        this.add({ mesh: beam, mat: beamMat, t: 0, life: PLASMA_LIFE });

        const flareMat = new THREE.ShaderMaterial({
          uniforms: { uT: { value: 0 }, uK: { value: kk } },
          vertexShader: VERT, fragmentShader: FLARE_FRAG,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        const flare = new THREE.Mesh(this.flareGeo, flareMat);
        flare.position.set(c.x, gy, 0.55);
        flare.scale.set(3, 1.2, 1);
        flare.renderOrder = 6;
        this.add({ mesh: flare, mat: flareMat, t: 0, life: FLARE_LIFE, grow: 3 + 3 * k });
      }
    }
  }

  private add(f: Fx) {
    this.parent.add(f.mesh);
    this.fx.push(f);
  }

  update(dt: number) {
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.t += dt;
      f.mat.uniforms.uT.value = f.t;
      if (f.grow) f.mesh.scale.x = 3 + f.grow * (f.t / f.life);
      if (f.t >= f.life) {
        this.parent.remove(f.mesh);
        f.mat.dispose();
        this.fx.splice(i, 1);
      }
    }
  }

  dispose() {
    for (const f of this.fx) {
      this.parent.remove(f.mesh);
      f.mat.dispose();
    }
    this.fx = [];
    this.beamGeo.dispose();
    this.flareGeo.dispose();
  }
}
