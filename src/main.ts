import './ui/styles.css';
import { AudioSystem } from './audio/audio';
import { Game, type GameEvent } from './game/game';
import { Battle } from './game/battle';
import { isAnomaly } from './game/spawner';
import { DEFAULT_MODE, MODES, getMode, modesIn, type GameMode, type ModeId } from './game/modes';
import { Input, type GameAction } from './input/input';
import { api } from './net/api';
import { GameRenderer } from './render/renderer';
import { UI, type ScreenName } from './ui/ui';
import { SeatSettings } from './ui/seats';
import { bootDone, bootProgress, bootStart } from './ui/boot';
import { installDebugTriggers } from './debug';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

const ui = new UI();
// One Game per board shape: single-player modes share the classic board and only
// swap rules at start(); co-op runs its own wider Game with two players on it.
// Battle (split layout) runs two classic Games, one per player, tied by a Battle.
// The renderer is pointed at whichever Games are current (renderer.setGames).
const games = new Map<string, Game>();
function makeGame(m: GameMode, players = m.players): Game {
  const g = new Game({ board: m.board, rules: m.rules, players });
  g.on((e) => onGameEvent(g, e));
  return g;
}
function gameFor(m: GameMode): Game {
  const key = `${m.board.w}x${m.board.h}:${m.players.length}`;
  let g = games.get(key);
  if (!g) games.set(key, (g = makeGame(m)));
  return g;
}
let battleSession: Battle | null = null;
function battleFor(m: GameMode): Battle {
  if (!battleSession) {
    // each board has a single player (slot 0) drawing from that seat's palette
    const b = new Battle(m.players.map((p) => makeGame(m, [{ index: 0, palette: p.palette }])));
    b.onEnd = onBattleOver;
    battleSession = b;
  }
  return battleSession;
}
let mode: GameMode = MODES[DEFAULT_MODE];
let game = gameFor(MODES.classic);
/** every Game on screen: one, or both battle boards */
let session: Game[] = [game];
/** the running battle, when the current mode is one */
let battle: Battle | null = null;
const audio = new AudioSystem();
const renderer = new GameRenderer($<HTMLCanvasElement>('#gl'), game, ui);
const input = new Input($('#touch'));
const logo = renderer.logo;
const seats = new SeatSettings(input);
seats.onRender = () => ui.refreshFocus();
ui.onSeatShift = (device, dir) => seats.shift(device, dir);
input.onPadActivity = (i) => {
  if (ui.current === 'players') seats.flash(i);
};

/** Make `gs` the Games on screen (rebuilding the renderer for their boards) and route input for `m`. */
function useGames(gs: Game[], m: GameMode) {
  game = gs[0];
  session = gs;
  battle = m.layout === 'split' ? battleFor(m) : null;
  renderer.setGames(gs);
  input.players = m.layout === 'solo' ? 1 : m.players.length;
  document.body.classList.toggle('coop', m.layout === 'shared');
  document.body.classList.toggle('battle', m.layout === 'split');
  layout();
}

/** the Games a mode plays on */
function gamesFor(m: GameMode): Game[] {
  return m.layout === 'split' ? battleFor(m).games : [gameFor(m)];
}

// ── layout ───────────────────────────────────────────────
function layout() {
  renderer.resize();
  input.cellPixels = renderer.cellPixels;
  document.body.classList.toggle('landscape', renderer.isLandscape);
  document.body.classList.toggle('portrait', !renderer.isLandscape);
  const multi = session.length > 1 || game.players.length > 1;
  const anchors = renderer.previewAnchors();
  const labels = [$('#next-label'), $('#next-label-2')];
  labels.forEach((el, i) => {
    const a = anchors[i];
    if (!a) return;
    // the label sits over the first preview piece; in co-op / battle the queue runs right from there
    el.style.left = `${a[0] + (multi ? renderer.cellPixels * 0.9 : 0)}px`;
    el.style.top = `${a[1]}px`;
  });
  labels[0].textContent = multi ? 'P1 NEXT' : 'NEXT';
  labels[0].classList.toggle('p1', multi);
  document.body.style.setProperty('--board-left', `${renderer.boardLeftEdge()[0]}px`);
  // battle: a name tag under each well
  battleTags.forEach((t, i) => {
    const [x, y] = renderer.boardFoot(i);
    t.el.style.left = `${x}px`;
    t.el.style.top = `${y}px`;
  });
}
const battleTags = [0, 1].map((i) => {
  const el = $(`#bt-${i}`);
  return { el, sent: el.querySelector('.bt-sent')!, lines: el.querySelector('.bt-lines')!, mult: el.querySelector('.bt-mult')! };
});
window.addEventListener('resize', layout);
layout();

