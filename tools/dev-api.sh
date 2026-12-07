#!/usr/bin/env bash
# Local API for `npm run dev`: PHP's built-in server with server/php/index.php as the router.
# Uses the local php when it has pdo_sqlite, otherwise the official php:8.2-cli Docker image
# (the same PHP version as the cyberfolks hosting). Data goes to ./data (database + signing key).
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${API_PORT:-8917}"
mkdir -p data

if command -v php >/dev/null && php -m 2>/dev/null | grep -qi '^pdo_sqlite$'; then
  echo "neurophase api on http://localhost:${PORT} (local php)"
  exec php -S "127.0.0.1:${PORT}" server/php/index.php
fi

if command -v docker >/dev/null; then
  echo "neurophase api on http://localhost:${PORT} (php:8.2-cli in Docker; local php has no pdo_sqlite)"
  exec docker run --rm --init --name "neurophase-api-${PORT}" \
    -u "$(id -u):$(id -g)" -p "127.0.0.1:${PORT}:${PORT}" \
    -v "$PWD:/app" -w /app php:8.2-cli \
    php -S "0.0.0.0:${PORT}" server/php/index.php
fi

echo "No PHP with pdo_sqlite and no Docker. Install one of them, e.g.: sudo apt install php-sqlite3" >&2
exit 1
