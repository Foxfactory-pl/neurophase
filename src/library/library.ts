/**
 * Hidden reference page (/library.html): every shape, rule, mode, texture,
 * difficulty curve, combo value and constant, read straight from the game's
 * own modules so it can never drift from what the game actually does.
 */
import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/800.css';
import '@fontsource/rajdhani/500.css';
import '@fontsource/rajdhani/700.css';
import './library.css';
import * as THREE from 'three';
import { CONFIG } from '../game/config';
import { ANOMALY_FORMS, FAMILIES, TIER_NAMES } from '../game/shapes';
import { MODES } from '../game/modes';
import { tierProbabilities } from '../game/spawner';
import { KICKS } from '../game/game';
import {
  BLOCK_PALETTE, NORMAL_COLORS, SPECIAL_COLORS, ANOMALY_COLORS, TEXTURES, SPECIAL_TIER, ANOMALY_TIER, encodeCell,
} from '../game/blockStyle';
import { SFX_NAMES } from '../audio/audio';
import { MusicPlayer, layerGain, filterLift, type LayerDef, type MusicManifest, type MusicSignals } from '../audio/music';
import { CellLayer, makeCellMaterial, paletteColor, sharedUniforms } from '../render/cells';

// ── tiny DOM helpers ─────────────────────────────────────
type Child = Node | string | number | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const fmt = (n: number, d = 2) => (Number.isInteger(n) ? String(n) : n.toFixed(d));
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

function table(head: Child[], rows: Child[][], cls = '') {
  return h('div', { class: 'tablewrap' },
    h('table', { class: cls },
      h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
    ),
  );
}

const main = document.getElementById('lib')!;
const toc = document.getElementById('toc')!;
function section(id: string, title: string, blurb?: string) {
  const s = h('section', { id }, h('h2', {}, title), blurb ? h('p', { class: 'blurb' }, blurb) : null);
  main.append(s);
  toc.append(h('a', { href: `#${id}` }, title));
  return s;
}

// ── derived game maths (mirrors Game getters, driven by CONFIG) ──
const difficultyAt = (level: number) =>
  Math.min(CONFIG.maxDifficulty, (level - 1) / (CONFIG.levelForFullDifficulty - 1));
const comboWindowAt = (level: number) => {
  const t = Math.min(1, difficultyAt(level));
  return CONFIG.comboWindow.start + (CONFIG.comboWindow.end - CONFIG.comboWindow.start) * t;
};
const multiplierAt = (combo: number) =>
  combo <= 0 ? 1 : Math.min(CONFIG.comboMultMax, 1 + (combo - 1) * CONFIG.comboMultStep);
const decayAt = (combo: number) =>
  Math.max(CONFIG.comboDecayMin, 1 / (1 + (multiplierAt(combo) - 1) * CONFIG.comboDecayEase));

const TIER_COLOR = [NORMAL_COLORS[0], NORMAL_COLORS[4], NORMAL_COLORS[9], SPECIAL_COLORS[0], ANOMALY_COLORS[0]];
const tierChip = (t: number) =>
  h('span', { class: 'chip', style: `--c:${TIER_COLOR[t]}` }, `${t} · ${TIER_NAMES[t]}`);

/**
 * Spawn probability of one family at difficulty d (ignores the short anti-repeat penalty).
 * The anomaly is one extra pseudo-family (weight 1 in tier 4); pass 'anomaly' for it.
 */
function familyProb(id: string, d: number) {
  const ws = FAMILIES.map((f) => CONFIG.tierWeight(f.def.tier, d) * f.def.weight);
  const anomaly = CONFIG.tierWeight(ANOMALY_TIER, d);
  const total = ws.reduce((a, b) => a + b, 0) + anomaly;
  return (id === 'anomaly' ? anomaly : ws[FAMILIES.findIndex((f) => f.def.id === id)]) / total;
}

let bpm = 128;

