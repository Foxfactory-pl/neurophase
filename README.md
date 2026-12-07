# neurophase

A sci-fi falling-block puzzle game with trance visuals and an adaptive, layered electronic soundtrack.
Pieces spawn at the top and **jump one row on the beat** of the music; the track's tempo map drives the
game speed. Clear rows quickly to build **OVERDRIVE** (a time-limited score multiplier that also pushes the music).

- three.js renderer: neon glass cells, beat-reactive hyperspace tunnel, bloom, chromatic aberration, particles
- Keyboard, gamepad (standard mapping, rumble) and touch gestures; phone/tablet portrait and landscape layouts
- Accounts + personal best + leaderboard (one small PHP file, SQLite)
- Layered music engine: sample-accurate, segment-streamed stems with game-driven layer volumes

## Run it

Requires Node ≥ 22 for the build, and for the API either PHP 8.2+ with `pdo_sqlite` or Docker
(`tools/dev-api.sh` picks whichever works). On your machine, in the repo root:

```bash
npm install
npm run dev          # Vite on :5173 + API on :8917 (API_PORT to change)
```

Open http://localhost:5173. For a phone on the same Wi‑Fi use `http://<your-LAN-IP>:5173`
(note: browsers expose the Gamepad API only on secure origins, so gamepads work on `localhost` or HTTPS, not on a LAN IP).

Production: https://games.foxfactory.pl/neurophase/ on the cyberfolks hosting, deployed over SSH by GitHub Actions
on every push to `main`, or by hand with `npm run build:deploy && tools/deploy.sh`. See [docs/deploy.md](docs/deploy.md).
The API keeps its SQLite database and token signing key in `data/` locally (outside the web root in production).

Other scripts: `npm test` (game logic + tempo map), `npm run typecheck`, `node tools/smoke.mjs` (headless screenshots, needs Chromium).

## Controls

| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Move | ← → / A D | D-pad, left stick | drag sideways |
| Rotate | ↑ / X | A, RB | tap (right ⅔) |
| Rotate back | Z / Q | B, X, LB | tap left ⅓, flick up |
| Soft drop | ↓ / S | D-pad ↓ | drag down |
| Hard drop | Space | D-pad ↑, Y, RT | flick down |
| Pause | Esc / P | Start | ❚❚ button |

## Gameplay tuning

Everything lives in [`src/game/config.ts`](src/game/config.ts):

- `tierWeight(tier, d)` – spawn ratio curves. Shapes are grouped in tiers (simple → classic → weird → anomaly) in
  [`src/game/shapes.ts`](src/game/shapes.ts) (ASCII art, add your own). Early on simple shapes dominate; weird ones
  appear around difficulty 0.12, anomalies around 0.42, and both keep growing.
- `gravityBeats(d)` – beats between gravity jumps (2 → 1 → ½ → ¼ as difficulty rises).
- `comboWindow`, `comboMultStep`, `overdriveAt` – the overdrive bonus.
- `allowRotation`, board size, scoring.

## Music

The game plays **layers (stems)** in sample-accurate sync and fades each one up/down from game signals:

- `progress` 0..1: how far into the game (level-based)
- `combo`: current overdrive combo count (0 when the bonus expires)
- `danger` 0..1: how full the well is

### Level tracks

In classic and co-op every level has its own look (see [`src/render/levelThemes.ts`](src/render/levelThemes.ts)) and its
own music. A layer tagged with `"levels"` only plays on those levels; a layer without it (the kick) plays all the time.
All layers run on one clock, so on a level-up the new level's stems fade in (≈2 s, under the level-up drop) at exactly
the song position the kick is at, and the old level's stems fade out. Levels above the highest tagged one reuse it
(the placeholders tag 1–6, so level 7+ keeps the level 6 stems). Only the current level's stems stream; the next
level's are fetched ahead so the switch is instant. Battle (CROSSTALK) stays on level 1 music and look.

```jsonc
"layers": [
  { "id": "kick",      "gain": { "base": 1 } },                 // every level
  { "id": "l1-synth",  "gain": { "base": 0.6 }, "levels": [1] },
  { "id": "l2-club",   "gain": { "base": 0.7 }, "levels": [2] },
  { "id": "l6-drive",  "gain": { "base": 0.7 }, "levels": [6] } // levels 6, 7, 8, …
]
```

Export every level's stems from one project at the same tempo and length (a slightly shorter stem just goes quiet at
the end of the loop) and run them through `segment-stems.mjs` together, then add `"levels"` in the manifest.

### Adding your track

1. Export each layer as its own file, all the same length, from the same project (e.g. `drums.wav`, `bass.wav`, `lead.wav`, `pads.wav`).
   Put them in one folder outside `public/`.
2. In the repo root on your machine (needs `ffmpeg`):

   ```bash
   node tools/segment-stems.mjs ~/music/neurophase-stems --name track1 --bpm 128
   ```

   This cuts every stem into 20 s AAC segments with overlap padding (joins are gapless, verified) and writes
   `public/audio/music/manifest.json`. Long tracks stream segment by segment, so 30 minutes never sits in memory at once.
3. Edit the manifest:

```jsonc
{
  "tempo": [ { "t": 0, "bpm": 128 }, { "t": 600, "bpm": 132 }, { "t": 1500, "bpm": 140 } ], // seconds → BPM, linear ramps
  "loop": true,
  "layers": [
    { "id": "pads",  "volume": 0.9, "gain": { "base": 1 } },                                   // always on
    { "id": "drums", "volume": 1.0, "gain": { "base": 0.3, "progress": [0.05, 0.25] } },       // grows in early
    { "id": "lead",  "volume": 0.9, "gain": { "progress": [0.5, 0.9], "combo": [2, 5] } },     // late game OR overdrive
    { "id": "bass",  "volume": 1.0, "gain": { "base": 0.6, "danger": [0.6, 0.9] } }            // swells when in danger
  ]
}
```

`gain = volume × max(base, ramp(progress), ramp(combo), ramp(danger))`, where `ramp([a, b])` goes 0→1 as the signal goes a→b.
Changes are smoothed (~0.2 s). The tempo map is what the beat clock follows, so if your BPM rises over the track, the game speeds up with it.

The current placeholders (a kick plus level stems for levels 1–6, 128 BPM, 8-bar loop) are generated by
`node tools/gen-placeholder-audio.mjs --music` (`npm run audio:placeholders` also regenerates the sound effects).

### Sound effects

`public/audio/sfx/*.wav`: replace any file with your own (same name; wav/mp3/m4a all decode). Per-effect base gains are in
[`src/audio/audio.ts`](src/audio/audio.ts) (`SFX_GAIN`).

## Layout

```
src/game      rules: shapes, spawn curve, board, game state machine (pure TS, unit-tested)
src/audio     AudioSystem (buses, sfx, beat clock), MusicPlayer (segment streaming), TempoMap
src/render    three.js: cells shader, tunnel background, particles, post-processing, animations
src/input     keyboard / gamepad / touch → actions
src/ui        HTML overlay screens + HUD
server/php    API (PHP + PDO SQLite), deployed as api/ next to the game
tools/        dev API launcher, deploy script, placeholder audio generator, stem segmenter, headless smoke test
```

Note: scores are submitted by the client, so a determined player can fake one. Fine for personal bests; server-side
replay validation would be the next step for a competitive leaderboard.