// ── settings ─────────────────────────────────────────────
function applySettings() {
  const s = ui.settings;
  audio.setVolumes({ master: s.master, music: s.music, sfx: s.sfx });
  renderer.fxLevel = s.fx;
  logo.fxLevel = s.fx;
  renderer.applyGraphics(s);
}
ui.onSettings = applySettings;
applySettings();
ui.onNavSound = (k) => audio.play(k === 'move' ? 'ui_move' : 'ui_select');

// ── game flow ────────────────────────────────────────────
type Phase = 'menu' | 'playing' | 'paused' | 'over';
let phase: Phase = 'menu';

function setHud(visible: boolean) {
  $('#hud').classList.toggle('hidden', !visible);
  $('#next-label').classList.toggle('hidden', !visible);
  $('#next-label-2').classList.toggle('hidden', !visible || (game.players.length < 2 && session.length < 2));
  $('#battle-tags').classList.toggle('hidden', !visible || !battle);
  $('#pause-btn').classList.toggle('hidden', !visible || !matchMedia('(pointer: coarse)').matches);
}

/** Can `m` be played? */
function isPlayable(m: GameMode) {
  return m.available;
}

/**
 * Player slot → the Game that player controls and their slot on it: one shared Game in
 * solo and co-op; in battle each player has a board of their own where they are slot 0.
 */
function route(player: number): [Game, number] | null {
  if (battle) return session[player] ? [session[player], 0] : null;
  return player >= 0 && player < game.players.length ? [game, player] : null;
}

/** which seat (P1 = 0, P2 = 1) an event's piece belongs to */
function seatOf(g: Game, player: number): number {
  return battle ? Math.max(0, session.indexOf(g)) : player;
}

/** stereo position for sounds from a board: battle boards sit left and right */
function sidePan(g: Game): number {
  return battle ? (session.indexOf(g) === 0 ? -0.45 : 0.45) : 0;
}

function startGame(next: GameMode = mode) {
  if (!isPlayable(next)) {
    console.warn(`Mode "${next.id}" is not playable yet`);
    return;
  }
  mode = next;
  useGames(gamesFor(mode), mode);
  ui.hideAll();
  audio.startMusic();
  renderer.theme.setLevel(1, { solo: mode.layout === 'solo' });
  if (battle) battle.start(audio.beat(), mode.rules);
  else game.start(audio.beat(), mode.rules);
  phase = 'playing';
  input.mode = 'game';
  setHud(true);
}

function pauseGame() {
  if (phase !== 'playing') return;
  phase = 'paused';
  for (const g of session) g.pause();
  audio.pause();
  input.mode = 'menu';
  ui.show('pause');
}

function resumeGame() {
  if (phase !== 'paused') return;
  ui.hideAll();
  audio.resume();
  for (const g of session) g.resume();
  phase = 'playing';
  input.mode = 'game';
}

function toMenu() {
  if (phase === 'paused') audio.resume();
  phase = 'menu';
  input.mode = 'menu';
  setHud(false);
  for (const g of session) {
    g.state = 'idle';
    g.clearActive();
    g.board.reset();
  }
  // the menu always shows the classic well behind it
  const menuMode: GameMode = MODES[DEFAULT_MODE];
  useGames(gamesFor(menuMode), menuMode);
  renderer.theme.setLevel(1);
  if (!audio.music?.isPlaying) audio.startMusic();
  else audio.setMusicLevel(1);
  refreshWho();
  ui.show('menu');
}

