import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { BLOCK_PALETTE, isAnomalyTier, isSpecialTier, type BlockStyle } from '../game/blockStyle';

/** THREE colours for BLOCK_PALETTE (index = palette index). */
export const PALETTE_COLORS = BLOCK_PALETTE.map((c) => new THREE.Color(c));
export const paletteColor = (i: number) => PALETTE_COLORS[i] ?? PALETTE_COLORS[0];

/** Look of one block as the cell shader needs it. */
export interface CellLook {
  color: THREE.Color;
  /** index into TEXTURES, -1 for a plain block */
  texture: number;
  /**
   * 1 for special (exotic) blocks: extra glow + shimmer. Anomaly blocks use 1 < special <= 2.5:
   * glow strength = special - 1, plus the glitch flicker (see ANOMALY_GLOW_*).
   */
  special: number;
}

/** anomaly glow once settled in the stack / in the preview: calm, so the stack doesn't flood with green */
export const ANOMALY_GLOW_LOCKED = 1.1;
/** anomaly glow while falling: hot, and it cuts through the depth haze at the top of the well */
export const ANOMALY_GLOW_FALLING = 2.3;

export function lookOf(s: BlockStyle): CellLook {
  return { color: paletteColor(s.color), texture: s.texture, special: isSpecialTier(s.tier) ? 1 : isAnomalyTier(s.tier) ? ANOMALY_GLOW_LOCKED : 0 };
}

export const sharedUniforms = {
  uTime: { value: 0 },
  uBeatPulse: { value: 0 },
  /** continuous beat position (music clock) */
  uBeat: { value: 0 },
  uOverdrive: { value: 0 },
  uDanger: { value: 0 },
  /** level theme (theme.ts): colour the top of the well fades into, how much it darkens there, beat throb */
  uFogColor: { value: new THREE.Color().setRGB(0.08, 0.07, 0.2) },
  uFogDark: { value: 0.3 },
  uBeatGlow: { value: 1 },
};

type Uniform = { value: number };
/**
 * Uniforms that belong to one board rather than the whole scene (two boards in battle
 * each have their own danger, overdrive and hit blink). Materials built with a board's
 * set read that board's values; without one they fall back to sharedUniforms.
 */
export interface BoardUniforms {
  uDanger: Uniform;
  uOverdrive: Uniform;
  /** 0..1 red "you've been hit" blink (battle garbage) */
  uHit: Uniform;
}
export function makeBoardUniforms(): BoardUniforms {
  return { uDanger: { value: 0 }, uOverdrive: { value: 0 }, uHit: { value: 0 } };
}