// ═════════════════════════════════════════════════════════
// 1. Shapes
// ═════════════════════════════════════════════════════════
/**
 * One orientation at a time in a fixed square grid (side = the family's largest
 * extent, so a 2×3 piece sits in a 3×3 grid and the box never jumps on rotate).
 * Click rotates clockwise, right-click / shift-click rotates back; the mirror
 * button flips chirality when the family has one.
 */
function shapeViewer(f: (typeof FAMILIES)[number], color: string, size = 16) {
  const all = f.cycles.flat();
  const n = Math.max(...all.map((s) => Math.max(s.w, s.h)));
  const grid = h('div', {
    class: 'shape spin',
    style: `--c:${color};--s:${size}px;grid-template-columns:repeat(${n},var(--s));grid-template-rows:repeat(${n},var(--s))`,
  });
  const cells: HTMLElement[] = [];
  for (let i = 0; i < n * n; i++) grid.append((cells[i] = h('i')));
  const label = h('span', { class: 'orient' });
  let c = 0;
  let r = 0;
  const draw = () => {
    const sh = f.cycles[c][r];
    const ox = Math.floor((n - sh.w) / 2);
    const oy = Math.floor((n - sh.h) / 2);
    cells.forEach((el) => el.classList.remove('on'));
    for (const [x, y] of sh.cells) cells[(oy + y) * n + ox + x].classList.add('on');
    grid.title = sh.id;
    label.textContent = `r${r + 1}/${f.cycles[c].length}${f.cycles.length > 1 ? (c ? ' · mirrored' : '') : ''}`;
  };
  const turn = (dir: number) => {
    const len = f.cycles[c].length;
    r = (r + dir + len) % len;
    draw();
  };
  grid.addEventListener('click', (e) => turn(e.shiftKey ? -1 : 1));
  grid.addEventListener('contextmenu', (e) => (e.preventDefault(), turn(-1)));
  if (f.cycles[0].length < 2) grid.classList.add('still');
  const controls = h('div', { class: 'viewer-ctl' }, label);
  if (f.cycles.length > 1) {
    const mb = h('button', { title: 'mirror chirality' }, '⇋ mirror');
    mb.onclick = () => {
      c = 1 - c;
      r %= f.cycles[c].length;
      draw();
    };
    controls.append(mb);
  }
  draw();
  return h('div', { class: 'viewer' }, grid, controls);
}

function renderShapes() {
  const totalVariants = FAMILIES.reduce((n, f) => n + f.cycles.reduce((m, c) => m + c.length, 0), 0);
  const s = section('shapes', 'Shapes',
    `${FAMILIES.length} families, ${totalVariants} distinct orientations. Click a shape to rotate it clockwise (right-click / shift-click: back); "mirror" flips chirality. ` +
    'Spawn % is the chance of that family on a fresh pick at the given difficulty (the anti-repeat penalty is ignored).');
  const ds = [0, 0.5, 1, CONFIG.maxDifficulty];
  for (let tier = 0; tier <= 4; tier++) {
    const anomaly = tier === ANOMALY_TIER;
    const fams = anomaly ? ANOMALY_FORMS : FAMILIES.filter((f) => f.def.tier === tier);
    const wrap = h('div', { class: 'tier' }, h('h3', {}, tierChip(tier),
      h('small', {}, anomaly
        ? `${fams.length} forms of one shape-shifting piece (morphs every ${CONFIG.anomaly.morphBeats} beats, glitches ${CONFIG.anomaly.glitchBeats} beats before) · spawn ` +
          ds.map((d) => `d${fmt(d, 1)} ${pct(familyProb('anomaly', d))}`).join(' / ')
        : `${fams.length} families`)));
    const grid = h('div', { class: 'cards' });
    for (const f of fams) {
      const flags = [f.def.fixed && 'fixed', f.def.noMirror && 'no mirror'].filter(Boolean).join(', ');
      grid.append(h('div', { class: 'card' },
        h('div', { class: 'card-h' }, h('b', {}, f.def.id), h('span', {}, `w ${f.def.weight}`)),
        shapeViewer(f, TIER_COLOR[tier]),
        h('div', { class: 'meta' },
          `${f.cycles[0][0].cells.length} cell${f.cycles[0][0].cells.length > 1 ? 's' : ''} · ${f.cycles.reduce((m, c) => m + c.length, 0)} orient.${flags ? ' · ' + flags : ''}`),
        anomaly ? h('div', { class: 'probs' }) : h('div', { class: 'probs' }, ...ds.map((d) => h('span', { title: `difficulty ${d}` }, `d${fmt(d, 1)} `, h('b', {}, pct(familyProb(f.def.id, d)))))),
      ));
    }
    wrap.append(grid);
    s.append(wrap);
  }
}