const overTitle = $('#over-title');
const OVER_TITLE = overTitle.textContent ?? '';
function setOverTitle(text: string, cls = '') {
  overTitle.textContent = text;
  overTitle.dataset.text = text;
  overTitle.classList.remove('p1-text', 'p2-text');
  if (cls) overTitle.classList.add(cls);
}

async function onGameOver(e: Extract<GameEvent, { type: 'gameOver' }>) {
  phase = 'over';
  setOverTitle(OVER_TITLE);
  input.mode = 'menu';
  audio.stopMusic();
  $('#over-score').textContent = e.score.toLocaleString();
  $('#over-level').textContent = String(e.level);
  $('#over-lines').textContent = String(e.lines);
  $('#over-combo').textContent = String(game.maxCombo);
  $('#over-chain').textContent = game.maxChain >= 2 ? `×${game.maxChain}` : '—';
  $('#over-best').textContent = api.best.toLocaleString();
  $('#over-best-flag').classList.add('hidden');
  $('#over-note').textContent = !mode.ranked ? `${mode.name} · TEAM SCORE` : api.user ? '' : 'Log in to keep your personal best on every device.';
  const submit = (mode.ranked ? api.submit({ score: e.score, lines: e.lines, level: e.level, maxCombo: game.maxCombo, durationSec: Math.round(game.time) })
    .catch((err) => {
      $('#over-note').textContent = `Could not save score: ${err.message}`;
      return null;
    }) : Promise.resolve(null));
  await new Promise((r) => setTimeout(r, 2200)); // let the board finish powering down
  setHud(false);
  ui.show('over');
  const r = await submit;
  if (r) {
    $('#over-best').textContent = r.best.toLocaleString();
    $('#over-best-flag').classList.toggle('hidden', !r.isBest);
    if (r.rank) $('#over-note').textContent = `Global rank #${r.rank}`;
  }
  // a new game may already be running (restarted during the delay / a slow submit): restarting
  // the song now would rewind the music clock under it
  if (phase === 'over') audio.startMusic();
}

/** battle: a board topped out; the other player takes it */
async function onBattleOver(winner: number) {
  const b = battle;
  if (!b) return;
  phase = 'over';
  input.mode = 'menu';
  audio.stopMusic();
  setOverTitle(`P${winner + 1} WINS`, `p${winner + 1}-text`);
  $('#over-score').textContent = `${b.sent[0]} : ${b.sent[1]}`;
  $('#over-best-flag').classList.add('hidden');
  $('#over-note').textContent = `${mode.name} · LINES SENT  P1 ${b.sent[0]} · P2 ${b.sent[1]}`;
  await new Promise((r) => setTimeout(r, 2200)); // let the losing board finish powering down
  if (phase !== 'over') return;
  setHud(false);
  ui.show('over');
  audio.startMusic();
}

