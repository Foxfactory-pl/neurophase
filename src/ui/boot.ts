/**
 * Drives the inline boot splash in index.html once the bundle is running: switches it from the
 * indeterminate "downloading" sweep to real asset progress, keeps the slow-network hints coming,
 * then fades it out over the title screen.
 */
type BootState = { started: boolean; t0: number; timers: number[]; say: (ms: number, text: string) => void };

const el = document.getElementById('boot');
const fill = document.getElementById('load-fill');
const text = document.getElementById('load-text');
const sub = document.getElementById('load-sub');
const state = (window as unknown as { __npBoot?: BootState }).__npBoot;

/** The bundle has arrived: stop the pre-bundle watchdog and start showing asset progress. */
export function bootStart() {
  if (!el) return;
  if (state) {
    state.started = true;
    state.timers.forEach(clearTimeout);
    state.timers = [];
  }
  // the bundle may have arrived after a long wait or after the watchdog gave up: recover either way
  el.classList.remove('failed');
  el.classList.add('determinate');
  if (text) text.textContent = 'SYNCHRONISING NEURAL LINK…';
  if (sub) sub.textContent = '';
  if (state) {
    state.say(5000, 'LOADING AUDIO · SLOW LINK DETECTED');
    state.say(15000, 'ALMOST THERE · STILL STREAMING SOUND BANKS');
  }
  // the game is visible behind the splash from here on (it is still covered by it)
  document.documentElement.classList.add('np-ready');
}

export function bootProgress(p: number) {
  if (fill) fill.style.width = `${Math.max(4, Math.min(1, p) * 100)}%`;
}

/** Fade the splash out and remove it. */
export function bootDone() {
  if (!el) return;
  state?.timers.forEach(clearTimeout);
  bootProgress(1);
  if (text) text.textContent = 'LINK ESTABLISHED';
  if (sub) sub.textContent = '';
  setTimeout(() => {
    el.classList.add('gone');
    setTimeout(() => el.remove(), 700);
  }, 150);
}
