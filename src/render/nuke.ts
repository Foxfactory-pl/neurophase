import * as THREE from 'three';
import type { Particles } from './particles';

/** white-hot core → yellow → orange → deep red (HDR, so bloom catches the core) */
const CORE = new THREE.Color(2.6, 2.4, 2.0);
const YELLOW = new THREE.Color(2.0, 1.6, 0.55);
const ORANGE = new THREE.Color(1.9, 0.75, 0.12);
const RED = new THREE.Color(1.4, 0.22, 0.08);
const SMOKE = new THREE.Color(0.55, 0.28, 0.2);

/** seconds a column's stem stays visible */
export const NUKE_LIFE = 0.75;

const STEM_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`;
const STEM_FRAG = /* glsl */ `
  uniform float uT, uK, uSeed;
  varying vec2 vUv;
  float h(float n){ return fract(sin(n) * 43758.5453); }
  void main(){
    float t = uT;
    // the stem shoots up in the first ~0.1s, then thins out and cools from the top down
    float reach = smoothstep(0.0, 0.11, t);
    float y = vUv.y;
    if (y > reach) discard;
    float width = mix(0.55, 0.12, smoothstep(0.05, 0.7, t)) * (1.0 - 0.35 * y);
    float x = abs(vUv.x - 0.5) * 2.0;
    // turbulent edge: wobbles with height and time
    x += (h(floor(y * 14.0 + uT * 30.0) + uSeed) - 0.5) * 0.25 * (1.0 - t);
    float core = exp(-pow(x / max(0.02, width), 2.0) * 2.0);
    float fade = 1.0 - smoothstep(0.25, 1.0, t / ${NUKE_LIFE.toFixed(2)});
    // hotter near the ground, cooler near the cap; the whole thing cools over time
    float heat = clamp(1.0 - y * 0.8 - t * 1.6, 0.0, 1.0);
    vec3 c = mix(vec3(1.4, 0.22, 0.08), vec3(1.9, 0.75, 0.12), smoothstep(0.0, 0.45, heat));
    c = mix(c, vec3(2.6, 2.4, 2.0), smoothstep(0.55, 1.0, heat));
    // bright tip while it is still rising
    float tip = exp(-pow((reach - y) * 18.0, 2.0)) * (1.0 - smoothstep(0.08, 0.2, t));
    gl_FragColor = vec4(c * (core * fade + tip * 1.5 * core) * uK, 1.0);
  }`;

interface Stem {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  t: number;
}

/**
 * Hard-drop "nuke": a fireball where the piece lands in each of its columns, a glowing
 * stem shooting up each column, one mushroom cap billowing out over them, and a
 * shock ring racing sideways along the impact row. Lives in board space.
 */
export class NukeFx {
  private stems: Stem[] = [];
  private geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);

  constructor(private parent: THREE.Object3D, private particles: Particles) {}

  /**
   * @param cols per affected column: world x, world y of the piece's lowest and highest cell there
   * @param k strength 0..1 (from drop distance)
   * @param boardTop world y of the top of the well
   * @param fx effects level (0 = reduced)
   */
  fire(cols: { x: number; bottom: number; top: number }[], k: number, boardTop: number, tint: THREE.Color, fx: number) {
    if (!cols.length) return;
    const P = this.particles;
    const capRise = 2.2 + 3.8 * k;
    let minX = Infinity, maxX = -Infinity, capY = -Infinity;
    for (const c of cols) {
      minX = Math.min(minX, c.x);
      maxX = Math.max(maxX, c.x);
      capY = Math.max(capY, c.top + capRise);
    }
    capY = Math.min(capY, boardTop - 0.5);

    for (const c of cols) {
      const gy = c.bottom - 0.5; // ground zero: underside of the piece in this column
      // fireball
      P.burst(c.x, gy + 0.2, 0.3, CORE, 3 + Math.round(3 * k), 5 + 4 * k, { life: 0.35, size: 0.5 });
      P.burst(c.x, gy + 0.3, 0.3, YELLOW, 5 + Math.round(5 * k), 4 + 4 * k, { life: 0.55, size: 0.38 });
      P.burst(c.x, gy + 0.3, 0.3, ORANGE, 6 + Math.round(6 * k), 3 + 3 * k, { life: 0.8, size: 0.32 });
      // shock ring: hugging the impact row, racing outwards both ways
      for (let i = 0; i < 6 + 6 * k; i++) {
        const dir = i % 2 ? 1 : -1;
        P.emit(c.x, gy + 0.05, 0.35, i % 3 ? ORANGE : YELLOW, {
          vx: dir * (7 + Math.random() * 7) * (0.6 + 0.4 * k), vy: Math.random() * 0.8, spread: 0.4,
          life: 0.45, size: 0.22, drag: 3.2, gravity: 0,
        });
      }
      // stem: embers rising up the column toward the cap
      const stemH = capY - gy;
      for (let i = 0; i < 10 + 14 * k; i++) {
        const along = Math.random();
        P.emit(c.x + (Math.random() - 0.5) * 0.5, gy + along * stemH * 0.6, 0.25, along < 0.3 ? YELLOW : ORANGE, {
          vy: stemH * (1.1 + Math.random() * 1.2), spread: 0.5,
          life: 0.55 + 0.3 * Math.random(), size: 0.2 + 0.1 * Math.random(), drag: 2.4, gravity: 0,
        });
      }
      // a glowing stem mesh per column
      if (fx > 0) {
        const mat = new THREE.ShaderMaterial({
          uniforms: { uT: { value: 0 }, uK: { value: (0.55 + 0.45 * k) * (0.5 + 0.5 * fx) }, uSeed: { value: Math.random() * 100 } },
          vertexShader: STEM_VERT,
          fragmentShader: STEM_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const mesh = new THREE.Mesh(this.geo, mat);
        mesh.position.set(c.x, gy, 0.45);
        mesh.scale.set(1.6, stemH, 1);
        mesh.renderOrder = 5;
        this.parent.add(mesh);
        this.stems.push({ mesh, mat, t: 0 });
      }
    }

    // mushroom cap: a billowing roll spreading out over all the columns, curling down at the rim
    const cx = (minX + maxX) / 2;
    const halfW = (maxX - minX) / 2 + 0.6;
    const n = Math.round(26 + 34 * k);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      const out = Math.cos(a);
      const up = Math.sin(a);
      const sp = (2.2 + 2.6 * k) * (0.6 + Math.random() * 0.6);
      const col = Math.random() < 0.15 ? tint : i % 4 === 0 ? YELLOW : i % 4 === 1 ? RED : ORANGE;
      P.emit(cx + out * halfW * 0.6, capY + up * 0.35, 0.3, col, {
        vx: out * sp * 1.6, vy: up * sp * 0.6 + 0.8, vz: (Math.random() - 0.5) * 1.5, spread: 0.6,
        life: 0.8 + 0.5 * Math.random(), size: 0.3 + 0.2 * Math.random(), drag: 2.2, gravity: -1.6,
      });
    }
    // a hot core flash at the heart of the cap, and a few lingering dark-ember "smoke" puffs
    P.burst(cx, capY, 0.35, CORE, 4 + Math.round(4 * k), 2.5, { life: 0.35, size: 0.6 });
    for (let i = 0; i < 6 + 8 * k; i++) {
      P.emit(cx + (Math.random() - 0.5) * halfW * 2, capY + (Math.random() - 0.3), 0.2, SMOKE, {
        vy: 0.6, spread: 1.2, life: 1.2 + Math.random() * 0.6, size: 0.55, drag: 1.5, gravity: 0.3,
      });
    }
  }

  update(dt: number) {
    for (let i = this.stems.length - 1; i >= 0; i--) {
      const s = this.stems[i];
      s.t += dt;
      s.mat.uniforms.uT.value = s.t;
      if (s.t >= NUKE_LIFE) {
        this.parent.remove(s.mesh);
        s.mat.dispose();
        this.stems.splice(i, 1);
      }
    }
  }

  dispose() {
    for (const s of this.stems) {
      this.parent.remove(s.mesh);
      s.mat.dispose();
    }
    this.stems = [];
    this.geo.dispose();
  }
}