// ═════════════════════════════════════════════════════════
// 2. Rules
// ═════════════════════════════════════════════════════════
function renderRules() {
  const s = section('rules', 'Rules', 'How a run plays out, with the numbers currently in CONFIG.');
  const c = CONFIG;
  const li = (...k: Child[]) => h('li', {}, ...k);
  s.append(h('div', { class: 'rules' },
    h('div', {}, h('h3', {}, 'Board & pieces'), h('ul', {},
      li(`Well is `, h('b', {}, `${c.boardW} × ${c.boardH}`), ` (mode can override). `, h('b', {}, c.previewCount), ' upcoming pieces previewed.'),
      li('Piece spawns centred at the top in orientation 0 of a random chirality. If blocked it tries one row higher; if still blocked: game over.'),
      li(`Rotation ${c.allowRotation ? 'enabled' : 'disabled'}. Rotation keeps the piece centred, then tries these wall kicks in order: `,
        h('code', {}, KICKS.map(([x, y]) => `(${x},${y})`).join(' '))),
      li('Locking any cell above the top of the well = game over.'),
    )),
    h('div', {}, h('h3', {}, 'Gravity & timing'), h('ul', {},
      li('Pieces fall one row per gravity tick; the tick is a number of ', h('b', {}, 'music beats'), ', so tempo ramps in the track speed the game up too.'),
      li('Grounded piece locks after ', h('b', {}, `max(lockBeats=${c.lockBeats}, gravityBeats)`), ' beats, counted from the tick it landed on.'),
      li('Next piece spawns on the next half beat, or on the next full beat after a line clear.'),
      li('Soft drop on a grounded piece locks it immediately.'),
    )),
    h('div', {}, h('h3', {}, 'Levels & difficulty'), h('ul', {},
      li('Level = 1 + floor(lines / ', h('b', {}, c.linesPerLevel), ').'),
      li('difficulty = min(', h('b', {}, c.maxDifficulty), ', (level − 1) / (', h('b', {}, c.levelForFullDifficulty), ' − 1)). It drives gravity, the tier mix and the overdrive window.'),
      li('Music progress = min(1, difficulty).'),
    )),
    h('div', {}, h('h3', {}, 'Scoring'), h('ul', {},
      li('Soft drop: ', h('b', {}, c.softDropPoints), ' per row. Hard drop: ', h('b', {}, c.hardDropPoints), ' per row fallen.'),
      li('Line clear: round(linePoints[rows] × level × multiplier).'),
      li('All clear (board empty after clear): +', h('b', {}, c.allClearBonus), ' × level (not multiplied).'),
    )),
    h('div', {}, h('h3', {}, 'Overdrive (combo)'), h('ul', {},
      li('Each cleared row adds 1 to combo and refills the timer to the full window.'),
      li('multiplier = min(', h('b', {}, c.comboMultMax), ', 1 + (combo − 1) × ', h('b', {}, c.comboMultStep), ').'),
      li('Timer melts in real time × decay rate = max(', h('b', {}, c.comboDecayMin), ', 1 / (1 + (mult − 1) × ', h('b', {}, c.comboDecayEase), ')).'),
      li('Hard drop during a live combo refills ', h('b', {}, c.hardDropComboRefill.perRow), ' s per row fallen, max ', h('b', {}, c.hardDropComboRefill.max), ' s, never above the window.'),
      li('combo ≥ ', h('b', {}, c.overdriveAt), ' = "in overdrive" (visual + music). Timer hits 0: combo resets.'),
    )),
    h('div', {}, h('h3', {}, 'Block looks'), h('ul', {},
      li('Each piece gets a random colour + texture. Tiers 0–2 use the cool palette, tier ', h('b', {}, SPECIAL_TIER), ' (exotic) the warm one, with extra glow and shimmer; tier ', h('b', {}, ANOMALY_TIER), ' (anomaly) acid green with glow and a glitch flicker.'),
      li('Board cells pack tier (3 bits), colour (6 bits), texture (3 bits), +1, e.g. tier 3 / colour 14 / texture 6 → ',
        h('code', {}, encodeCell({ tier: 3, color: 14, texture: 6 }))),
    )),
  ));
}