// ── audio + feedback for game events ─────────────────────
function onGameEvent(game: Game, e: GameEvent) {
  const pan = sidePan(game);
  switch (e.type) {
    case 'move': audio.play('move', { pan: pan + (e.piece.x / game.board.w - 0.5) * (battle ? 0.3 : 0.8) }); break;
    case 'rotate': audio.play('rotate', { rate: 0.95 + Math.random() * 0.1 }); break;
    case 'blocked': audio.play('blocked'); break;
    case 'softDrop': audio.play('softdrop'); break;
    case 'hardDrop':
      audio.play('harddrop', { pan });
      // electric zap over the hit for the plasma bolt
      audio.play('morph', { rate: 1.35 + Math.random() * 0.1, gain: 0.7, pan });
      input.rumble(0.6, 160, seatOf(game, e.piece.player));
      break;
    case 'lock': audio.play('lock'); break;
    case 'spawn':
      // level 5 (black & white): every new piece flips the whole look
      if (!battle) renderer.theme.flip();
      if (isAnomaly(e.piece.kind)) {
        audio.play('anomaly', { pan: pan + (e.piece.x / game.board.w - 0.5) * (battle ? 0.3 : 0.6) });
        ui.anomalyBanner({ fx: ui.settings.fx });
      }
      break;
    case 'glitch':
      // crackles get a little louder and higher as the change approaches
      audio.play('glitch', { gain: 0.7 + (4 - Math.min(4, e.beatsLeft)) * 0.12, rate: 0.9 + Math.random() * 0.25 + (4 - e.beatsLeft) * 0.05 });
      break;
    case 'morph':
      audio.play('morph', { rate: 0.92 + Math.random() * 0.16 });
      input.rumble(0.25, 80, seatOf(game, e.piece.player));
      break;
    case 'clear': {
      const n = Math.min(4, e.rows.length) as 1 | 2 | 3 | 4;
      audio.play(`clear${n}`, { rate: Math.min(1.5, 1 + (e.combo - n) * 0.04), pan });
      input.rumble(0.3 + n * 0.15, 120 + n * 60, battle ? seatOf(game, 0) : undefined);
      // chain bonus: stutter arp a semitone higher per step, slightly after the clear chime
      if (e.chain >= 2) audio.play('chain', { rate: Math.pow(2, Math.min(12, e.chain - 2) / 12), delay: 0.08, pan });
      break;
    }
    case 'garbage':
      // the opponent's rows crash in: electric crackle + a heavy hit on this side
      audio.play('morph', { rate: 0.75 + Math.random() * 0.1, pan });
      audio.play('harddrop', { rate: 0.7, gain: 0.6 + Math.min(4, e.rows) * 0.1, delay: 0.12, pan });
      input.rumble(0.5 + Math.min(4, e.rows) * 0.12, 160 + e.rows * 50, seatOf(game, 0));
      break;
    case 'overdrive': if (e.on) audio.play('overdrive'); break;
    case 'comboEnd': audio.play('comboend'); break;
    case 'levelUp':
      if (battle) {
        // two boards level up on their own: no screen-wide banner or music drop
        audio.play('drop_small', { pan });
        break;
      }
      // classic / co-op: every level has its own look and its own tracks (base layers keep going)
      renderer.theme.setLevel(e.level, { solo: mode.layout === 'solo' });
      audio.setMusicLevel(e.level);
      audio.play('drop');
      audio.levelDrop(game.rules.levelUpSlowmo.beats);
      {
        // background now; "LEVEL" on the next beat, the number on the one after, each with a small hit
        const spb = 60 / audio.bpm();
        const b = audio.beat();
        let toNext = (Math.floor(b) + 1 - b) * spb;
        if (toNext < 0.15) toNext += spb; // too close to land cleanly: use the following beat
        audio.play('drop_small', { delay: toNext, rate: 1.2, gain: 0.8 });
        audio.play('drop_small', { delay: toNext + spb, rate: 0.9 });
        // hold until the slow motion ends (it lasts levelUpSlowmo.beats from now)
        const numAt = toNext + spb;
        const holdMs = Math.max(1500, (game.rules.levelUpSlowmo.beats * spb - numAt) * 1000 + 300);
        ui.levelBanner(e.level, { wordAtMs: toNext * 1000, numAtMs: numAt * 1000, holdMs, fx: ui.settings.fx });
      }
      input.rumble(0.8, 400);
      break;
    case 'gameOver':
      audio.play('gameover', { pan });
      input.rumble(1, 600, battle ? seatOf(game, 0) : undefined);
      if (!battle) onGameOver(e); // battle: Battle.onEnd → onBattleOver
      break;
  }
}

