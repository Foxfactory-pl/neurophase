import * as THREE from 'three';

/**
 * Full-screen hyperspace tunnel / nebula. Reacts to beat, bass energy, overdrive and danger.
 * Level themes (theme.ts) recolour it and blend in extra layers: a club throb (uPulse), bubbles
 * rising in steps on the beat (uBubbles), bouncing colourful shapes (uShapes), greyscale (uMono)
 * and the white "negative" (uInvert).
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
  uniform float uBeat;
  uniform float uThemeMix;
  uniform vec3 uBase, uColA, uColB;
  uniform float uPulse, uBubbles, uShapes, uMono, uInvert;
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
  float sdTri(vec2 p, float r) {
    const float k = 1.7320508;
    p.x = abs(p.x) - r;
    p.y = p.y + r / k;
    if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
    p.x -= clamp(p.x, -2.0 * r, 0.0);
    return -length(p) * sign(p.y);
  }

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
    // theme colours are fully saturated (the original hues sit around 0.5): scale them down to match
    colA = mix(colA, uColA * (0.35 + 0.55 * n2), uThemeMix);
    colB = mix(colB, uColB * (0.45 + 0.35 * n), uThemeMix);

    vec3 col = mix(vec3(0.012, 0.006, 0.03), uBase, uThemeMix);
    col += colA * pow(n2, 3.0) * (0.10 + 0.18 * uBass + 0.15 * uOverdrive) * smoothstep(0.0, 0.6, r);
    col += colB * grid * (0.035 + 0.07 * uBeatPulse + 0.12 * uOverdrive) * smoothstep(1.2, 0.1, r);

    // star streaks
    vec2 sp = vec2(twist * 90.0, z * 3.0);
    vec2 cell = floor(sp);
    float h = hash(cell);
    float star = step(0.985 - uOverdrive * 0.02, h) * smoothstep(0.5, 0.0, abs(fract(sp.x) - 0.5)) * smoothstep(0.9, 0.0, fract(sp.y));
    col += mix(vec3(0.7, 0.85, 1.0), mix(uColA, vec3(1.0), 0.5), uThemeMix) * star * smoothstep(0.05, 0.5, r) * (0.35 + 0.5 * uBass);

    // center glow (the "core")
    col += colB * 0.03 / (r * 6.0 + 0.4) * (0.4 + uBeatPulse * 0.8 + uOverdrive);

    float fb = fract(uBeat);

    // club: the whole room throbs on the kick, a shock ring runs out from the core, dark in between
    if (uPulse > 0.001) {
      float bp = uBeatPulse * uBeatPulse;
      col *= mix(1.0, 0.35 + 1.1 * uBeatPulse, uPulse);
      col += colA * uPulse * bp * (0.10 + 0.30 * smoothstep(1.1, 0.0, r));
      float ringR = fb * 1.5;
      col += mix(colA, colB, 0.5) * uPulse * exp(-pow((r - ringR) * 10.0, 2.0)) * (1.0 - fb) * 0.45;
      // strobe-ish blink on every 4th beat
      col += colA * uPulse * step(mod(floor(uBeat), 4.0), 0.5) * step(fb, 0.08) * 0.25;
    }

    // toxic: bubbles that rise in a hop on every beat
    if (uBubbles > 0.001) {
      float hop = floor(uBeat) + smoothstep(0.0, 0.35, fb);
      vec2 bp2 = vUv * vec2(uAspect, 1.0);
      for (int L = 0; L < 3; L++) {
        float fl = float(L);
        float sc = 6.0 + fl * 5.0;
        vec2 g = bp2 * sc;
        float colId = floor(g.x);
        float sp = 0.25 + 0.5 * hash(vec2(colId, fl * 3.1));
        g.y -= hop * sp * (0.6 + fl * 0.25) + uTime * 0.04 * (1.0 + fl);
        vec2 id = floor(g);
        vec2 f = fract(g) - 0.5;
        float h2 = hash(id + fl * 7.0);
        if (h2 > 0.55) {
          vec2 o = (vec2(hash(id + 3.1), hash(id + 5.7)) - 0.5) * 0.45;
          float rad = 0.07 + 0.17 * hash(id + 9.3);
          float d = length(f - o);
          float body = smoothstep(rad, rad - 0.03, d);
          float rim = smoothstep(rad - 0.07, rad - 0.01, d) * body;
          float spec = smoothstep(rad * 0.35, 0.0, length(f - o + rad * 0.35));
          vec3 bc = mix(colA, colB, hash(id + 1.7));
          col += bc * (body * 0.12 + rim * 0.55 + spec * 0.5) * uBubbles * (0.45 + 0.8 * uBeatPulse) * (1.0 - fl * 0.25);
        }
      }
    }

    // candy: colourful shapes drifting, bouncing on the beat, turning a notch every beat
    if (uShapes > 0.001) {
      vec2 sp2 = vUv * vec2(uAspect, 1.0) * 4.5 + vec2(uTime * 0.12, uTime * 0.07);
      vec2 id = floor(sp2);
      vec2 f = fract(sp2) - 0.5;
      float h3 = hash(id);
      if (h3 > 0.3) {
        float dir = h3 > 0.65 ? 1.0 : -1.0;
        float ang2 = uTime * (h3 - 0.6) + (floor(uBeat) + smoothstep(0.0, 0.25, fb)) * 0.785 * dir;
        float ca = cos(ang2), sa = sin(ang2);
        vec2 q2 = f - (vec2(hash(id + 1.3), hash(id + 2.9)) - 0.5) * 0.3;
        q2 = vec2(ca * q2.x - sa * q2.y, sa * q2.x + ca * q2.y);
        float s = (0.13 + 0.09 * hash(id + 4.4)) * (1.0 + 0.4 * uBeatPulse);
        float kind = floor(hash(id + 8.8) * 4.0);
        float d;
        if (kind < 1.0) d = length(q2) - s;
        else if (kind < 2.0) { vec2 b = abs(q2) - vec2(s * 0.8); d = length(max(b, 0.0)) + min(max(b.x, b.y), 0.0); }
        else if (kind < 3.0) d = sdTri(q2, s);
        else d = abs(length(q2) - s) - s * 0.28;
        vec3 hc = 0.55 + 0.45 * cos(6.2831 * (h3 * 3.0 + uTime * 0.08 + vec3(0.0, 0.33, 0.67)));
        float fill = smoothstep(0.012, -0.012, d);
        float halo = exp(-max(d, 0.0) * 28.0);
        col = mix(col, hc * (0.28 + 0.3 * uBeatPulse), fill * uShapes * 0.75);
        col += hc * halo * uShapes * 0.12;
      }
    }

    // black & white
    col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114)) * 1.25), uMono);

    // danger: red throb from the edges
    col = mix(col, col * 0.6 + vec3(0.25, 0.0, 0.03) * (0.5 + 0.5 * sin(uTime * 6.0)), uDanger * smoothstep(0.2, 0.9, r));

    // vignette
    col *= smoothstep(1.25, 0.25, r);
    // the negative: near-white room with dark structure
    if (uInvert > 0.001) {
      vec3 neg = vec3(0.94) - min(col, vec3(1.0)) * 0.75;
      neg *= 0.9 + 0.1 * smoothstep(1.3, 0.3, r);
      neg = mix(neg, vec3(1.0, 0.35, 0.4), uDanger * smoothstep(0.2, 0.9, r) * (0.3 + 0.3 * sin(uTime * 6.0)));
      col = mix(col, neg, uInvert);
    }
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
    uBeat: { value: 0 },
    uThemeMix: { value: 0 },
    uBase: { value: new THREE.Color() },
    uColA: { value: new THREE.Color() },
    uColB: { value: new THREE.Color() },
    uPulse: { value: 0 },
    uBubbles: { value: 0 },
    uShapes: { value: 0 },
    uMono: { value: 0 },
    uInvert: { value: 0 },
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