const vert = /* glsl */ `
  attribute vec4 aFx; // x: flash, y: shimmer, z: alpha, w: scale
  attribute vec2 aMat; // x: texture index (-1 = none), y: special glow
  attribute vec2 aPow; // x: power 0..1 (0 = switched off), y: own animation clock (-1 = use uTime)
  varying vec2 vMat;
  varying vec2 vPow;
  uniform float uGlitch;
  uniform float uGlitchSeed;
  float gh(float n) { return fract(sin(n) * 43758.5453); }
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
    vMat = aMat;
    vPow = aPow;
    vec3 p = position * aFx.w;
    vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
    if (uGlitch > 0.0) {
      // horizontal slice tearing
      float band = floor(world.y * 5.0 + world.z * 2.0);
      float r = gh(band * 13.17 + uGlitchSeed);
      if (r > 1.0 - uGlitch * 0.7) world.x += (gh(band * 7.31 + uGlitchSeed * 1.7) - 0.5) * 1.4 * uGlitch;
    }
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
  uniform float uHit;
  uniform float uGhost;
  uniform float uIntensity;
  uniform float uFog;
  uniform float uGlitch;
  uniform float uGlitchSeed;
  uniform vec3 uFogColor;
  uniform float uFogDark;
  uniform float uBeatGlow;
  varying vec3 vLocal;
  varying vec3 vObjNormal;
  varying vec3 vViewNormal;
  varying vec3 vWorld;
  varying vec3 vColor;
  varying vec4 vFx;
  varying vec2 vMat;
  varying vec2 vPow;

  vec3 hueShift(vec3 c, float h) {
    const vec3 k = vec3(0.57735);
    float ca = cos(h);
    return c * ca + cross(k, c) * sin(h) + k * dot(k, c) * (1.0 - ca);
  }

  float gh(float n) { return fract(sin(n) * 43758.5453); }
  float gh2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  // Animated surface pattern on one face; uv in about [-0.45, 0.45].
  float texturePattern(float id, vec2 uv, vec3 local, float t, float seed) {
    if (id < 0.5) {                                   // diamond
      float dmd = abs(local.x) + abs(local.y) + abs(local.z);
      return smoothstep(0.03, 0.0, abs(fract(dmd * 3.0 - t * 0.6) - 0.5) - 0.42);
    } else if (id < 1.5) {                            // scanline
      return smoothstep(0.06, 0.0, abs(fract(uv.y * 4.0 - t * 1.2) - 0.5) - 0.42);
    } else if (id < 2.5) {                            // circuit traces with travelling pulses
      float l1 = smoothstep(0.025, 0.0, abs(uv.x + 0.15)) * step(uv.y, 0.15);
      float l2 = smoothstep(0.025, 0.0, abs(uv.y - 0.15)) * step(-0.15, uv.x);
      float l3 = smoothstep(0.025, 0.0, abs(uv.x - 0.2)) * step(-0.2, uv.y) * step(uv.y, 0.15);
      float p = fract(t * 0.7 + seed);
      float dot1 = smoothstep(0.07, 0.0, length(uv - vec2(-0.15, mix(-0.45, 0.15, p))));
      float dot2 = smoothstep(0.07, 0.0, length(uv - vec2(mix(-0.15, 0.45, fract(p + 0.5)), 0.15)));
      return (l1 + l2 + l3) * 0.6 + (dot1 + dot2) * 2.0;
    } else if (id < 3.5) {                            // ripple rings
      float r = length(uv);
      return smoothstep(0.05, 0.0, abs(fract(r * 3.5 - t * 0.8) - 0.5) - 0.43) * (1.0 - r * 1.2);
    } else if (id < 4.5) {                            // static
      float v = gh2(floor(uv * 5.0) + floor(t * 12.0) * 1.37 + seed);
      return smoothstep(0.6, 1.0, v) * 1.4;
    } else if (id < 5.5) {                            // diagonal stripes
      return smoothstep(0.08, 0.0, abs(fract((uv.x + uv.y) * 2.5 + t * 0.9) - 0.5) - 0.38);
    }
    vec2 g = fract(uv * 4.0 + 0.5) - 0.5;            // pulsing dot grid
    vec2 cell = floor(uv * 4.0 + 0.5);
    float a = 0.5 + 0.5 * sin(t * 4.0 - (cell.x + cell.y) * 0.9);
    return smoothstep(0.12 + 0.1 * a, 0.0, length(g)) * (0.4 + 0.8 * a);
  }

  void main() {
    // per-cell clock (slows to a stop when the cell powers down) and power level
    float T = vPow.y >= 0.0 ? vPow.y : uTime;
    float P = vPow.x;
    float beat = uBeatPulse * P * uBeatGlow;
    if (uGlitch > 0.0) {
      float r = gh(floor(vWorld.y * 14.0 + vWorld.z * 4.0) * 3.31 + uGlitchSeed);
      if (r < uGlitch * 0.28) discard;
    }
    vec3 a = abs(vLocal);
    vec3 n = abs(vObjNormal);
    float e;
    if (n.x > n.y && n.x > n.z) e = 0.5 - max(a.y, a.z);
    else if (n.y > n.z) e = 0.5 - max(a.x, a.z);
    else e = 0.5 - max(a.x, a.y);
    e = max(e, 0.0);

    vec2 fuv;
    if (n.x > n.y && n.x > n.z) fuv = vLocal.yz;
    else if (n.y > n.z) fuv = vLocal.xz;
    else fuv = vLocal.xy;
    float edge = smoothstep(0.11, 0.0, e);
    float edgeHot = smoothstep(0.035, 0.0, e);
    float fres = pow(1.0 - abs(vViewNormal.z), 2.0);
    vec3 col = vColor;
    // shimmer stays within the warm band so specials never drift toward the cool palette
    if (vFx.y > 0.0) col = hueShift(col, (0.5 + 0.5 * sin(T * 2.0 + vWorld.x * 0.7 + vWorld.y * 0.5)) * 0.3 * vFx.y);
    if (uOverdrive > 0.0) col = mix(col, hueShift(col, T * 1.5 + vWorld.y * 0.25), uOverdrive * 0.35 * P);

    float scan = 0.5 + 0.5 * sin(vWorld.y * 5.0 - T * 5.0 + vWorld.x * 1.3);
    float face = 0.16 + 0.22 * beat + 0.06 * scan;
    float seed = gh(floor(vWorld.x + 0.5) * 7.13 + floor(vWorld.y + 0.5) * 3.71);
    float motif = vMat.x >= 0.0 ? texturePattern(vMat.x, fuv, vLocal, T, seed) * 0.3 : 0.0;

    vec3 c = col * (face + motif) + col * edge * 1.3 + mix(col, vec3(1.0), 0.4) * edgeHot * 0.5 + col * fres * 0.5;
    if (vMat.y > 0.0) {
      // special blocks: hot core, brighter rims, beat-synced throb -> strong bloom
      // exotic: exactly 1; anomaly: 1 < y, glow strength y - 1
      float glow = vMat.y > 1.001 ? vMat.y - 1.0 : vMat.y;
      float throb = 0.75 + 0.25 * sin(T * 4.0 + seed * 6.28) + 0.4 * beat;
      // saturate rather than whiten, so the warm hue survives the bloom
      vec3 hot = col * col * 1.15;
      c = c * (1.0 + 0.8 * glow) + hot * (0.3 + motif * 1.5 + edge * 0.8 + fres * 0.5) * throb * glow;
      if (vMat.y > 1.001) {
        // acid green blooms hard: a calm (settled) anomaly also sits darker than a hot one
        c *= 0.62 + 0.38 * clamp(glow, 0.0, 1.0);
        // anomaly: every now and then a cell stutters (channel swap / hot slice / dropout)
        float st = floor(T * 14.0);
        float r = gh(seed * 91.7 + st * 1.37);
        float band = step(0.5, fract(vLocal.y * 6.0 + gh(st + seed) * 3.0));
        if (r > 0.94) c = c.brg * 1.4;
        else if (r > 0.9) c = mix(c, vec3(1.6), 0.5 * band);
        else if (r < 0.03) c *= 0.25;
      }
    }
    c *= uIntensity;
    c = mix(c, vec3(1.0, 0.25, 0.3) * (face + edge), uDanger * P * 0.25 * (0.5 + 0.5 * sin(T * 8.0)));
    if (uHit > 0.0) c = mix(c, vec3(1.7, 0.04, 0.05) * (0.35 + face + edge * 1.6), uHit * 0.75 * P);
    if (P < 1.0) {
      // switching off like a bulb: a warm filament glow on the rims while it dies, then dark glass
      vec3 dead = col * (0.03 + edge * 0.05 + fres * 0.04) + vec3(0.01, 0.01, 0.02);
      c = mix(dead, c, P) + vec3(1.0, 0.45, 0.15) * (edge * 0.9 + 0.1) * P * (1.0 - P) * 1.2;
    }
    c = mix(c, vec3(2.2), clamp(vFx.x, 0.0, 1.0));

    if (uGlitch > 0.0) {
      float band = floor(vWorld.y * 14.0 + vWorld.z * 4.0);
      float r = gh(band * 5.77 + uGlitchSeed * 0.37);
      if (r > 1.0 - uGlitch * 0.35) c = mix(c, vec3(1.8), 0.7);           // hot slice
      else if (r < uGlitch * 0.45) c = c.gbr * 1.3;                         // channel swap
      float scan = step(0.5, fract(vWorld.y * 22.0 + uTime * 37.0));
      c *= 1.0 - uGlitch * 0.35 * scan;
    }

    // depth haze: the far (top) end of the leaning well sinks into mist
    float fog = smoothstep(-0.3, -7.0, vWorld.z) * uFog;
    // a hot (falling) anomaly shines through the haze
    if (vMat.y > 1.001) fog *= 1.0 - 0.7 * clamp(vMat.y - 1.1, 0.0, 1.0);
    c = mix(c, uFogColor * (0.6 + 0.4 * face), fog * 0.55);
    c *= 1.0 - fog * uFogDark;

    float alpha = vFx.z;
    if (uGhost > 0.5) {
      c = col * (edge * 1.1 + 0.05 + 0.12 * uBeatPulse);
      alpha *= 0.55 * (edge + 0.15);
    }
    gl_FragColor = vec4(c, alpha);
  }
`;