input.onGame = (a: GameAction, player: number) => {
  if (phase !== 'playing') return;
  if (a === 'pause') return pauseGame();
  const r = route(player);
  if (!r) return;
  const [g, slot] = r;
  switch (a) {
    case 'left': g.move(-1, slot); break;
    case 'right': g.move(1, slot); break;
    case 'rotateCW': g.rotate(1, slot); break;
    case 'rotateCCW': g.rotate(-1, slot); break;
    case 'softDrop': g.softDrop(slot); break;
    case 'hardDrop': g.hardDrop(slot); break;
  }
};
input.onMenu = (a) => ui.nav(a);
input.onDevice = (d) => {
  document.querySelectorAll('.device-hint').forEach((el) => {
    el.textContent = d === 'gamepad' ? 'Gamepad connected · press A' : d === 'touch' ? 'Tap to begin' : 'Press ENTER';
  });
};
$('#pause-btn').addEventListener('click', pauseGame);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseGame();
});

// ── menu actions ─────────────────────────────────────────
function refreshWho() {
  $('#who').textContent = api.user ? `◆ ${api.user.username} · BEST ${api.user.best.toLocaleString()}` : api.guestBest ? `GUEST · BEST ${api.guestBest.toLocaleString()}` : 'GUEST';
  const acc = document.querySelector('#btn-account');
  if (acc) acc.textContent = api.user ? 'ACCOUNT' : 'LOG IN';
}

async function doAuth(kind: 'login' | 'register') {
  const err = $('#login-error');
  err.textContent = '';
  try {
    await api.auth(kind, $<HTMLInputElement>('#f-user').value, $<HTMLInputElement>('#f-pass').value);
    $<HTMLInputElement>('#f-pass').value = '';
    seats.syncFromAccount();
    refreshWho();
    ui.show('menu');
  } catch (e) {
    err.textContent = (e as Error).message;
  }
}

async function showLeaderboard() {
  const list = $('#lb-list');
  list.innerHTML = '<li><span>LOADING…</span></li>';
  ui.show('leaderboard', { push: true });
  try {
    const { entries } = await api.leaderboard(10);
    list.innerHTML = '';
    if (!entries.length) list.innerHTML = '<li><span>No scores yet. Be the first.</span></li>';
    for (const e of entries) {
      const li = document.createElement('li');
      if (e.username === api.user?.username) li.className = 'me';
      const name = document.createElement('span');
      name.textContent = e.username;
      const best = document.createElement('b');
      best.textContent = e.best.toLocaleString();
      li.append(name, best);
      list.appendChild(li);
    }
  } catch (e) {
    list.innerHTML = '';
    const li = document.createElement('li');
    li.textContent = `Offline: ${(e as Error).message}`;
    list.appendChild(li);
  }
}

ui.onAction = async (action: string, screen: ScreenName, data?: DOMStringMap) => {
  switch (action) {
    case 'enter':
      await audio.unlock();
      audio.startMusic();
      refreshWho();
      ui.show('menu');
      break;
    case 'confirm':
      if (screen === 'title') ui.onAction('enter', screen);
      break;
    case 'single': {
      // With one single-player mode it starts straight away; once there are more,
      // this is where a mode-select screen (listing modesIn('single')) opens.
      const singles = modesIn('single');
      startGame(singles.includes(mode) ? mode : singles[0]);
      break;
    }
    case 'multi': ui.show('multi', { push: true }); break;
    // data-mode picks a specific mode; without it (PLAY AGAIN) the last mode is replayed
    case 'play': startGame(getMode(data?.mode) ?? mode); break;
    case 'account':
      if (api.user) {
        $('#acc-name').textContent = api.user.username;
        $('#acc-best').textContent = api.user.best.toLocaleString();
        ui.show('account', { push: true });
      } else ui.show('login', { push: true });
      break;
    case 'login': doAuth('login'); break;
    case 'register': doAuth('register'); break;
    case 'logout': api.logout(); refreshWho(); ui.show('menu'); break;
    case 'leaderboard': showLeaderboard(); break;
    case 'settings': ui.show('settings', { push: true }); break;
    case 'sound': ui.show('sound', { push: true }); break;
    case 'graphics': ui.show('graphics', { push: true }); break;
    case 'controls': ui.show('controls', { push: true }); break;
    case 'players':
      ui.show('players', { push: true });
      seats.render();
      break;
    case 'resume': resumeGame(); break;
    case 'restart': audio.resume(); startGame(); break;
    case 'quit': toMenu(); break;
    case 'back':
      if (screen === 'pause') resumeGame();
      else if (!ui.pop() && screen !== 'menu' && screen !== 'title') ui.show(phase === 'paused' ? 'pause' : 'menu');
      break;
  }
};

