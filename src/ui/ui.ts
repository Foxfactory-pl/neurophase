import type { MenuAction } from '../input/input';
import { defaultGraphics, graphicsLabel, isGraphicsKey, sanitizeGraphics, stepGraphics, type GraphicsSettings } from '../render/graphics';

export type ScreenName =
  | 'loading' | 'title' | 'menu' | 'multi' | 'login' | 'account' | 'leaderboard' | 'settings' | 'sound' | 'graphics' | 'players' | 'controls' | 'pause' | 'over';

export interface Settings extends GraphicsSettings {
  master: number;
  music: number;
  sfx: number;
  /** visual glitch / shake intensity */
  fx: number;
}
type SliderKey = 'master' | 'music' | 'sfx' | 'fx';
const SLIDER_DEFAULTS: Record<SliderKey, number> = { master: 0.9, music: 0.8, sfx: 0.8, fx: 1 };

/** All settings live under one localStorage key; stale/invalid values fall back to defaults. */
function loadSettings(): Settings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') ?? {};
  } catch { /* corrupt entry: start fresh */ }
  const sliders = { ...SLIDER_DEFAULTS };
  for (const k of Object.keys(sliders) as SliderKey[]) {
    const v = raw[k];
    if (typeof v === 'number' && v >= 0 && v <= 1) sliders[k] = v;
  }
  return { ...sliders, ...sanitizeGraphics(raw, defaultGraphics()) };
}

const SETTINGS_KEY = 'neurophase.settings';
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** Screen manager with gamepad/keyboard focus navigation. */
export class UI {
  current: ScreenName | null = null;
  private focusIdx = 0;
  private stack: ScreenName[] = [];
  /** `data` is the clicked element's data-* attributes (e.g. data-mode) */
  onAction: (action: string, screen: ScreenName, data?: DOMStringMap) => void = () => {};
  onNavSound: (kind: 'move' | 'select') => void = () => {};
  onSettings: (s: Settings) => void = () => {};
  /** left/right on a multiplayer seat row (data-device) */
  onSeatShift: (device: string, dir: -1 | 1) => void = () => {};
  settings: Settings;

