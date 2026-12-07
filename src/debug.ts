import type { Game } from './game/game';

/**
 * Dev-only test triggers. They are wired up only when the page is served from this machine
 * (localhost, 127.0.0.1, ::1, *.localhost) or by the Vite dev server, never on the production site:
 *
 *   L (or tap the LEVEL box in the HUD)   jump to the next level
 *   N                                    anomaly piece at the front of P1's queue
 */

/** whether `hostname` is this machine */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** debug triggers are on: the Vite dev server (also when opened over the LAN) or any build opened on localhost */
export function debugEnabled(): boolean {
  return import.meta.env.DEV || (typeof location !== 'undefined' && isLocalHost(location.hostname));
}

/** `current()` returns the Game the triggers act on while a game is running, otherwise null. */
export function installDebugTriggers(current: () => Game | null, levelBox: HTMLElement) {
  if (!debugEnabled()) return;
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyL') current()?.debugNextLevel();
    else if (e.code === 'KeyN') current()?.debugQueueAnomaly(0);
  });
  Object.assign(levelBox.style, { pointerEvents: 'auto', cursor: 'pointer', position: 'relative', zIndex: '7' });
  levelBox.title = 'debug: next level (L)';
  levelBox.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    current()?.debugNextLevel();
  });
  console.info('[neurophase] debug triggers on: L / tap LEVEL = next level, N = anomaly');
}