// ── main loop ────────────────────────────────────────────
let last = performance.now();
let signalTimer = 0;
const hud = {
  score: $('#h-score'), best: $('#h-best'), level: $('#h-level'), lines: $('#h-lines'), bpm: $('#h-bpm'),
  combo: $('#h-combo'), mult: $('#h-mult'), fill: $('#h-combo-fill'), beats: [...document.querySelectorAll('#h-beats i')],
};
let shownScore = 0;

function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  input.update(dt);
  const beat = audio.beat();
  for (const g of session) g.update(dt, beat);

  signalTimer -= dt;
  if (signalTimer <= 0) {
    signalTimer = 0.1;
    const playing = phase === 'playing' || phase === 'paused';
    audio.setSignals({
      progress: playing ? Math.max(...session.map((g) => g.progress)) : 0,
      combo: playing ? Math.max(...session.map((g) => g.combo)) : 0,
      danger: playing ? Math.max(...session.map((g) => g.danger)) : 0,
    });
  }

  if (battle && (phase === 'playing' || phase === 'over')) {
    battleTags.forEach((t, i) => {
      const g = session[i];
      if (!g) return;
      t.sent.textContent = String(battle!.sent[i]);
      t.lines.textContent = String(g.lines);
      t.mult.textContent = g.combo > 0 ? `×${g.multiplier.toFixed(1)}` : '';
      t.el.classList.toggle('od', g.overdrive);
    });
  } else if (phase === 'playing' || phase === 'over') {
    shownScore += (game.score - shownScore) * Math.min(1, dt * 10);
    if (Math.abs(game.score - shownScore) < 1) shownScore = game.score;
    hud.score.textContent = Math.round(shownScore).toLocaleString();
    hud.best.textContent = Math.max(api.best, game.score).toLocaleString();
    hud.level.textContent = String(game.level);
    hud.lines.textContent = String(game.lines);
    hud.bpm.textContent = audio.bpm().toFixed(0);
    hud.combo.classList.toggle('on', game.combo > 0);
    hud.combo.classList.toggle('od', game.overdrive);
    hud.mult.textContent = `×${game.multiplier.toFixed(1)}`;
    hud.fill.style.width = `${game.combo > 0 ? (game.comboTimer / game.comboWindow) * 100 : 0}%`;
    const b = ((Math.floor(beat) % 4) + 4) % 4;
    hud.beats.forEach((el, i) => el.classList.toggle('on', i === b && beat - Math.floor(beat) < 0.5));
  }

  renderer.update(dt, beat, audio.bands());
  requestAnimationFrame(frame);
}

// ── boot ─────────────────────────────────────────────────
(async () => {
  bootStart();
  requestAnimationFrame(frame);
  await Promise.all([
    audio.load(bootProgress),
    api.restore().then(() => seats.syncFromAccount()),
    new Promise((r) => setTimeout(r, 600)),
  ]);
  input.onDevice(matchMedia('(pointer: coarse)').matches ? 'touch' : input.padConnected ? 'gamepad' : 'keyboard');
  ui.show('title');
  bootDone();
})();

// test triggers (next level, anomaly): localhost / dev server only, see debug.ts
installDebugTriggers(() => (phase === 'playing' ? game : null), $('#h-level').parentElement!);

// debug handle for automated smoke tests (dev builds only)
if (import.meta.env.DEV) {
  (window as unknown as { __np: unknown }).__np = {
    get game() { return game; },
    get session() { return session; },
    get battle() { return battle; },
    audio, renderer, input, seats,
    modes: MODES as Record<ModeId, GameMode>,
  };
}
