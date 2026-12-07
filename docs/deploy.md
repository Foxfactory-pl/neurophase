# Deploying to cyberfolks

The game lives at **https://games.foxfactory.pl/neurophase/** on the cyberfolks shared hosting
(DirectAdmin, server `s158.cyber-folks.pl`, account `fhufox`, SSH on port 222). The `games.foxfactory.pl`
subdomain serves `~/domains/foxfactory.pl/public_html/games/`. Each game gets its own folder there, so
other games can sit next to `neurophase/`.

## What goes where

| On the server | What |
|---|---|
| `public_html/games/neurophase/` | the built game (`dist/`): `index.html`, `assets/`, `audio/`, `fonts/`, `.htaccess` |
| `public_html/games/neurophase/api/` | the API: `index.php` + `.htaccess` (every `/api/*` request goes to `index.php`) |
| `public_html/games/neurophase/api/config.local.php` | where the data folder is. Created by the first deploy, never overwritten or served |
| `~/domains/foxfactory.pl/neurophase-data/` | SQLite database (`neurophase.db`) and the token signing key (`secret`). Outside the web root |

The API is plain PHP 8.2 with PDO SQLite ([`server/php/index.php`](../server/php/index.php)). No Node runs on the
server: the web server serves the game files directly.

## How a deploy works

[`tools/deploy.sh`](../tools/deploy.sh) does the upload, both from GitHub Actions and from your own machine:

- Creates the data folder and `api/config.local.php` if they are missing.
- Uploads `dist/` with `rsync` over SSH. There is **no** `--delete`: files the deploy did not upload are
  never touched. Changed files are swapped in at the end, almost at once (`--delay-updates`).
- Keeps a list of the uploaded files on the server (`.ht-deploy-manifest`, never served). Next time it
  removes only files from that list that are gone from the build (old hashed assets).
- Checks the live site: the page answers 200, `api/leaderboard` answers with JSON, and the manifest and
  `api/config.local.php` are not served (403/404).

The workflow [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) runs tests and the build on every pull
request and push to `main`. After a push to `main` (a merged PR) it also deploys. You can also start it by hand.

## Deploy from your own machine

**Where:** local terminal on your computer, in the repo root. Your own SSH key must be allowed on the
hosting (it already is if `ssh -p 222 fhufox@s158.cyber-folks.pl` logs you in).

```bash
npm run build:deploy
```

```bash
tools/deploy.sh --dry-run
```

```bash
tools/deploy.sh
```

`--dry-run` lists what would be uploaded and removed and changes nothing.

## Setting up GitHub Actions

### 1. Deploy key

A separate SSH key just for this repository. If it ever leaks, you remove one line from
`authorized_keys` and nothing else changes.

**Where:** local terminal on your computer, in any temporary folder.

```bash
ssh-keygen -t ed25519 -N "" -C github-neurophase-deploy -f neurophase_deploy
```

Add the public key to the hosting (this logs in with your own key):

```bash
ssh -p 222 fhufox@s158.cyber-folks.pl 'cat >> ~/.ssh/authorized_keys' < neurophase_deploy.pub
```

The server's fingerprint, so the workflow only ever talks to the real server:

```bash
ssh-keyscan -p 222 s158.cyber-folks.pl > neurophase_deploy.known_hosts
```

### 2. Secret and variables

**Where:** local terminal on your computer, in the folder with the files from step 1, with `gh` logged in
(or GitHub → `Foxfactory-pl/neurophase` → **Settings** → **Secrets and variables** → **Actions**).

```bash
gh secret set SSH_PRIVATE_KEY -R Foxfactory-pl/neurophase < neurophase_deploy
```

```bash
gh variable set SSH_KNOWN_HOSTS -R Foxfactory-pl/neurophase < neurophase_deploy.known_hosts
```

Then delete the three local `neurophase_deploy*` files.

These two are all you need. The rest have production defaults in `tools/deploy.sh`. Set them only to deploy somewhere else:

| Variable | Default |
|---|---|
| `DEPLOY_SSH` | `fhufox@s158.cyber-folks.pl` |
| `DEPLOY_PORT` | `222` |
| `DEPLOY_DIR` | `/home/fhufox/domains/foxfactory.pl/public_html/games/neurophase` |
| `DATA_DIR` | `/home/fhufox/domains/foxfactory.pl/neurophase-data` |
| `SITE_URL` | `https://games.foxfactory.pl/neurophase/` |

The deploy job uses the GitHub environment `production`. It is created automatically, and you can add
protection rules to it (e.g. require approval for each deploy).

### 3. Run it by hand

**Where:** GitHub → `Foxfactory-pl/neurophase` → **Actions** → **Deploy** → **Run workflow** → branch `main`,
optionally tick `dry_run`. Or from your local terminal:

```bash
gh workflow run deploy.yml -R Foxfactory-pl/neurophase --ref main -f dry_run=true
```

## Troubleshooting

- **`Permission denied (publickey)`:** the public key is not in `~/.ssh/authorized_keys` on the server, or
  `SSH_PRIVATE_KEY` does not match it.
- **`Host key verification failed`:** `SSH_KNOWN_HOSTS` is empty or the server's key changed. Run
  `ssh-keyscan` again and update the variable.
- **`api/leaderboard does not answer with JSON`:** PHP or the database failed. Check
  `~/domains/foxfactory.pl/logs/` on the server (error log), and that `neurophase-data/` is writable.
- **Back up the scores:** copy `~/domains/foxfactory.pl/neurophase-data/neurophase.db` (with
  `-wal`/`-shm` files if present) off the server.
