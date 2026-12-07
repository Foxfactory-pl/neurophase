import type { MenuAction } from '../input/input';

export type ScreenName =
  | 'loading' | 'title' | 'menu' | 'login' | 'account' | 'leaderboard' | 'settings' | 'controls' | 'pause' | 'over';

export interface Settings {
  master: number;
  music: number;
  sfx: number;
  fx: number;
}

const SETTINGS_KEY = 'neurophase.settings';
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** Screen manager with gamepad/keyboard focus navigation. */
export class UI {
  current: ScreenName | null = null;
  private focusIdx = 0;
  private stack: ScreenName[] = [];
  onAction: (action: string, screen: ScreenName) => void = () => {};
  onNavSound: (kind: 'move' | 'select') => void = () => {};
  onSettings: (s: Settings) => void = () => {};
  settings: Settings;

  constructor() {
    this.settings = { master: 0.9, music: 0.8, sfx: 0.8, fx: 1, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
    document.querySelectorAll<HTMLElement>('[data-action]').forEach((el) =>
      el.addEventListener('click', (e) => {
        e.preventDefault();
        this.onNavSound('select');
        this.onAction(el.dataset.action!, this.current!);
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
          const key = el.dataset.setting as keyof Settings;
          this.setSetting(key, this.settings[key] + (a === 'left' ? -0.1 : 0.1));
          this.onNavSound('move');
        }
        break;
      case 'confirm':
        if (el instanceof HTMLInputElement) el.focus();
        else if (el?.dataset.action) {
          this.onNavSound('select');
          this.onAction(el.dataset.action, this.current);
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
      const key = el.dataset.setting as keyof Settings;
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

  private setSetting(key: keyof Settings, v: number) {
    this.settings[key] = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    this.paintSliders();
    this.onSettings(this.settings);
  }

  private paintSliders() {
    document.querySelectorAll<HTMLElement>('.slider').forEach((el) => {
      const v = this.settings[el.dataset.setting as keyof Settings];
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
}
