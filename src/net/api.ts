export interface User {
  id: number;
  username: string;
  best: number;
}

/** client preferences stored on the account (merged server-side, key by key) */
export type Prefs = Record<string, unknown>;

const TOKEN_KEY = 'neurophase.token';
const GUEST_BEST_KEY = 'neurophase.guestBest';

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(`api/${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
  return data as T;
}

export const api = {
  user: null as User | null,
  /** the logged-in user's stored preferences ({} when logged out) */
  prefs: {} as Prefs,

  async restore(): Promise<User | null> {
    if (!localStorage.getItem(TOKEN_KEY)) return null;
    try {
      const { user, prefs } = await call<{ user: User; prefs?: Prefs }>('GET', 'me');
      this.user = user;
      this.prefs = prefs ?? {};
    } catch {
      localStorage.removeItem(TOKEN_KEY);
      this.user = null;
      this.prefs = {};
    }
    return this.user;
  },

  async auth(kind: 'login' | 'register', username: string, password: string) {
    const r = await call<{ token: string; user: User; prefs?: Prefs }>('POST', kind, { username, password });
    localStorage.setItem(TOKEN_KEY, r.token);
    this.user = r.user;
    this.prefs = r.prefs ?? {};
    // carry a better guest score over to the new account
    const guest = this.guestBest;
    if (guest > r.user.best) {
      await this.submit({ score: guest, lines: 0, level: 0, maxCombo: 0, durationSec: 0 }).catch(() => {});
    }
    return this.user;
  },

  logout() {
    localStorage.removeItem(TOKEN_KEY);
    this.user = null;
    this.prefs = {};
  },

  /** save preference keys to the account (no-op when logged out) */
  async savePrefs(p: Prefs) {
    if (!this.user) return;
    const r = await call<{ prefs: Prefs }>('PUT', 'prefs', { prefs: p });
    this.prefs = r.prefs;
  },

  get guestBest(): number {
    return Number(localStorage.getItem(GUEST_BEST_KEY) || 0);
  },

  get best(): number {
    return this.user ? this.user.best : this.guestBest;
  },

  async submit(s: { score: number; lines: number; level: number; maxCombo: number; durationSec: number }) {
    if (!this.user) {
      const isBest = s.score > this.guestBest;
      if (isBest) localStorage.setItem(GUEST_BEST_KEY, String(s.score));
      return { best: Math.max(s.score, this.guestBest), isBest, rank: null as number | null };
    }
    const r = await call<{ best: number; isBest: boolean; rank: number }>('POST', 'scores', s);
    this.user.best = r.best;
    return r;
  },

  leaderboard(limit = 10) {
    return call<{ entries: { username: string; best: number }[] }>('GET', `leaderboard?limit=${limit}`);
  },
};