// ═════════════════════════════════════════════════════════
// 3. Difficulty waves: per-level progression
// ═════════════════════════════════════════════════════════
function tierBar(probs: number[]) {
  return h('div', { class: 'bar' }, ...probs.map((p, t) =>
    h('i', { style: `width:${p * 100}%;background:${TIER_COLOR[t]}`, title: `${TIER_NAMES[t]} ${pct(p)}` })));
}

function tierChart() {
  const W = 680, H = 220, P = 34;
  const dMax = CONFIG.maxDifficulty;
  const N = 140;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W + 40} ${H}`);
  svg.setAttribute('class', 'chart');
  const x = (d: number) => P + (d / dMax) * (W - P * 2);
  const y = (p: number) => H - P - p * (H - P * 2);
  const add = (tag: string, a: Record<string, string | number>, text?: string) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
    if (text) e.textContent = text;
    svg.append(e);
  };
  for (let p = 0; p <= 1; p += 0.25) {
    add('line', { x1: P, x2: W - P, y1: y(p), y2: y(p), class: 'grid' });
    add('text', { x: P - 6, y: y(p) + 4, 'text-anchor': 'end' }, `${p * 100}%`);
  }
  for (let d = 0; d <= dMax + 1e-9; d += 0.2) {
    add('line', { x1: x(d), x2: x(d), y1: P, y2: H - P, class: 'grid' });
    add('text', { x: x(d), y: H - P + 16, 'text-anchor': 'middle' }, fmt(d, 1));
  }
  add('line', { x1: x(1), x2: x(1), y1: P, y2: H - P, class: 'mark' });
  for (let t = 0; t < 5; t++) {
    const pts: string[] = [];
    for (let i = 0; i <= N; i++) {
      const d = (i / N) * dMax;
      pts.push(`${x(d).toFixed(1)},${y(tierProbabilities(d)[t]).toFixed(1)}`);
    }
    add('polyline', { points: pts.join(' '), fill: 'none', stroke: TIER_COLOR[t], 'stroke-width': 2.2 });
  }
  // end-of-line labels, nudged apart so close curves stay readable
  const ends = [0, 1, 2, 3, 4].map((t) => ({ t, y: y(tierProbabilities(dMax)[t]) + 4 })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 12);
  for (const e of ends) add('text', { x: W - P + 4, y: e.y, fill: TIER_COLOR[e.t] }, TIER_NAMES[e.t]);
  add('text', { x: W / 2, y: H - 4, 'text-anchor': 'middle' }, 'difficulty →');
  return svg;
}

function renderWaves() {
  const s = section('waves', 'Difficulty waves',
    `Per-level progression. Rows/s is at ${bpm} BPM (first tempo point of the music manifest); the track's tempo map scales it.`);
  s.append(h('h3', {}, 'Tier mix vs difficulty'), tierChart());
  const rows: Child[][] = [];
  const lastLevel = Math.ceil(CONFIG.maxDifficulty * (CONFIG.levelForFullDifficulty - 1)) + 3;
  let prevG = -1;
  for (let L = 1; L <= lastLevel; L++) {
    const d = difficultyAt(L);
    const g = CONFIG.gravityBeats(d);
    const probs = tierProbabilities(d);
    rows.push([
      h('b', {}, L),
      `${(L - 1) * CONFIG.linesPerLevel}+`,
      fmt(d, 3),
      h('span', { class: g !== prevG ? 'hot' : '' }, fmt(g)),
      fmt(bpm / 60 / g, 2),
      fmt(Math.max(CONFIG.lockBeats, g) * 60 / bpm, 2) + ' s',
      fmt(comboWindowAt(L), 2) + ' s',
      tierBar(probs),
      ...probs.map(pct),
    ]);
    prevG = g;
  }
  s.append(h('h3', {}, 'Level table'), table(
    ['Lvl', 'Lines', 'Difficulty', 'Gravity beats', 'Rows/s', 'Lock delay', 'Combo window', 'Tier mix', ...TIER_NAMES],
    rows, 'num'));
}

