import * as THREE from 'three';

/**
 * Full-screen hyperspace tunnel / nebula. Reacts to beat, bass energy, overdrive and danger.
 */
const vert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.9999, 1.0);
  }
`;

const frag = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uTravel;
  uniform float uAspect;
  uniform float uBeatPulse;
  uniform float uBass;
  uniform float uOverdrive;
  uniform float uDanger;
  uniform float uProgress;
  uniform int uOctaves;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { if (i >= uOctaves) break; v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
    return v;
  }
  vec3 pal(float t, vec3 a, vec3 b, vec3 c, vec3 d) { return a + b * cos(6.28318 * (c * t + d)); }

  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    p.y += 0.08;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // tunnel coordinates
    float z = 0.35 / (r + 0.02) + uTravel;
    float twist = ang / 6.28318 + 0.08 * sin(z * 0.5 + uTime * 0.3) * (0.4 + uOverdrive);

    // rings + spokes
    float rings = pow(0.5 + 0.5 * sin(z * 6.2832 * 0.5), 40.0);
    float spokesN = 12.0 + floor(uProgress * 4.0) * 4.0;
    float spokes = pow(0.5 + 0.5 * sin(twist * 6.2832 * spokesN), 60.0);
    float grid = max(rings, spokes) * smoothstep(0.02, 0.35, r);

    // nebula
    vec2 q = vec2(cos(ang) * 1.6, sin(ang) * 1.6 + z * 0.25);
    float n = fbm(q + vec2(0.0, uTime * 0.05));
    float n2 = fbm(q * 2.0 - vec2(uTime * 0.07, 0.0) + n);

    float hue = 0.62 + 0.15 * sin(uTime * 0.05) + uOverdrive * (0.25 * sin(uTime * 0.7)) + uProgress * 0.12;
    vec3 colA = pal(hue + n2 * 0.3, vec3(0.5), vec3(0.5), vec3(1.0), vec3(0.0, 0.33, 0.67));
    vec3 colB = pal(hue + 0.35 + n * 0.2, vec3(0.5), vec3(0.5), vec3(1.0, 1.0, 0.5), vec3(0.8, 0.9, 0.3));

    vec3 col = vec3(0.012, 0.006, 0.03);
    col += colA * pow(n2, 3.0) * (0.10 + 0.18 * uBass + 0.15 * uOverdrive) * smoothstep(0.0, 0.6, r);
    col += colB * grid * (0.035 + 0.07 * uBeatPulse + 0.12 * uOverdrive) * smoothstep(1.2, 0.1, r);

    // star streaks
    vec2 sp = vec2(twist * 90.0, z * 3.0);
    vec2 cell = floor(sp);
    float h = hash(cell);
    float star = step(0.985 - uOverdrive * 0.02, h) * smoothstep(0.5, 0.0, abs(fract(sp.x) - 0.5)) * smoothstep(0.9, 0.0, fract(sp.y));
    col += vec3(0.7, 0.85, 1.0) * star * smoothstep(0.05, 0.5, r) * (0.35 + 0.5 * uBass);

    // center glow (the "core")
    col += colB * 0.03 / (r * 6.0 + 0.4) * (0.4 + uBeatPulse * 0.8 + uOverdrive);

    // danger: red throb from the edges
    col = mix(col, col * 0.6 + vec3(0.25, 0.0, 0.03) * (0.5 + 0.5 * sin(uTime * 6.0)), uDanger * smoothstep(0.2, 0.9, r));

    // vignette
    col *= smoothstep(1.25, 0.25, r);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export class Background {
  readonly mesh: THREE.Mesh;
  readonly uniforms = {
    uTime: { value: 0 },
    uTravel: { value: 0 },
    uAspect: { value: 1 },
    uBeatPulse: { value: 0 },
    uBass: { value: 0 },
    uOverdrive: { value: 0 },
    uDanger: { value: 0 },
    uProgress: { value: 0 },
    /** nebula noise detail: 5 = full, 2 = simple */
    uOctaves: { value: 5 },
  };

  constructor() {
    const g = new THREE.PlaneGeometry(2, 2);
    const m = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: this.uniforms,
      depthWrite: false,
      depthTest: false,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
  }
}
