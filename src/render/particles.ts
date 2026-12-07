import * as THREE from 'three';
import { gfx } from './graphics';

/** CPU-simulated additive particle pool (sparks, debris, streaks). */
export class Particles {
  readonly points: THREE.Points;
  private n: number;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private base: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private size: Float32Array;
  private alpha: Float32Array;
  private drag: Float32Array;
  private grav: Float32Array;
  private next = 0;
  /** false once every particle has died: update() then skips the loop and buffer uploads */
  private alive = false;
  private geo: THREE.BufferGeometry;

  constructor(capacity = 4000) {
    this.n = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.base = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.size = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 300 }, uNormal: { value: 0 } },
      vertexShader: /* glsl */ `
        uniform float uScale;
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNormal;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          float a = smoothstep(0.5, 0.0, r);
          a = a * a + smoothstep(0.12, 0.0, r);
          // additive glow normally; on a white background (inverted theme) plain alpha-blended dots
          gl_FragColor = uNormal > 0.5 ? vec4(vColor, min(1.0, a * vAlpha * 1.6)) : vec4(vColor * a * vAlpha * 1.6, 1.0);
        }
      `,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
  }

  /** inverted (light) theme: normal blending so dark particles show on white */
  setInverted(inv: boolean) {
    const m = this.points.material as THREE.ShaderMaterial;
    m.uniforms.uNormal.value = inv ? 1 : 0;
    m.blending = inv ? THREE.NormalBlending : THREE.AdditiveBlending;
  }

  setScale(px: number) {
    ((this.points.material as THREE.ShaderMaterial).uniforms.uScale.value as number) = px;
  }

  emit(
    x: number, y: number, z: number, color: THREE.Color,
    o: { vx?: number; vy?: number; vz?: number; spread?: number; life?: number; size?: number; drag?: number; gravity?: number } = {},
  ) {
    if (gfx.particleDensity < 1 && Math.random() >= gfx.particleDensity) return;
    this.alive = true;
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    const s = o.spread ?? 4;
    this.pos.set([x, y, z], i * 3);
    this.vel.set(
      [(o.vx ?? 0) + (Math.random() - 0.5) * s, (o.vy ?? 0) + (Math.random() - 0.5) * s, (o.vz ?? 0) + (Math.random() - 0.5) * s],
      i * 3,
    );
    this.col.set([color.r, color.g, color.b], i * 3);
    const life = (o.life ?? 0.8) * (0.6 + Math.random() * 0.6);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.base[i] = (o.size ?? 0.25) * (0.5 + Math.random());
    this.drag[i] = o.drag ?? 2.5;
    this.grav[i] = o.gravity ?? -6;
  }

  burst(x: number, y: number, z: number, color: THREE.Color, count: number, speed = 6, opts: { life?: number; size?: number } = {}) {
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2;
      const b = (Math.random() - 0.5) * Math.PI;
      const v = speed * (0.3 + Math.random() * 0.7);
      this.emit(x, y, z, color, {
        vx: Math.cos(a) * Math.cos(b) * v,
        vy: Math.sin(a) * Math.cos(b) * v,
        vz: Math.sin(b) * v * 0.6,
        spread: 0.5,
        life: opts.life ?? 0.9,
        size: opts.size ?? 0.28,
      });
    }
  }

  update(dt: number) {
    if (!this.alive) return;
    this.alive = false;
    const { pos, vel, life, maxLife } = this;
    for (let i = 0; i < this.n; i++) {
      if (life[i] <= 0) {
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      life[i] -= dt;
      this.alive = true;
      const k = Math.exp(-this.drag[i] * dt);
      vel[i * 3] *= k;
      vel[i * 3 + 1] = vel[i * 3 + 1] * k + this.grav[i] * dt;
      vel[i * 3 + 2] *= k;
      pos[i * 3] += vel[i * 3] * dt;
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      const t = Math.max(0, life[i] / maxLife[i]);
      this.alpha[i] = t * t;
      this.size[i] = this.base[i] * (0.4 + 0.6 * t);
    }
    for (const name of ['position', 'aSize', 'aAlpha', 'color']) this.geo.getAttribute(name).needsUpdate = true;
  }
}