// ═════════════════════════════════════════════════════════
// 4. Combo / overdrive
// ═════════════════════════════════════════════════════════
function renderCombo() {
  const s = section('combo', 'Combo & overdrive',
    'Lifetime = how long the combo survives with no further clears (window ÷ decay rate). Line points columns are for level 1; multiply by level.');
  const lvlFull = CONFIG.levelForFullDifficulty;
  const rows: Child[][] = [];
  const maxCombo = Math.ceil((CONFIG.comboMultMax - 1) / CONFIG.comboMultStep) + 3;
  for (let c = 0; c <= maxCombo; c++) {
    const m = multiplierAt(c);
    const r = decayAt(c);
    rows.push([
      h('b', {}, c),
      h('span', { class: c >= CONFIG.overdriveAt ? 'hot' : '' }, `×${fmt(m, 1)}`),
      fmt(r, 3),
      c ? fmt(comboWindowAt(1) / r, 2) + ' s' : '–',
      c ? fmt(comboWindowAt(lvlFull) / r, 2) + ' s' : '–',
      ...CONFIG.linePoints.slice(1).map((p) => Math.round(p * m)),
    ]);
  }
  s.append(table(
    ['Combo', 'Multiplier', 'Decay rate', 'Lifetime lvl 1', `Lifetime lvl ${lvlFull}+`, ...CONFIG.linePoints.slice(1).map((_, i) => `${i + 1} row${i ? 's' : ''}`)],
    rows, 'num'));

  const lv = [1, 2, 5, 10, 15, 20];
  s.append(h('h3', {}, 'Line points × level (no combo)'), table(
    ['Rows', ...lv.map((l) => `Lvl ${l}`)],
    [
      ...CONFIG.linePoints.map((p, rws) => [h('b', {}, rws), ...lv.map((l) => p * l)] as Child[]).slice(1),
      [h('b', {}, 'all clear'), ...lv.map((l) => `+${CONFIG.allClearBonus * l}`)],
    ], 'num'));
}

