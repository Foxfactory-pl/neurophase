#!/usr/bin/env node
/**
 * Prepare your real music for the game.
 *
 * Input: a folder with one audio file per layer (stem), all the same length and exported from
 * the same project (so they line up sample-accurately), e.g.
 *     my-track/drums.wav  my-track/bass.wav  my-track/lead.wav  my-track/pads.wav
 *
 * Output: public/audio/music/<name>/<layer>/NNN.m4a segments + public/audio/music/manifest.json
 *
 * Each segment carries PAD seconds of extra audio on both sides; the player trims it, which hides
 * AAC encoder priming/padding so segments join without gaps or clicks. Long tracks stream in
 * segment by segment, so a 30-minute track never sits in memory as a whole.
 *
 * Usage:
 *   node tools/segment-stems.mjs <stemsDir> [--name track1] [--bpm 128] [--seg 20] [--bitrate 192k]
 *
 * Afterwards edit manifest.json: set the tempo map ("tempo"), per-layer "gain" rules and, for level
 * tracks, "levels" (e.g. "levels": [3]); layers without "levels" (the kick) play on every level.
 * Put every level's stems in the same folder so they are cut on the same grid.
 * Re-running keeps existing tempo/gain/volume/levels settings for layers with the same id.
 * Requires ffmpeg + ffprobe on PATH.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const dir = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!dir) {
  console.error('usage: node tools/segment-stems.mjs <stemsDir> [--name track1] [--bpm 128] [--seg 20] [--bitrate 192k]');
  process.exit(1);
}
const name = opt('name', 'track');
const bpm = Number(opt('bpm', 128));
const SEG = Number(opt('seg', 20));
const PAD = 0.25;
const bitrate = opt('bitrate', '192k');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MUSIC = path.join(ROOT, 'public/audio/music');
const outDir = path.join(MUSIC, name);
const manifestPath = path.join(MUSIC, 'manifest.json');

const stems = fs
  .readdirSync(dir)
  .filter((f) => /\.(wav|flac|aiff?|mp3|m4a|ogg|opus)$/i.test(f))
  .sort();
if (!stems.length) throw new Error(`no audio files in ${dir}`);

const duration = (f) =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim());

const durations = stems.map((s) => duration(path.join(dir, s)));
const total = Math.max(...durations);
if (Math.max(...durations) - Math.min(...durations) > 0.05)
  console.warn('⚠ stems differ in length:', stems.map((s, i) => `${s}=${durations[i].toFixed(2)}s`).join(', '));
const count = Math.ceil(total / SEG);
console.log(`${stems.length} stems, ${total.toFixed(1)}s → ${count} segments of ${SEG}s`);

let old = {};
try {
  old = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch {}
const oldLayers = new Map((old.layers || []).map((l) => [l.id, l]));

const layers = [];
for (const stem of stems) {
  const id = path.basename(stem, path.extname(stem)).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const ldir = path.join(outDir, id);
  fs.rmSync(ldir, { recursive: true, force: true });
  fs.mkdirSync(ldir, { recursive: true });
  const segments = [];
  for (let i = 0; i < count; i++) {
    const file = `${String(i).padStart(3, '0')}.m4a`;
    const start = i * SEG - PAD; // may be negative for the first segment → pad with silence
    const len = SEG + 2 * PAD;
    const filters = start < 0 ? [`adelay=${Math.round(-start * 1000)}:all=1`, `apad=whole_dur=${len}`] : [`apad=whole_dur=${len}`];
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-ss', String(Math.max(0, start)), '-t', String(start < 0 ? len + start : len),
      '-i', path.join(dir, stem),
      '-af', filters.join(','),
      '-t', String(len),
      '-c:a', 'aac', '-b:a', bitrate, '-ar', '44100',
      path.join(ldir, file),
    ]);
    segments.push(`${name}/${id}/${file}`);
    process.stdout.write(`\r${id}: ${i + 1}/${count}`);
  }
  process.stdout.write('\n');
  const prev = oldLayers.get(id);
  layers.push({ id, volume: prev?.volume ?? 1, segments, gain: prev?.gain ?? { base: 1 }, ...(prev?.levels ? { levels: prev.levels } : {}) });
}

const manifest = {
  $comment: old.$comment,
  tempo: old.tempo && old.name === name ? old.tempo : [{ t: 0, bpm }],
  name,
  loop: old.loop ?? true,
  segmentSeconds: SEG,
  pad: PAD,
  layers,
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${path.relative(ROOT, manifestPath)}. Now edit "tempo" and each layer's "gain" rule.`);
