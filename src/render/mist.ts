import * as THREE from 'three';
import { sharedUniforms, type BoardUniforms } from './cells';
import { themeUniforms } from './theme';

/**
 * Drifting haze veil over the back (top) of the tilted well, so pieces appear
 * out of the distance. Lives in board space just in front of the cells.
 */
export class Mist {
  readonly mesh: THREE.Mesh;

  constructor(w: number, h: number, board?: BoardUniforms) {
    const pw = w + 0.2, ph = h + 1.2;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...sharedUniforms,
        uHit: { value: 0 },
        ...board,
        // level theme colours (shared objects, recoloured by ThemeDirector)
        uColor: themeUniforms.uMistColor,
        uGlow: themeUniforms.uMistGlow,
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime, uBeatPulse, uOverdrive, uDanger, uHit;
        uniform vec3 uColor, uGlow;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; }
          return v;
        }
        void main() {
          // density rises toward the far (top) end of the well
          float depth = smoothstep(0.1, 0.94, vUv.y);
          depth = pow(depth, 1.25);
          vec2 q = vUv * vec2(2.4, 4.0);
          float n = fbm(q + vec2(uTime * 0.04, -uTime * 0.11));
          n = mix(n, fbm(q * 1.7 - vec2(uTime * 0.07, uTime * 0.05)), 0.5);
          // soft edges so the veil never shows as a rectangle
          float side = smoothstep(0.0, 0.07, vUv.x) * smoothstep(1.0, 0.93, vUv.x);
          float cap = smoothstep(1.0, 0.9, vUv.y);
          float d = depth * (0.55 + 0.7 * n) * side * cap;
          float a = clamp(d * 0.8, 0.0, 0.75);
          vec3 glow = mix(uGlow, vec3(1.0, 0.2, 0.35), uDanger * 0.6);
          glow = mix(glow, 0.6 + 0.6 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + uTime * 0.3)), uOverdrive * 0.5);
          vec3 c = uColor + glow * (0.08 + 0.1 * uBeatPulse) * n * depth;
          c = mix(c, vec3(1.0, 0.02, 0.03) * (0.7 + 0.6 * n), uHit * 0.85);
          gl_FragColor = vec4(c, max(a, uHit * 0.35 * side * cap));
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), mat);
    this.mesh.position.set(0, 0.6, 0.75);
    this.mesh.renderOrder = 5;
  }
}