// ═════════════════════════════════════════════════════════
// 5. Textures & palette (rendered with the real cell shader)
// ═════════════════════════════════════════════════════════
function renderTextures() {
  const s = section('textures', 'Textures & palette',
    'Live cubes drawn with the in-game cell shader. Columns: a spread of normal colours, then special (exotic) colours with glow + shimmer.');
  const controls = h('div', { class: 'controls' });
  const mk = (label: string, key: 'uOverdrive' | 'uDanger' | 'beat' | 'spin') => {
    const cb = h('input', { type: 'checkbox' });
    if (key === 'beat' || key === 'spin') cb.checked = true;
    controls.append(h('label', {}, cb, ' ', label));
    return cb;
  };
  const cbBeat = mk('beat pulse', 'beat');
  const cbSpin = mk('spin', 'spin');
  const cbOd = mk('overdrive', 'uOverdrive');
  const cbDanger = mk('danger', 'uDanger');
  s.append(controls);

  const normalCols = [0, 4, 8, 10, 13];
  const specialCols = SPECIAL_COLORS.map((_, i) => NORMAL_COLORS.length + i);
  const cols = [...normalCols, ...specialCols];
  const rowsDef = [...TEXTURES.map((t, i) => ({ name: t, tex: i })), { name: 'plain (none)', tex: -1 }];

  const stage = h('div', { class: 'stage' });
  const labels = h('div', { class: 'tex-labels', style: `grid-template-rows:repeat(${rowsDef.length},1fr)` },
    ...rowsDef.map((r) => h('span', {}, r.tex >= 0 ? `${r.tex} · ${r.name}` : r.name)));
  const canvas = h('canvas', {});
  stage.append(labels, canvas);
  s.append(stage);

  const SP = 1.25;
  const W = cols.length * SP, H = rowsDef.length * SP;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    canvas.replaceWith(h('p', { class: 'blurb' }, 'WebGL is unavailable in this browser, so the live texture preview is off.'));
    return renderPalette(s);
  }
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 0.1, 50);
  cam.position.z = 10;
  const layer = new CellLayer(cols.length * rowsDef.length, makeCellMaterial());
  scene.add(layer.mesh);
  const mtx = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const one = new THREE.Vector3(1, 1, 1);
  const pos = new THREE.Vector3();

  const resize = () => {
    const w = canvas.clientWidth;
    renderer.setSize(w, (w * H) / W, false);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  let visible = true;
  new IntersectionObserver(([en]) => (visible = en.isIntersecting)).observe(canvas);
  const t0 = performance.now();
  const frame = () => {
    requestAnimationFrame(frame);
    if (!visible) return;
    const t = (performance.now() - t0) / 1000;
    const beat = (t * bpm) / 60;
    sharedUniforms.uTime.value = t;
    sharedUniforms.uBeatPulse.value = cbBeat.checked ? Math.pow(1 - (beat % 1), 3) : 0;
    sharedUniforms.uOverdrive.value = cbOd.checked ? 1 : 0;
    sharedUniforms.uDanger.value = cbDanger.checked ? 0.8 : 0;
    layer.begin();
    rowsDef.forEach((r, ri) => cols.forEach((ci, cj) => {
      const special = ci >= NORMAL_COLORS.length ? 1 : 0;
      pos.set(-W / 2 + SP / 2 + cj * SP, H / 2 - SP / 2 - ri * SP, 0);
      const i = layer.count;
      layer.push(0, 0, 0, paletteColor(ci), { texture: r.tex, shimmer: special, glow: special });
      const a = cbSpin.checked ? t * 0.5 + ri * 0.3 + cj * 0.2 : 0;
      e.set(0.45 + Math.sin(a) * 0.25, 0.6 + a * 0.6, 0);
      layer.mesh.setMatrixAt(i, mtx.compose(pos, q.setFromEuler(e), one));
    }));
    layer.end();
    renderer.render(scene, cam);
  };
  frame();
  renderPalette(s);
}

function renderPalette(s: HTMLElement) {
  const sw = (c: string, i: number, kind: string) =>
    h('div', { class: 'swatch', style: `--c:${c}` }, h('i'), h('b', {}, `#${i}`), h('code', {}, c), h('small', {}, kind));
  s.append(h('h3', {}, `Palette (${BLOCK_PALETTE.length} colours, index = BLOCK_PALETTE)`),
    h('div', { class: 'swatches' }, ...BLOCK_PALETTE.map((c, i) => sw(c, i, i < NORMAL_COLORS.length ? 'normal' : 'special'))));
}

// ═════════════════════════════════════════════════════════
// 6. Modes
// ═════════════════════════════════════════════════════════
function renderModes() {
  const s = section('modes', 'Game modes', 'Declared modes. Unavailable ones are hidden from the menu.');
  s.append(table(
    ['Id', 'Name', 'Category', 'Layout', 'Players / palettes', 'Board', 'Rule overrides', 'Ranked', 'Available'],
    Object.values(MODES).map((m) => [
      h('code', {}, m.id), h('b', {}, m.name), m.category, m.layout,
      m.players.map((p) => `P${p.index + 1}:${p.palette}`).join(', '),
      `${m.board.w} × ${m.board.h}`,
      Object.keys(m.rules).length ? h('code', {}, JSON.stringify(m.rules)) : '—',
      m.ranked ? 'yes' : 'no',
      h('span', { class: m.available ? 'ok' : 'off' }, m.available ? 'yes' : 'no'),
    ])));
}