  constructor() {
    this.settings = loadSettings();
    document.querySelectorAll<HTMLElement>('[data-action]').forEach((el) =>
      el.addEventListener('click', (e) => {
        e.preventDefault();
        this.onNavSound('select');
        this.onAction(el.dataset.action!, this.current!, el.dataset);
      }),
    );
    document.querySelectorAll<HTMLElement>('.menu-item').forEach((el) =>
      el.addEventListener('pointerenter', (e) => {
        if ((e as PointerEvent).pointerType !== 'mouse') return;
        const items = this.items();
        const i = items.indexOf(el);
        if (i >= 0 && i !== this.focusIdx) {
          this.focusIdx = i;
          this.paintFocus();
        }
      }),
    );
    $('#login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.onAction('login', 'login');
    });
    this.initSliders();
    document.querySelectorAll<HTMLElement>('.choice').forEach((el) =>
      el.addEventListener('click', () => {
        this.stepChoice(el.dataset.setting!, 1);
        this.onNavSound('move');
      }),
    );
    this.paintChoices();
  }

  show(name: ScreenName, opts: { push?: boolean } = {}) {
    if (opts.push && this.current) this.stack.push(this.current);
    else if (!opts.push) this.stack = [];
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    if (name) $(`.screen[data-screen="${name}"]`).classList.add('active');
    this.current = name;
    this.focusIdx = 0;
    this.paintFocus();
  }

  /** go back to the screen that pushed this one; returns false if none */
  pop(): boolean {
    const prev = this.stack.pop();
    if (!prev) return false;
    this.show(prev, { push: false });
    return true;
  }

  hideAll() {
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    this.current = null;
    this.stack = [];
  }

  private items(): HTMLElement[] {
    if (!this.current) return [];
    const root = $(`.screen[data-screen="${this.current}"]`);
    return [...root.querySelectorAll<HTMLElement>('.menu-item')].filter((el) => el.offsetParent !== null);
  }

  /** re-apply focus after a screen's items were re-rendered */
  refreshFocus() {
    const n = this.items().length;
    if (this.focusIdx >= n) this.focusIdx = Math.max(0, n - 1);
    this.paintFocus();
  }

  private paintFocus() {
    const items = this.items();
    document.querySelectorAll('.menu-item.focus').forEach((el) => el.classList.remove('focus'));
    const el = items[this.focusIdx];
    el?.classList.add('focus');
  }

  nav(a: MenuAction) {
    if (!this.current) return;
    const items = this.items();
    if (!items.length) {
      if (a === 'back' || a === 'confirm') this.onAction(a === 'back' ? 'back' : 'confirm', this.current);
      return;
    }
    const el = items[this.focusIdx];
    switch (a) {
      case 'up':
      case 'down': {
        const d = a === 'up' ? -1 : 1;
        this.focusIdx = (this.focusIdx + d + items.length) % items.length;
        if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
        this.onNavSound('move');
        this.paintFocus();
        break;
      }
      case 'left':
      case 'right':
        if (el?.classList.contains('slider')) {
          const key = el.dataset.setting as SliderKey;
          this.setSetting(key, this.settings[key] + (a === 'left' ? -0.1 : 0.1));
          this.onNavSound('move');
        } else if (el?.classList.contains('choice')) {
          this.stepChoice(el.dataset.setting!, a === 'left' ? -1 : 1);
          this.onNavSound('move');
        } else if (el?.dataset.device) {
          this.onSeatShift(el.dataset.device, a === 'left' ? -1 : 1);
          this.onNavSound('move');
        }
        break;
      case 'confirm':
        if (el instanceof HTMLInputElement) el.focus();
        else if (el?.classList.contains('choice')) {
          this.stepChoice(el.dataset.setting!, 1);
          this.onNavSound('move');
        }
        else if (el?.dataset.action) {
          this.onNavSound('select');
          this.onAction(el.dataset.action, this.current, el.dataset);
        }
        break;
      case 'back':
        this.onNavSound('select');
        this.onAction('back', this.current);
        break;
    }
  }

  // ── settings sliders ─────────────────────────────────────
  private initSliders() {
    document.querySelectorAll<HTMLElement>('.slider').forEach((el) => {
      const key = el.dataset.setting as SliderKey;
      const track = el.querySelector<HTMLElement>('.track')!;
      const setFrom = (e: PointerEvent) => {
        const r = track.getBoundingClientRect();
        this.setSetting(key, (e.clientX - r.left) / r.width);
      };
      el.addEventListener('pointerdown', (e) => {
        setFrom(e);
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', (e) => {
        if (el.hasPointerCapture(e.pointerId)) setFrom(e);
      });
    });
    this.paintSliders();
  }

  private setSetting(key: SliderKey, v: number) {
    this.settings[key] = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    this.saveSettings();
    this.paintSliders();
  }

  // ── choice rows (graphics options): ◀ VALUE ▶ ──────────
  private stepChoice(key: string, dir: -1 | 1) {
    if (!isGraphicsKey(key)) return;
    Object.assign(this.settings, stepGraphics(this.settings, key, dir));
    this.saveSettings();
    this.paintChoices();
  }

  private paintChoices() {
    document.querySelectorAll<HTMLElement>('.choice').forEach((el) => {
      const key = el.dataset.setting!;
      if (isGraphicsKey(key)) el.querySelector('b')!.textContent = `◀ ${graphicsLabel(this.settings, key)} ▶`;
    });
  }

  private saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch { /* storage full / disabled: keep the in-memory settings */ }
    this.onSettings(this.settings);
  }

  private paintSliders() {
    document.querySelectorAll<HTMLElement>('.slider').forEach((el) => {
      const v = this.settings[el.dataset.setting as SliderKey];
      el.querySelector<HTMLElement>('.knob')!.style.width = `${v * 100}%`;
      el.querySelector('b')!.textContent = `${Math.round(v * 100)}`;
    });
  }

  // ── popups ───────────────────────────────────────────────
  popup(text: string, sx: number, sy: number, cls = '') {
    const el = document.createElement('div');
    el.className = `popup ${cls}`;
    el.textContent = text;
    el.style.left = `${Math.max(90, Math.min(window.innerWidth - 90, sx))}px`;
    el.style.top = `${sy}px`;
    $('#popups').appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }

  // ── chain call-out ───────────────────────────────────────
  /** live chain call-outs, keyed by board (rounded screen x) so a new step replaces the old one */
  private chainEls = new Map<number, { el: HTMLElement; raf: number }>();

  /**
   * "CHAIN ×n" for the n-th consecutive clearing piece (n ≥ 2). Each step is bigger, lasts a
   * little longer and glitches harder (RGB split, slice offsets, glyph swaps, skew).
   */
  chain(n: number, sx: number, sy: number) {
    const key = Math.round(sx / 50);
    const prev = this.chainEls.get(key);
    if (prev) {
      cancelAnimationFrame(prev.raf);
      prev.el.remove();
    }
    const step = Math.min(1, (n - 2) / 6); // 0 at ×2, 1 at ×8+
    const fx = this.settings.fx;
    const durationMs = 1100 + step * 600;
    const TEXT = `CHAIN ×${n}`;
    const el = document.createElement('div');
    el.className = `chain-pop${n >= 5 ? ' hot' : ''}${n >= 8 ? ' max' : ''}`;
    el.style.left = `${Math.max(120, Math.min(window.innerWidth - 120, sx))}px`;
    el.style.top = `${sy}px`;
    el.style.setProperty('--dur', `${durationMs}ms`);
    el.style.setProperty('--size', `${Math.round(30 + Math.min(n - 2, 8) * 9)}px`);
    el.innerHTML = `<div class="chain-word" data-text="${TEXT}"><span class="txt">${TEXT}</span></div>`;
    $('#popups').appendChild(el);
    const word = el.querySelector<HTMLElement>('.chain-word')!;
    const txt = word.querySelector<HTMLElement>('.txt')!;
    const GLYPHS = '#%&@$/\\<>*+=?!01';
    const start = performance.now();
    let nextStep = 0;
    const r = () => Math.random() * 2 - 1;
    const pct = () => `${(Math.random() * 100).toFixed(0)}%`;
    const amp = 0.5 + step * 0.5; // overall glitch strength grows with the chain
    const tick = (now: number) => {
      const e = now - start;
      if (e >= durationMs) {
        el.remove();
        if (this.chainEls.get(key)?.el === el) this.chainEls.delete(key);
        return;
      }
      this.chainEls.get(key)!.raf = requestAnimationFrame(tick);
      if (now < nextStep) return;
      nextStep = now + 28 + Math.random() * 40;
      const t = e / durationMs;
      const k = Math.min(1, Math.max(1 - t / 0.25, (t - 0.8) / 0.2, Math.random() < 0.15 + step * 0.25 ? 0.7 : 0.1)) * fx * amp;
      word.style.transform = `translate(${(r() * 14 * k).toFixed(1)}px, ${(r() * 5 * k).toFixed(1)}px) skewX(${(r() * 16 * k).toFixed(1)}deg)`;
      word.classList.toggle('inv', Math.random() < 0.08 * k);
      word.style.setProperty('--s1', `inset(${pct()} 0 ${pct()} 0)`);
      word.style.setProperty('--s2', `inset(${pct()} 0 ${pct()} 0)`);
      word.style.setProperty('--o1', `${(r() * 26 * k).toFixed(1)}px`);
      word.style.setProperty('--o2', `${(r() * 26 * k).toFixed(1)}px`);
      word.style.setProperty('--ga', Math.random() < k ? '0.9' : '0');
      word.style.setProperty('--gb', Math.random() < k ? '0.9' : '0');
      txt.textContent = Math.random() < 0.3 * k
        ? [...TEXT].map((c) => (c !== ' ' && Math.random() < 0.3 ? GLYPHS[(Math.random() * GLYPHS.length) | 0] : c)).join('')
        : TEXT;
    };
    this.chainEls.set(key, { el, raf: requestAnimationFrame(tick) });
  }

  // ── level-up banner ──────────────────────────────────────
  private banner: { el: HTMLElement; raf: number } | null = null;

  /**
   * Big fight-game style "LEVEL N" banner. The background slash appears at once; "LEVEL" is
   * slapped on at `wordAtMs` and the number at `numAtMs` (main.ts puts those on the next two
   * beats), each with an impact flash + shake. The number glitches violently the whole time it
   * is up (slice displacement, RGB split, skew, inversion, glyph scrambling); everything glitches
   * out at the end. `fx` (0..1 setting) scales the glitching.
   */
  levelBanner(level: number, { wordAtMs = 300, numAtMs = 750, holdMs = 2200, fx = 1 } = {}) {
    if (this.banner) {
      cancelAnimationFrame(this.banner.raf);
      this.banner.el.remove();
    }
    const durationMs = numAtMs + holdMs;
    const outMs = 500;
    const el = document.createElement('div');
    el.className = 'lvl-banner';
    el.style.setProperty('--dur', `${durationMs}ms`);
    const num = String(level).padStart(2, '0');
    const slices = (t: string) => Array.from({ length: 5 }, () => `<i class="sl">${t}</i>`).join('');
    el.innerHTML = `
      <div class="lvl-slash"></div><div class="lvl-slash b"></div><div class="lvl-flash"></div>
      <div class="lvl">
        <div class="lvl-row w"><div class="lvl-word" data-text="LEVEL">LEVEL</div></div>
        <div class="lvl-row n"><div class="lvl-num" data-text="${num}"><span class="txt">${num}</span>${slices(num)}</div></div>
      </div>`;
    document.body.appendChild(el);
    const lvl = el.querySelector<HTMLElement>('.lvl')!;
    const flash = el.querySelector<HTMLElement>('.lvl-flash')!;
    const [wordRow, numRow] = [...el.querySelectorAll<HTMLElement>('.lvl-row')];
    const numEl = el.querySelector<HTMLElement>('.lvl-num')!;
    const numTxt = numEl.querySelector<HTMLElement>('.txt')!;
    const numSlices = [...numEl.querySelectorAll<HTMLElement>('.sl')];
    const restart = (node: HTMLElement, cls: string) => {
      node.classList.remove(cls);
      void node.offsetWidth; // restart the CSS animation
      node.classList.add(cls);
    };
    const parts = [
      { row: wordRow, el: el.querySelector<HTMLElement>('.lvl-word')!, at: wordAtMs, landMs: 220, base: 0.04, burstP: 0, amp: 1, burstUntil: 0, landed: false },
      { row: numRow, el: numEl, at: numAtMs, landMs: 420, base: 0.1, burstP: 0.14, amp: 1.4, burstUntil: 0, landed: false },
    ];
    const GLYPHS = '0123456789#%&@$/\\<>*+=?!';
    const start = performance.now();
    let nextStep = 0;
    const r = () => Math.random() * 2 - 1;
    const pct = (lo = 0, hi = 100) => `${(lo + Math.random() * (hi - lo)).toFixed(0)}%`;
    const tick = (now: number) => {
      const e = now - start;
      if (e >= durationMs) {
        el.remove();
        this.banner = null;
        return;
      }
      this.banner!.raf = requestAnimationFrame(tick);
      for (const p of parts) {
        if (e >= p.at && !p.landed) {
          p.landed = true;
          p.row.classList.add('in');
          restart(el, 'hit');
          restart(flash, 'on');
        }
      }
      if (e >= durationMs - outMs) lvl.classList.add('out');
      // choppy, digital: re-roll every ~35–70 ms
      if (now < nextStep) return;
      nextStep = now + 35 + Math.random() * 35;
      const exit = Math.max(0, (e - (durationMs - outMs)) / outMs);
      for (const p of parts) {
        if (!p.landed) continue;
        const since = e - p.at;
        if (p.burstP && now > p.burstUntil && Math.random() < p.burstP) p.burstUntil = now + 60 + Math.random() * 200;
        const land = Math.max(0, 1 - since / p.landMs);
        const k = Math.min(1, Math.max(land, exit, now < p.burstUntil ? 1 : p.base)) * fx;
        const A = p.amp * k;
        p.el.style.transform = k > 0.08
          ? `translate(${(r() * 22 * A).toFixed(1)}px, ${(r() * 7 * A).toFixed(1)}px) skewX(${(r() * 16 * A).toFixed(1)}deg) scale(${(1 + r() * 0.06 * A).toFixed(3)}, ${(1 + r() * 0.12 * A).toFixed(3)})`
          : '';
        p.el.classList.toggle('inv', Math.random() < 0.12 * k);
        p.el.style.setProperty('--s1', `inset(${pct()} 0 ${pct()} 0)`);
        p.el.style.setProperty('--s2', `inset(${pct()} 0 ${pct()} 0)`);
        p.el.style.setProperty('--o1', `${(r() * 30 * A).toFixed(1)}px`);
        p.el.style.setProperty('--o2', `${(r() * 30 * A).toFixed(1)}px`);
        p.el.style.setProperty('--ga', Math.random() < k ? '0.95' : '0');
        p.el.style.setProperty('--gb', Math.random() < k ? '0.95' : '0');
      }
      // number only: displaced horizontal slices + glyph scrambling
      const np = parts[1];
      if (np.landed) {
        const k = Math.min(1, Math.max(Math.max(0, 1 - (e - np.at) / np.landMs), exit, now < np.burstUntil ? 1 : np.base)) * fx;
        for (const sl of numSlices) {
          const on = Math.random() < k * 0.7;
          sl.style.opacity = on ? '1' : '0';
          if (!on) continue;
          const top = Math.random() * 90;
          sl.style.clipPath = `inset(${top.toFixed(0)}% 0 ${(100 - top - 2 - Math.random() * 16).toFixed(0)}% 0)`;
          sl.style.transform = `translateX(${(r() * 45 * k).toFixed(0)}px)`;
        }
        numTxt.textContent = Math.random() < 0.12 * k
          ? [...num].map((c) => (Math.random() < 0.5 ? GLYPHS[(Math.random() * GLYPHS.length) | 0] : c)).join('')
          : num;
        numTxt.style.opacity = Math.random() < 0.04 * k ? '0.3' : '1';
      }
    };
    this.banner = { el, raf: requestAnimationFrame(tick) };
  }

  // ── anomaly banner ───────────────────────────────────────
  private anomalyEl: { el: HTMLElement; raf: number } | null = null;

  /**
   * Short glitchy "ANOMALY!" call-out when an anomaly piece spawns. Lighter than the level
   * banner: no slash, no slow motion, ~1.2 s, sits in the upper part of the screen so the
   * piece stays visible. `fx` (0..1 setting) scales the glitching.
   */
  anomalyBanner({ durationMs = 1200, fx = 1 } = {}) {
    if (this.anomalyEl) {
      cancelAnimationFrame(this.anomalyEl.raf);
      this.anomalyEl.el.remove();
    }
    const TEXT = 'ANOMALY!';
    const el = document.createElement('div');
    el.className = 'anom-banner';
    el.style.setProperty('--dur', `${durationMs}ms`);
    el.innerHTML = `<div class="anom-word" data-text="${TEXT}"><span class="txt">${TEXT}</span></div>`;
    document.body.appendChild(el);
    const word = el.querySelector<HTMLElement>('.anom-word')!;
    const txt = word.querySelector<HTMLElement>('.txt')!;
    const GLYPHS = '#%&@$/\\<>*+=?!01';
    const start = performance.now();
    let nextStep = 0;
    const r = () => Math.random() * 2 - 1;
    const pct = () => `${(Math.random() * 100).toFixed(0)}%`;
    const tick = (now: number) => {
      const e = now - start;
      if (e >= durationMs) {
        el.remove();
        this.anomalyEl = null;
        return;
      }
      this.anomalyEl!.raf = requestAnimationFrame(tick);
      if (now < nextStep) return;
      nextStep = now + 30 + Math.random() * 40;
      // loud on arrival and exit, a nervous twitch in between
      const t = e / durationMs;
      const k = Math.min(1, Math.max(1 - t / 0.2, (t - 0.75) / 0.25, Math.random() < 0.25 ? 0.6 : 0.15)) * fx;
      word.style.transform = `translate(${(r() * 16 * k).toFixed(1)}px, ${(r() * 5 * k).toFixed(1)}px) skewX(${(r() * 14 * k).toFixed(1)}deg)`;
      word.classList.toggle('inv', Math.random() < 0.1 * k);
      word.style.setProperty('--s1', `inset(${pct()} 0 ${pct()} 0)`);
      word.style.setProperty('--s2', `inset(${pct()} 0 ${pct()} 0)`);
      word.style.setProperty('--o1', `${(r() * 24 * k).toFixed(1)}px`);
      word.style.setProperty('--o2', `${(r() * 24 * k).toFixed(1)}px`);
      word.style.setProperty('--ga', Math.random() < k ? '0.9' : '0');
      word.style.setProperty('--gb', Math.random() < k ? '0.9' : '0');
      txt.textContent = Math.random() < 0.3 * k
        ? [...TEXT].map((c) => (Math.random() < 0.35 ? GLYPHS[(Math.random() * GLYPHS.length) | 0] : c)).join('')
        : TEXT;
      txt.style.opacity = Math.random() < 0.06 * k ? '0.25' : '1';
    };
    this.anomalyEl = { el, raf: requestAnimationFrame(tick) };
  }
}
