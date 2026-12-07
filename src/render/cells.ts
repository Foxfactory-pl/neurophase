import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Colour per tier (index = tier). */
export const TIER_COLORS = ['#00eaff', '#ff2bd6', '#b4ff2e', '#ff7a1a'].map((c) => new THREE.Color(c));
export const tierColor = (tier: number) => TIER_COLORS[tier] ?? TIER_COLORS[0];

export const sharedUniforms = {
  uTime: { value: 0 },
  uBeatPulse: { value: 0 },
  uOverdrive: { value: 0 },
  uDanger: { value: 0 },
};

const vert = /* glsl */ `
  attribute vec4 aFx; // x: flash, y: shimmer, z: alpha, w: scale
  varying vec3 vLocal;
  varying vec3 vObjNormal;
  varying vec3 vViewNormal;
  varying vec3 vWorld;
  varying vec3 vColor;
  varying vec4 vFx;
  void main() {
    vLocal = position;
    vObjNormal = normal;
    vColor = vec3(1.0);
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #endif
    vFx = aFx;
    vec3 p = position * aFx.w;
    vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    vViewNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const frag = /* glsl */ `
  uniform float uTime;
  uniform float uBeatPulse;
  uniform float uOverdrive;
  uniform float uDanger;
  uniform float uGhost;
  uniform float uIntensity;
  varying vec3 vLocal;
  varying vec3 vObjNormal;
  varying vec3 vViewNormal;
  varying vec3 vWorld;
  varying vec3 vColor;
  varying vec4 vFx;

  vec3 hueShift(vec3 c, float h) {
    const vec3 k = vec3(0.57735);
    float ca = cos(h);
    return c * ca + cross(k, c) * sin(h) + k * dot(k, c) * (1.0 - ca);
  }

  void main() {
    vec3 a = abs(vLocal);
    vec3 n = abs(vObjNormal);
    float e;
    if (n.x > n.y && n.x > n.z) e = 0.5 - max(a.y, a.z);
    else if (n.y > n.z) e = 0.5 - max(a.x, a.z);
    else e = 0.5 - max(a.x, a.y);
    e = max(e, 0.0);

    float edge = smoothstep(0.11, 0.0, e);
    float edgeHot = smoothstep(0.035, 0.0, e);
    float fres = pow(1.0 - abs(vViewNormal.z), 2.0);
    vec3 col = vColor;
    if (vFx.y > 0.0) col = hueShift(col, sin(uTime * 2.0 + vWorld.x * 0.7 + vWorld.y * 0.5) * 1.2 * vFx.y);
    if (uOverdrive > 0.0) col = mix(col, hueShift(col, uTime * 1.5 + vWorld.y * 0.25), uOverdrive * 0.35);

    float scan = 0.5 + 0.5 * sin(vWorld.y * 5.0 - uTime * 5.0 + vWorld.x * 1.3);
    float face = 0.16 + 0.22 * uBeatPulse + 0.06 * scan;
    // inner diamond motif
    float dmd = abs(vLocal.x) + abs(vLocal.y) + abs(vLocal.z);
    float motif = smoothstep(0.03, 0.0, abs(fract(dmd * 3.0 - uTime * 0.6) - 0.5) - 0.42) * 0.25;

    vec3 c = col * (face + motif) + col * edge * 1.3 + mix(col, vec3(1.0), 0.4) * edgeHot * 0.5 + col * fres * 0.5;
    c *= uIntensity;
    c = mix(c, vec3(1.0, 0.25, 0.3) * (face + edge), uDanger * 0.25 * (0.5 + 0.5 * sin(uTime * 8.0)));
    c = mix(c, vec3(2.2), clamp(vFx.x, 0.0, 1.0));

    float alpha = vFx.z;
    if (uGhost > 0.5) {
      c = col * (edge * 1.1 + 0.05 + 0.12 * uBeatPulse);
      alpha *= 0.55 * (edge + 0.15);
    }
    gl_FragColor = vec4(c, alpha);
  }
`;

export function makeCellMaterial(opts: { ghost?: boolean; intensity?: number } = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      ...sharedUniforms,
      uGhost: { value: opts.ghost ? 1 : 0 },
      uIntensity: { value: opts.intensity ?? 1 },
    },
    transparent: true,
    depthWrite: !opts.ghost,
    blending: opts.ghost ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

const geom = new RoundedBoxGeometry(0.9, 0.9, 0.9, 2, 0.1);

/** InstancedMesh wrapper with per-instance colour and fx (flash, shimmer, alpha, scale). */
export class CellLayer {
  readonly mesh: THREE.InstancedMesh;
  private fx: THREE.InstancedBufferAttribute;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3(1, 1, 1);
  private p = new THREE.Vector3();
  count = 0;

  constructor(capacity: number, material: THREE.Material) {
    const g = geom.clone();
    this.fx = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.fx.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aFx', this.fx);
    this.mesh = new THREE.InstancedMesh(g, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  begin() {
    this.count = 0;
  }

  push(
    x: number, y: number, z: number, color: THREE.Color,
    fx: { flash?: number; shimmer?: number; alpha?: number; scale?: number; rotZ?: number } = {},
  ) {
    const i = this.count++;
    if (i >= this.mesh.instanceMatrix.count) return;
    this.p.set(x, y, z);
    if (fx.rotZ) this.q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), fx.rotZ);
    else this.q.identity();
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.setColorAt(i, color);
    this.fx.setXYZW(i, fx.flash ?? 0, fx.shimmer ?? 0, fx.alpha ?? 1, fx.scale ?? 1);
  }

  end() {
    this.mesh.count = Math.min(this.count, this.mesh.instanceMatrix.count);
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.fx.needsUpdate = true;
  }
}