// ═════════════════════════════════════════════════════════
// 7. Constants (generic dump of CONFIG, so new keys show up automatically)
// ═════════════════════════════════════════════════════════
function renderConstants() {
  const s = section('constants', 'Constants', 'Everything in CONFIG (src/game/config.ts). Functions show their source; their sampled values are in the tables above.');
  s.append(table(['Key', 'Value'], Object.entries(CONFIG).map(([k, v]) => [
    h('code', {}, k),
    typeof v === 'function'
      ? h('details', {}, h('summary', {}, 'ƒ function'), h('pre', {}, v.toString()))
      : h('code', { class: 'val' }, typeof v === 'object' ? JSON.stringify(v) : String(v)),
  ])));
}

// ═════════════════════════════════════════════════════════
// 8. Audio
// ═════════════════════════════════════════════════════════
async function renderAudio(manifest: MusicManifest | null) {
  const s = section('audio', 'Audio', 'Click a sound effect to play it. Music layer gain = volume × max(base, ramp(progress), ramp(combo), ramp(danger)).');
  s.append(h('h3', {}, 'Sound effects'), h('div', { class: 'sfx' }, ...SFX_NAMES.map((n) => {
    const b = h('button', {}, n);
    b.onclick = () => void new Audio(`/audio/sfx/${n}.wav`).play();
    return b;
  })));
  if (!manifest) return void s.append(h('p', { class: 'blurb' }, 'Music manifest could not be loaded.'));
  s.append(h('h3', {}, 'Music'), h('p', {},
    `Tempo map: `, h('code', {}, manifest.tempo.map((p) => `${p.t}s→${p.bpm}bpm`).join(', ')),
    ` · segment ${manifest.segmentSeconds}s · pad ${manifest.pad ?? 0}s · loop ${manifest.loop ? 'on' : 'off'}`));
  const r = (x?: [number, number]) => (x ? `${x[0]} → ${x[1]}` : '—');
  s.append(table(['Layer', 'Volume', 'Base', 'Progress ramp', 'Combo ramp', 'Danger ramp', 'Segments'],
    manifest.layers.map((l) => [h('b', {}, l.id), l.volume ?? 1, l.gain?.base ?? 0, r(l.gain?.progress), r(l.gain?.combo), r(l.gain?.danger), l.segments.length])));
  s.append(h('h3', {}, 'Mixer'), musicMixer(manifest));
}

/**
 * Plays every layer through the real MusicPlayer (sample-locked, segment-streamed)
 * with a fader, mute and solo per layer. With "game signals" on, each layer's
 * gain rule is applied on top of its fader, driven by the progress/combo/danger sliders.
 */
