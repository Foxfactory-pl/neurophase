#!/usr/bin/env bash
# Uploads the built game (dist/) to the cyberfolks hosting over SSH and checks the live site.
# Used by .github/workflows/deploy.yml and by hand from your own machine:
#
#   npm run build:deploy
#   tools/deploy.sh --dry-run     # list what would change, change nothing
#   tools/deploy.sh               # upload
#
# Settings (env), defaults are production:
#   DEPLOY_SSH   ssh destination (user@host or a ~/.ssh/config alias)   fhufox@s158.cyber-folks.pl
#   DEPLOY_PORT  ssh port                                                222
#   DEPLOY_DIR   game folder on the server, inside a public_html         /home/fhufox/domains/foxfactory.pl/public_html/games/neurophase
#   DATA_DIR     database + signing key, outside public_html             <domain dir>/neurophase-data
#   SITE_URL     public URL of the game folder                           https://games.foxfactory.pl/neurophase/
#
# How files are handled:
#   - rsync without --delete: files the deploy did not upload (api/config.local.php, anything added by
#     hand) are never touched. --delay-updates swaps changed files in at the end, almost at once.
#   - The list of uploaded files is kept on the server (.ht-deploy-manifest, never served). Files from
#     the previous list that are gone from the build (old hashed assets) are removed. First deploy: nothing.
#   - api/config.local.php (where the database lives) and DATA_DIR are created once, never overwritten.
set -euo pipefail
cd "$(dirname "$0")/.."

DRY_RUN=false
case "${1:-}" in
  --dry-run|-n) DRY_RUN=true ;;
  "") ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

DEPLOY_SSH="${DEPLOY_SSH:-fhufox@s158.cyber-folks.pl}"
DEPLOY_PORT="${DEPLOY_PORT:-222}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/fhufox/domains/foxfactory.pl/public_html/games/neurophase}"
DEPLOY_DIR="${DEPLOY_DIR%/}"
DATA_DIR="${DATA_DIR:-${DEPLOY_DIR%%/public_html/*}/neurophase-data}"
DATA_DIR="${DATA_DIR%/}"
SITE_URL="${SITE_URL:-https://games.foxfactory.pl/neurophase/}"
MANIFEST=.ht-deploy-manifest

die() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error title=Deploy::$*"; else echo "error: $*" >&2; fi
  exit 1
}

