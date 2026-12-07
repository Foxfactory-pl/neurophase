import './ui/styles.css';
import { AudioSystem } from './audio/audio';
import { Game, type GameEvent } from './game/game';
import { Input, type GameAction } from './input/input';
import { api } from './net/api';
import { GameRenderer } from './render/renderer';
import { UI, type ScreenName } from './ui/ui';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

const ui = new UI();
const game = new Game();
const audio = new AudioSystem();
const renderer = new GameRenderer($<HTMLCanvasElement>('#gl'), game, ui);
const input = new Input($('#touch'));

// ── layout ───────────────────────────────────────────────
function layout() {
  renderer.resize();
  input.cellPixels = renderer.cellPixels;
  document.body.classList.toggle('landscape', renderer.isLandscape);
  document.body.classList.toggle('portrait', !renderer.isLandscape);
  const [nx, ny] = renderer.previewAnchor();
  const nl = $('#next-label');
  nl.style.left = `${nx}px`;
  nl.style.top = `${ny}px`;
}
window.addEventListener('resize', layout);
layout();

// ── settings ─────────────────────────────────────────────
function applySettings() {
  const s = ui.settings;
  audio.setVolumes({ master: s.master, music: s.music, sfx: s.sfx });
  renderer.fxLevel = s.fx;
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
  $('#pause-btn').classList.toggle('hidden', !visible || !matchMedia('(pointer: coarse)').matches);
}

function startGame() {
  ui.hideAll();
  audio.startMusic();
  game.start(audio.beat());
  phase = 'playing';
  input.mode = 'game';
  setHud(true);
}

function pauseGame() {
  if (phase !== 'playing') return;
  phase = 'paused';
  game.pause();
  audio.pause();
  input.mode = 'menu';
  ui.show('pause');
}

function resumeGame() {
  if (phase !== 'paused') return;
  ui.hideAll();
  audio.resume();
  game.resume();
  phase = 'playing';
  input.mode = 'game';
}

function toMenu() {
  if (phase === 'paused') audio.resume();
  phase = 'menu';
  input.mode = 'menu';
  setHud(false);
  game.state = 'idle';
  game.active = null;
  game.board.reset();
  if (!audio.music?.isPlaying) audio.startMusic();
  refreshWho();
  ui.show('menu');
}

async function onGameOver(e: Extract<GameEvent, { type: 'gameOver' }>) {
  phase = 'over';
  input.mode = 'menu';
  audio.stopMusic();
  $('#over-score').textContent = e.score.toLocaleString();
  $('#over-level').textContent = String(e.level);
  $('#over-lines').textContent = String(e.lines);
  $('#over-combo').textContent = String(game.maxCombo);
  $('#over-best').textContent = api.best.toLocaleString();
  $('#over-best-flag').classList.add('hidden');
  $('#over-note').textContent = api.user ? '' : 'Log in to keep your personal best on every device.';
  const submit = api
    .submit({ score: e.score, lines: e.lines, level: e.level, maxCombo: game.maxCombo, durationSec: Math.round(game.time) })
    .catch((err) => {
      $('#over-note').textContent = `Could not save score: ${err.message}`;
      return null;
    });
  await new Promise((r) => setTimeout(r, 1500));
  setHud(false);
  ui.show('over');
  const r = await submit;
  if (r) {
    $('#over-best').textContent = r.best.toLocaleString();
    $('#over-best-flag').classList.toggle('hidden', !r.isBest);
    if (r.rank) $('#over-note').textContent = `Global rank #${r.rank}`;
  }
  audio.startMusic();
}

// ── audio + feedback for game events ─────────────────────
game.on((e) => {
  switch (e.type) {
    case 'move': audio.play('move', { pan: (e.piece.x / game.board.w - 0.5) * 0.8 }); break;
    case 'rotate': audio.play('rotate', { rate: 0.95 + Math.random() * 0.1 }); break;
    case 'blocked': audio.play('blocked'); break;
    case 'softDrop': audio.play('softdrop'); break;
    case 'step': audio.play('step', { rate: 1 + e.piece.y / 40 }); break;
    case 'hardDrop': audio.play('harddrop'); input.rumble(0.4, 90); break;
    case 'lock': audio.play('lock'); break;
    case 'clear': {
      const n = Math.min(4, e.rows.length) as 1 | 2 | 3 | 4;
      audio.play(`clear${n}`, { rate: Math.min(1.5, 1 + (e.combo - n) * 0.04) });
      input.rumble(0.3 + n * 0.15, 120 + n * 60);
      break;
    }
    case 'overdrive': if (e.on) audio.play('overdrive'); break;
    case 'comboEnd': audio.play('comboend'); break;
    case 'levelUp': audio.play('levelup'); break;
    case 'gameOver': audio.play('gameover'); input.rumble(1, 600); onGameOver(e); break;
  }
});

input.onGame = (a: GameAction) => {
  if (phase !== 'playing') return;
  switch (a) {
    case 'left': game.move(-1); break;
    case 'right': game.move(1); break;
    case 'rotateCW': game.rotate(1); break;
    case 'rotateCCW': game.rotate(-1); break;
    case 'softDrop': game.softDrop(); break;
    case 'hardDrop': game.hardDrop(); break;
    case 'pause': pauseGame(); break;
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
  $('#btn-account').textContent = api.user ? 'ACCOUNT' : 'LOG IN';
}

async function doAuth(kind: 'login' | 'register') {
  const err = $('#login-error');
  err.textContent = '';
  try {
    await api.auth(kind, $<HTMLInputElement>('#f-user').value, $<HTMLInputElement>('#f-pass').value);
    $<HTMLInputElement>('#f-pass').value = '';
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

ui.onAction = async (action: string, screen: ScreenName) => {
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
    case 'play': startGame(); break;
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
    case 'controls': ui.show('controls', { push: true }); break;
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
  game.update(dt, beat);

  signalTimer -= dt;
  if (signalTimer <= 0) {
    signalTimer = 0.1;
    const playing = phase === 'playing' || phase === 'paused';
    audio.setSignals({
      progress: playing ? game.progress : 0,
      combo: playing ? game.combo : 0,
      danger: playing ? game.danger : 0,
    });
  }

  if (phase === 'playing' || phase === 'over') {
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
  ui.show('loading');
  requestAnimationFrame(frame);
  await Promise.all([
    audio.load((p) => ($('#load-fill').style.width = `${p * 100}%`)),
    api.restore(),
    new Promise((r) => setTimeout(r, 600)),
  ]);
  input.onDevice(matchMedia('(pointer: coarse)').matches ? 'touch' : input.padConnected ? 'gamepad' : 'keyboard');
  ui.show('title');
})();

// debug handle for automated smoke tests (dev builds only)
if (import.meta.env.DEV) (window as unknown as { __np: unknown }).__np = { game, audio, renderer };