function musicMixer(manifest: MusicManifest) {
  type Strip = { def: LayerDef; vol: number; mute: boolean; solo: boolean; meter: HTMLElement; out: HTMLElement };
  const strips: Strip[] = manifest.layers.map((def) => ({
    def, vol: def.volume ?? 1, mute: false, solo: false, meter: h('i'), out: h('b'),
  }));
  const sig: MusicSignals = { progress: 0, combo: 0, danger: 0 };
  let useSignals = false;
  let ctx: AudioContext | null = null;
  let player: MusicPlayer | null = null;

  const effective = (st: Strip) => {
    const anySolo = strips.some((x) => x.solo);
    if (st.mute || (anySolo && !st.solo)) return 0;
    return st.vol * (useSignals ? layerGain(st.def, sig) : 1);
  };
  const apply = () => {
    for (const st of strips) {
      const g = effective(st);
      st.meter.style.width = `${Math.min(100, (g / 1.5) * 100)}%`;
      st.out.textContent = g.toFixed(2);
      player?.setLayerGain(st.def.id, g);
    }
    // raw mixing keeps the tone filter open; with signals on it behaves as in game
    player?.setToneLift(useSignals ? filterLift(manifest.layers, sig) : 1);
  };

  const slider = (min: number, max: number, step: number, value: number, onInput: (v: number) => void) => {
    const el = h('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    el.value = String(value);
    el.oninput = () => onInput(Number(el.value));
    return el;
  };
  const toggle = (label: string, cls: string, on: (v: boolean) => void) => {
    const b = h('button', { class: `tog ${cls}` }, label);
    b.onclick = () => {
      const v = !b.classList.contains('on');
      b.classList.toggle('on', v);
      on(v);
    };
    return b;
  };

  const status = h('span', { class: 'mix-status' }, 'stopped');
  const play = h('button', { class: 'play' }, '▶ play');
  play.onclick = async () => {
    if (player?.isPlaying) {
      player.stop(0.3);
      play.textContent = '▶ play';
      return;
    }
    play.disabled = true;
    status.textContent = 'loading…';
    try {
      ctx ??= new AudioContext();
      await ctx.resume();
      if (!player) {
        player = new MusicPlayer(ctx, manifest, '/audio/music/', ctx.destination);
        await player.preload();
      }
      player.start(0.2);
      apply();
      play.textContent = '■ stop';
    } catch (e) {
      status.textContent = `failed: ${(e as Error).message}`;
    }
    play.disabled = false;
  };
  const tick = () => {
    requestAnimationFrame(tick);
    if (!player?.isPlaying) {
      if (player && status.textContent !== 'stopped' && !play.disabled) status.textContent = 'stopped';
      return;
    }
    const t = Math.max(0, player.songTime());
    const beat = Math.max(0, player.beat());
    status.textContent = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} · ${fmt(player.bpm(), 1)} bpm · bar ${Math.floor(beat / 4) + 1}.${(Math.floor(beat) % 4) + 1}`;
  };
  tick();

  const rows = strips.map((st) => h('div', { class: 'strip' },
    h('b', { class: 'name' }, st.def.id),
    toggle('M', 'mute', (v) => ((st.mute = v), apply())),
    toggle('S', 'solo', (v) => ((st.solo = v), apply())),
    slider(0, 1.5, 0.01, st.vol, (v) => ((st.vol = v), apply())),
    h('div', { class: 'meter' }, st.meter),
    st.out,
  ));

  const sigRow = (key: keyof MusicSignals, max: number, step: number) => {
    const out = h('b', {}, '0');
    return h('label', { class: 'sig' }, key,
      slider(0, max, step, 0, (v) => ((sig[key] = v), (out.textContent = fmt(v)), apply())), out);
  };
  const sigBox = h('div', { class: 'sigs off' }, sigRow('progress', 1, 0.01), sigRow('combo', 10, 1), sigRow('danger', 1, 0.01));
  const sigToggle = toggle('game signals', 'sigtog', (v) => {
    useSignals = v;
    sigBox.classList.toggle('off', !v);
    apply();
  });

  apply();
  return h('div', { class: 'mixer' },
    h('div', { class: 'mix-top' }, play, status, sigToggle),
    sigBox,
    h('div', { class: 'strips' }, ...rows),
    h('p', { class: 'blurb' }, 'Fader = layer volume (starts at the manifest value). M mutes, S solos (several solos stack). ' +
      '"game signals" multiplies each fader by its gain rule, as the game does.'),
  );
}

// ── boot ─────────────────────────────────────────────────
async function boot() {
  let manifest: MusicManifest | null = null;
  try {
    manifest = await (await fetch('/audio/music/manifest.json')).json();
    if (manifest?.tempo?.length) bpm = manifest.tempo[0].bpm;
  } catch {
    /* keep default bpm */
  }
  renderRules();
  renderShapes();
  renderWaves();
  renderCombo();
  renderTextures();
  renderModes();
  renderConstants();
  await renderAudio(manifest);
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}
void boot();
