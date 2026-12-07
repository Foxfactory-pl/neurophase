#!/usr/bin/env node
/**
 * NEUROPHASE API + static server.
 *
 * Zero runtime dependencies: node:http, node:sqlite (Node ≥ 22.5), node:crypto.
 *
 *   POST /api/register   { username, password }        → { token, user }
 *   POST /api/login      { username, password }        → { token, user }
 *   GET  /api/me         (Bearer)                       → { user, prefs }
 *   PUT  /api/prefs      (Bearer) { prefs }             → { prefs }   (client preferences, e.g. multiplayer controls)
 *   POST /api/scores     (Bearer) { score, lines, level, maxCombo, durationSec } → { best, isBest, rank }
 *   GET  /api/leaderboard?limit=10                      → { entries: [{ username, best }] }
 *
 * In production (NODE_ENV=production) it also serves ./dist.
 *
 * Env: API_PORT (8917; in production PORT also works), NEUROPHASE_SECRET (token signing key; generated into data/secret if unset),
 *      NEUROPHASE_DB (data/neurophase.db)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data');
const DIST = path.join(ROOT, 'dist');
const PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.API_PORT || (PROD ? process.env.PORT : 0) || 8917);
fs.mkdirSync(DATA, { recursive: true });

// ── secret ───────────────────────────────────────────────
let SECRET = process.env.NEUROPHASE_SECRET;
if (!SECRET) {
  const f = path.join(DATA, 'secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  SECRET = fs.readFileSync(f, 'utf8').trim();
}

// ── db ───────────────────────────────────────────────────
const db = new DatabaseSync(process.env.NEUROPHASE_DB || path.join(DATA, 'neurophase.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash TEXT NOT NULL,
    best INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS scores (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    score INTEGER NOT NULL,
    lines INTEGER NOT NULL,
    level INTEGER NOT NULL,
    max_combo INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS scores_user ON scores(user_id, score DESC);
`);
// added after launch: per-user client preferences as a JSON object
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'prefs')) {
  db.exec("ALTER TABLE users ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'");
}
const q = {
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'),
  insertScore: db.prepare(
    'INSERT INTO scores (user_id, score, lines, level, max_combo, duration_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ),
  setBest: db.prepare('UPDATE users SET best = ? WHERE id = ? AND best < ?'),
  rank: db.prepare('SELECT COUNT(*) + 1 AS rank FROM users WHERE best > ?'),
  board: db.prepare('SELECT username, best FROM users WHERE best > 0 ORDER BY best DESC, id ASC LIMIT ?'),
  setPrefs: db.prepare('UPDATE users SET prefs = ? WHERE id = ?'),
};

// ── auth helpers ─────────────────────────────────────────
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [, s, k] = stored.split('$');
  const key = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 32, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(k, 'base64');
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}
const b64u = (b) => Buffer.from(b).toString('base64url');
function signToken(userId) {
  const payload = b64u(JSON.stringify({ uid: userId, exp: Date.now() + 1000 * 60 * 60 * 24 * 60 }));
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function readToken(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer (.+)\.(.+)$/.exec(h);
  if (!m) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(m[1]).digest('base64url');
  if (expected.length !== m[2].length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(m[2]))) return null;
  try {
    const p = JSON.parse(Buffer.from(m[1], 'base64url').toString());
    if (p.exp < Date.now()) return null;
    return q.userById.get(p.uid) || null;
  } catch {
    return null;
  }
}
const publicUser = (u) => ({ id: u.id, username: u.username, best: u.best });
const MAX_PREFS = 4096;
function readPrefs(u) {
  try {
    const p = JSON.parse(u.prefs || '{}');
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}

// naive in-memory rate limit for auth endpoints
const hits = new Map();
function rateLimited(ip, max = 20, windowMs = 60_000) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > max;
}

// ── http ─────────────────────────────────────────────────
function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(data);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16_384) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}
const int = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0);

async function api(req, res, url) {
  const ip = req.socket.remoteAddress || '';
  const route = `${req.method} ${url.pathname}`;

  if (route === 'POST /api/register' || route === 'POST /api/login') {
    if (rateLimited(ip)) return send(res, 429, { error: 'Too many attempts, try again in a minute' });
    const { username, password } = await readJson(req);
    const name = String(username || '').trim();
    const pw = String(password || '');
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(name))
      return send(res, 400, { error: 'Username: 3–20 chars, letters, digits, _ . -' });
    if (pw.length < 6 || pw.length > 200) return send(res, 400, { error: 'Password: at least 6 characters' });
    let user = q.userByName.get(name);
    if (route === 'POST /api/register') {
      if (user) return send(res, 409, { error: 'That username is taken' });
      const r = q.insertUser.run(name, hashPassword(pw), Date.now());
      user = q.userById.get(Number(r.lastInsertRowid));
    } else if (!user || !verifyPassword(pw, user.pass_hash)) {
      return send(res, 401, { error: 'Wrong username or password' });
    }
    return send(res, 200, { token: signToken(user.id), user: publicUser(user), prefs: readPrefs(user) });
  }

  if (route === 'GET /api/me') {
    const user = readToken(req);
    if (!user) return send(res, 401, { error: 'Not logged in' });
    return send(res, 200, { user: publicUser(user), prefs: readPrefs(user) });
  }

  if (route === 'PUT /api/prefs') {
    const user = readToken(req);
    if (!user) return send(res, 401, { error: 'Not logged in' });
    const { prefs } = await readJson(req);
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return send(res, 400, { error: 'prefs must be an object' });
    // merge so different clients/features can each own their own keys
    const merged = { ...readPrefs(user), ...prefs };
    const json = JSON.stringify(merged);
    if (json.length > MAX_PREFS) return send(res, 413, { error: 'Preferences too large' });
    q.setPrefs.run(json, user.id);
    return send(res, 200, { prefs: merged });
  }

  if (route === 'POST /api/scores') {
    const user = readToken(req);
    if (!user) return send(res, 401, { error: 'Not logged in' });
    const b = await readJson(req);
    const score = int(b.score, 1e10);
    q.insertScore.run(user.id, score, int(b.lines, 1e6), int(b.level, 1e4), int(b.maxCombo, 1e4), int(b.durationSec, 1e6), Date.now());
    const isBest = score > user.best;
    if (isBest) q.setBest.run(score, user.id, score);
    const best = Math.max(score, user.best);
    return send(res, 200, { best, isBest, rank: q.rank.get(best).rank });
  }

  if (route === 'GET /api/leaderboard') {
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    return send(res, 200, { entries: q.board.all(limit) });
  }

  send(res, 404, { error: 'Not found' });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon',
};
function serveStatic(req, res, url) {
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = path.join(DIST, p);
  if (!file.startsWith(DIST)) return send(res, 403, { error: 'forbidden' });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  const ext = path.extname(file);
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (PROD) return serveStatic(req, res, url);
      send(res, 404, { error: 'In dev, the web app is served by Vite' });
    } catch (e) {
      console.error(e);
      send(res, 400, { error: 'Bad request' });
    }
  })
  .listen(PORT, () => console.log(`neurophase api on http://localhost:${PORT}${PROD ? ' (serving dist)' : ''}`));