# ── sanity checks ────────────────────────────────────────
[ -f dist/index.html ] && [ -f dist/api/index.php ] || die "dist/ is not a deploy build, run: npm run build:deploy"
case "$DEPLOY_DIR" in
  /*/public_html/*) ;;
  *) die "DEPLOY_DIR='${DEPLOY_DIR}' must be the full path of a folder inside public_html" ;;
esac
case "$DATA_DIR" in
  /*) ;;
  *) die "DATA_DIR='${DATA_DIR}' must be an absolute path" ;;
esac
case "$DATA_DIR" in
  */public_html|*/public_html/*) die "DATA_DIR='${DATA_DIR}' must be outside public_html" ;;
esac
for v in "$DEPLOY_DIR" "$DATA_DIR"; do
  [[ "$v" == *..* || "$v" == *"'"* ]] && die "paths must not contain '..' or quotes: ${v}"
done
[[ "$DEPLOY_PORT" =~ ^[0-9]{1,5}$ ]] || die "DEPLOY_PORT='${DEPLOY_PORT}' is not a port number"

SSH=(ssh -p "$DEPLOY_PORT" -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30)
remote() { "${SSH[@]}" "$DEPLOY_SSH" "$@"; }

echo "Target: ${DEPLOY_SSH}:${DEPLOY_DIR} (data: ${DATA_DIR})$([ "$DRY_RUN" = true ] && echo ' - DRY RUN, nothing will change')"

parent=$(dirname "$DEPLOY_DIR")
remote "test -d '${parent}'" || die "${parent} does not exist on the server (or the SSH login failed, see above)"

# ── data folder + API config ─────────────────────────────
if [ "$DRY_RUN" = true ]; then
  if remote "test -f '${DEPLOY_DIR}/api/config.local.php'"; then echo "API config exists."
  else echo "Would create ${DATA_DIR} and ${DEPLOY_DIR}/api/config.local.php."; fi
else
  remote "set -e
    umask 077; mkdir -p '${DATA_DIR}'; chmod 700 '${DATA_DIR}'
    umask 022; mkdir -p '${DEPLOY_DIR}/api'
    if [ ! -f '${DEPLOY_DIR}/api/config.local.php' ]; then
      printf '%s\n' '<?php' \"return ['data_dir' => '${DATA_DIR}'];\" > '${DEPLOY_DIR}/api/config.local.php'
      chmod 600 '${DEPLOY_DIR}/api/config.local.php'
      echo 'Created api/config.local.php'
    fi"
fi

# ── upload ───────────────────────────────────────────────
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' config.local.php .DS_Store > "$tmp/exclude"
# the same exclude list builds the manifest, so it holds exactly what rsync uploads
rsync -rl --dry-run --out-format='%n' --exclude-from="$tmp/exclude" dist/ "$tmp/empty/" \
  | grep -v '/$' | LC_ALL=C sort > "$tmp/manifest.new"
echo "Files in the build: $(wc -l < "$tmp/manifest.new")"

flags=(-rltz --delay-updates --itemize-changes --exclude-from="$tmp/exclude" -e "${SSH[*]}")
[ "$DRY_RUN" = true ] && flags+=(--dry-run)
rsync "${flags[@]}" dist/ "${DEPLOY_SSH}:${DEPLOY_DIR}/"

# ── remove files gone from the build ─────────────────────
remote "cat '${DEPLOY_DIR}/${MANIFEST}' 2>/dev/null || true" | LC_ALL=C sort > "$tmp/manifest.old"
LC_ALL=C comm -23 "$tmp/manifest.old" "$tmp/manifest.new" > "$tmp/remove"
grep -qE '(^/|(^|/)\.\.(/|$))' "$tmp/remove" && die "the manifest on the server has disallowed paths, nothing removed"
count=$(wc -l < "$tmp/remove")
if [ "$count" -eq 0 ]; then
  echo "Nothing to remove."
else
  echo "$([ "$DRY_RUN" = true ] && echo 'Would remove' || echo 'Removing') (${count}):"
  sed 's/^/  /' "$tmp/remove"
  [ "$DRY_RUN" = true ] || tr '\n' '\0' < "$tmp/remove" | remote "cd '${DEPLOY_DIR}' && xargs -0 rm -f --"
fi

if [ "$DRY_RUN" = true ]; then
  echo "Dry run done: nothing changed on the server."
  exit 0
fi

remote "umask 022 && cat > '${DEPLOY_DIR}/${MANIFEST}.new' && mv '${DEPLOY_DIR}/${MANIFEST}.new' '${DEPLOY_DIR}/${MANIFEST}'" \
  < "$tmp/manifest.new"

# ── check the live site ──────────────────────────────────
base="${SITE_URL%/}"
code=$(curl -sS -o /dev/null -w '%{http_code}' --retry 3 --retry-all-errors --retry-delay 3 "${base}/")
echo "/: HTTP ${code}"
[ "$code" = 200 ] || die "${base}/ returns ${code}"
body=$(curl -sS --retry 3 --retry-all-errors --retry-delay 3 "${base}/api/leaderboard?limit=1")
echo "/api/leaderboard: ${body}"
[[ "$body" == *'"entries"'* ]] || die "${base}/api/leaderboard does not answer with JSON (PHP or database problem)"
for path in "/${MANIFEST}" /api/config.local.php /api/.htaccess; do
  code=$(curl -sS -o /dev/null -w '%{http_code}' "${base}${path}")
  echo "${path}: HTTP ${code}"
  case "$code" in
    403|404) ;;
    *) die "${base}${path} returns ${code}, should be 403 or 404" ;;
  esac
done
echo "Deployed to ${SITE_URL}"
