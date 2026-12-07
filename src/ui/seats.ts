import { api } from '../net/api';
import type { Input } from '../input/input';
import { normalizeBindings, padSeat, shiftSeat, type Bindings, type Seat } from '../input/bindings';

const STORAGE_KEY = 'neurophase.bindings';
/** key under which the bindings live in the account's prefs */
const PREFS_KEY = 'controls';

const DEVICES = {
  wasd: { name: 'KEYBOARD · WASD', hint: 'A D move · W rotate · S drop · SPACE slam', icon: 'WASD' },
  arrows: { name: 'KEYBOARD · ARROWS', hint: '← → move · ↑ rotate · ↓ drop · ENTER slam', icon: '←→' },
} as const;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Multiplayer seat assignment: which keyboard half / gamepad is player 1 (blue)
 * or player 2 (pink). Saved to localStorage, and to the account when logged in.
 *
 * Rows live in #seat-rows on the "players" screen; each row is a .menu-item with
 * data-device = 'wasd' | 'arrows' | 'pad:<index>'. Left/right (or a click on a
 * column) moves the device's chip between P1 · — · P2.
 */
export class SeatSettings {
  bindings: Bindings;
  /** called after any change (so the UI can re-focus rows) */
  onRender: () => void = () => {};

  constructor(private input: Input) {
    let stored: unknown = null;
    try {
      stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch { /* ignore broken storage */ }
    this.bindings = normalizeBindings(stored);
    input.bindings = this.bindings;
    window.addEventListener('gamepadconnected', () => this.render());
    window.addEventListener('gamepaddisconnected', () => this.render());
  }

  private seatOf(device: string): Seat {
    if (device === 'wasd' || device === 'arrows') return this.bindings[device];
    return padSeat(this.bindings, Number(device.slice(4)));
  }

  set(device: string, seat: Seat) {
    const b: Bindings = { ...this.bindings, pads: { ...this.bindings.pads } };
    if (device === 'wasd' || device === 'arrows') {
      if (seat === null) return; // keyboard halves always belong to someone
      b[device] = seat;
    } else if (device.startsWith('pad:')) {
      b.pads[device.slice(4)] = seat;
    } else return;
    this.apply(b, true);
  }

  shift(device: string, dir: -1 | 1) {
    const allowNone = device.startsWith('pad:');
    this.set(device, shiftSeat(this.seatOf(device), dir, allowNone));
  }

  /** after login / session restore: the account's saved bindings win; otherwise upload the local ones */
  syncFromAccount() {
    if (!api.user) return;
    const remote = api.prefs[PREFS_KEY];
    if (remote) this.apply(normalizeBindings(remote), false);
    else api.savePrefs({ [PREFS_KEY]: this.bindings }).catch(() => {});
  }

  private apply(b: Bindings, upload: boolean) {
    this.bindings = b;
    this.input.bindings = b;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(b));
    if (upload) api.savePrefs({ [PREFS_KEY]: b }).catch((e) => console.warn('Could not save controls to account:', e));
    this.render();
  }

  /** briefly highlight a gamepad's row when that pad is touched */
  flash(padIndex: number) {
    const row = document.querySelector<HTMLElement>(`#seat-rows [data-device="pad:${padIndex}"]`);
    if (!row) return;
    row.classList.remove('ping');
    void row.offsetWidth;
    row.classList.add('ping');
  }

  render() {
    const root = document.querySelector<HTMLElement>('#seat-rows');
    if (!root) return;
    const rows: { device: string; name: string; hint: string; icon: string }[] = [
      { device: 'wasd', ...DEVICES.wasd },
      { device: 'arrows', ...DEVICES.arrows },
      ...this.input.connectedPads().map((p) => ({
        device: `pad:${p.index}`,
        name: `GAMEPAD ${p.index + 1}`,
        hint: p.id.replace(/\s*\(.*?\)\s*/g, ' ').trim().slice(0, 40) || 'Gamepad',
        icon: '◉',
      })),
    ];
    const cell = (seat: Seat, cur: Seat, icon: string) => {
      const cls = seat === 0 ? 'p1' : seat === 1 ? 'p2' : 'none';
      const on = seat === cur;
      return `<span class="seat-cell ${cls}${on ? ' on' : ''}" data-seat="${seat === null ? 'none' : seat}">${on ? `<b class="chip">${esc(icon)}</b>` : '<i></i>'}</span>`;
    };
    root.innerHTML = rows.map((r) => {
      const cur = this.seatOf(r.device);
      const isPad = r.device.startsWith('pad:');
      return `<div class="seat-row menu-item" tabindex="0" data-device="${r.device}">
        <span class="dev"><span>${esc(r.name)}</span><small>${esc(r.hint)}</small></span>
        ${cell(0, cur, r.icon)}${isPad ? cell(null, cur, r.icon) : '<span class="seat-cell gap"></span>'}${cell(1, cur, r.icon)}
      </div>`;
    }).join('') + (this.input.connectedPads().length ? '' : '<p class="seat-empty">No gamepad detected. Press a button on one to add it.</p>');
    root.querySelectorAll<HTMLElement>('.seat-row').forEach((row) => {
      row.querySelectorAll<HTMLElement>('.seat-cell[data-seat]').forEach((c) =>
        c.addEventListener('click', () => {
          const v = c.dataset.seat;
          this.set(row.dataset.device!, v === 'none' ? null : (Number(v) as 0 | 1));
        }),
      );
    });
    this.onRender();
  }
}