export function makeCellMaterial(opts: { ghost?: boolean; intensity?: number; fog?: number; board?: BoardUniforms } = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      ...sharedUniforms,
      uHit: { value: 0 },
      ...opts.board,
      uGhost: { value: opts.ghost ? 1 : 0 },
      uIntensity: { value: opts.intensity ?? 1 },
      uFog: { value: opts.fog ?? 1 },
      uGlitch: { value: 0 },
      uGlitchSeed: { value: 0 },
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
  private mat: THREE.InstancedBufferAttribute;
  private pow: THREE.InstancedBufferAttribute;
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
    this.mat = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    this.mat.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aMat', this.mat);
    this.pow = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    this.pow.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPow', this.pow);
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
    fx: {
      flash?: number; shimmer?: number; alpha?: number; scale?: number; rotZ?: number; texture?: number; glow?: number;
      /** 0..1, 0 = switched off (dark, no animation glow) */
      power?: number;
      /** own animation clock in seconds; omitted = the shared uTime */
      time?: number;
    } = {},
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
    this.mat.setXY(i, fx.texture ?? -1, fx.glow ?? 0);
    this.pow.setXY(i, fx.power ?? 1, fx.time ?? -1);
  }

  /** push() for a real block: colour, texture, shimmer and glow come from its look. */
  pushLook(
    x: number, y: number, z: number, look: CellLook,
    fx: { flash?: number; alpha?: number; scale?: number; rotZ?: number; power?: number; time?: number } = {},
  ) {
    this.push(x, y, z, look.color, { ...fx, shimmer: Math.min(1, look.special), glow: look.special, texture: look.texture });
  }

  end() {
    this.mesh.count = Math.min(this.count, this.mesh.instanceMatrix.count);
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.fx.needsUpdate = true;
    this.mat.needsUpdate = true;
    this.pow.needsUpdate = true;
  }
}
