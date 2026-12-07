<?php
/**
 * NEUROPHASE API (PHP 8.2+, PDO SQLite, no other dependencies).
 *
 *   POST /api/register   { username, password }        → { token, user, prefs }
 *   POST /api/login      { username, password }        → { token, user, prefs }
 *   GET  /api/me         (Bearer)                       → { user, prefs }
 *   PUT  /api/prefs      (Bearer) { prefs }             → { prefs }   (client preferences, merged key by key)
 *   POST /api/scores     (Bearer) { score, lines, level, maxCombo, durationSec } → { best, isBest, rank }
 *   GET  /api/leaderboard?limit=10                      → { entries: [{ username, best }] }
 *
 * Production (cyberfolks): deployed as <game>/api/index.php, the .htaccess next to it sends every
 * /api/* request here. Local dev: `php -S` with this file as the router (tools/dev-api.sh).
 *
 * Data directory (SQLite database + token signing key), first match wins:
 *   1. env NEUROPHASE_DATA
 *   2. 'data_dir' from config.local.php next to this file (created on the server by the deploy)
 *   3. <repo>/data (local dev)
 * Keep it outside the web root in production.
 */

declare(strict_types=1);

const TOKEN_TTL = 60 * 60 * 24 * 60; // 60 days
const MAX_PREFS = 4096;
const MAX_BODY = 16384;

function send(int $status, array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function dataDir(): string
{
    $dir = getenv('NEUROPHASE_DATA') ?: '';
    if ($dir === '' && is_file(__DIR__ . '/config.local.php')) {
        $cfg = require __DIR__ . '/config.local.php';
        $dir = is_array($cfg) ? (string)($cfg['data_dir'] ?? '') : '';
    }
    if ($dir === '') $dir = dirname(__DIR__, 2) . '/data';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true)) {
        error_log("neurophase: cannot create data dir {$dir}");
        send(500, ['error' => 'Server misconfigured']);
    }
    return rtrim($dir, '/');
}

function secret(string $dir): string
{
    $env = getenv('NEUROPHASE_SECRET');
    if ($env) return $env;
    $f = "{$dir}/secret";
    if (!is_file($f)) {
        $old = umask(077);
        file_put_contents($f, bin2hex(random_bytes(32)), LOCK_EX);
        umask($old);
    }
    return trim((string)file_get_contents($f));
}

function db(string $dir): PDO
{
    $db = new PDO("sqlite:{$dir}/neurophase.db", null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA journal_mode = WAL');
    $db->exec("
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pass_hash TEXT NOT NULL,
        best INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        prefs TEXT NOT NULL DEFAULT '{}'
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
      CREATE TABLE IF NOT EXISTS auth_hits (ip TEXT NOT NULL, t INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS auth_hits_ip ON auth_hits(ip, t);
    ");
    // databases created before per-user preferences existed
    $cols = array_column($db->query('PRAGMA table_info(users)')->fetchAll(), 'name');
    if (!in_array('prefs', $cols, true)) $db->exec("ALTER TABLE users ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'");
    return $db;
}

function nowMs(): int
{
    return (int)floor(microtime(true) * 1000);
}

function b64u(string $s): string
{
    return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
}

function b64uDecode(string $s): string|false
{
    return base64_decode(strtr($s, '-_', '+/'), true);
}

function signToken(int $uid, string $secret): string
{
    $payload = b64u(json_encode(['uid' => $uid, 'exp' => nowMs() + TOKEN_TTL * 1000]));
    return $payload . '.' . b64u(hash_hmac('sha256', $payload, $secret, true));
}

function authUser(PDO $db, string $secret): ?array
{
    $h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/', $h, $m)) return null;
    if (!hash_equals(b64u(hash_hmac('sha256', $m[1], $secret, true)), $m[2])) return null;
    $raw = b64uDecode($m[1]);
    $p = $raw === false ? null : json_decode($raw, true);
    if (!is_array($p) || !isset($p['uid'], $p['exp']) || $p['exp'] < nowMs()) return null;
    $st = $db->prepare('SELECT * FROM users WHERE id = ?');
    $st->execute([(int)$p['uid']]);
    return $st->fetch() ?: null;
}

function requireUser(PDO $db, string $secret): array
{
    return authUser($db, $secret) ?? send(401, ['error' => 'Not logged in']);
}

function publicUser(array $u): array
{
    return ['id' => (int)$u['id'], 'username' => $u['username'], 'best' => (int)$u['best']];
}

/** stored preferences as a JSON object (always encodes as {} rather than []) */
function readPrefs(array $u): object
{
    $p = json_decode($u['prefs'] ?? '{}');
    return is_object($p) ? $p : new stdClass();
}

function body(): array
{
    $raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
    if ($raw === false || strlen($raw) > MAX_BODY) send(413, ['error' => 'Request too large']);
    if ($raw === '') return [];
    $b = json_decode($raw, true);
    if (!is_array($b)) send(400, ['error' => 'Bad request']);
    return $b;
}

function clampInt(mixed $v, int $max): int
{
    return is_int($v) || is_float($v) ? (int)max(0, min($max, floor($v))) : 0;
}

/** at most $max auth attempts per IP per minute */
function rateLimited(PDO $db, string $ip, int $max = 20): bool
{
    $now = time();
    $db->prepare('DELETE FROM auth_hits WHERE t < ?')->execute([$now - 60]);
    $db->prepare('INSERT INTO auth_hits (ip, t) VALUES (?, ?)')->execute([$ip, $now]);
    $st = $db->prepare('SELECT COUNT(*) FROM auth_hits WHERE ip = ?');
    $st->execute([$ip]);
    return (int)$st->fetchColumn() > $max;
}

// ── routing ──────────────────────────────────────────────
// the part of the path after ".../api/", e.g. "login" (works both behind .htaccess and under php -S)
$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$pos = strrpos($path, '/api/');
if ($pos === false) send(404, ['error' => 'Not found']);
$route = $_SERVER['REQUEST_METHOD'] . ' ' . trim(substr($path, $pos + 5), '/');

try {
    $dir = dataDir();
    $db = db($dir);
    $secret = secret($dir);

    switch ($route) {
        case 'POST register':
        case 'POST login': {
            if (rateLimited($db, $_SERVER['REMOTE_ADDR'] ?? '')) send(429, ['error' => 'Too many attempts, try again in a minute']);
            $b = body();
            $name = trim((string)($b['username'] ?? ''));
            $pw = (string)($b['password'] ?? '');
            if (!preg_match('/^[A-Za-z0-9_.-]{3,20}$/', $name)) send(400, ['error' => 'Username: 3–20 chars, letters, digits, _ . -']);
            if (strlen($pw) < 6 || strlen($pw) > 200) send(400, ['error' => 'Password: at least 6 characters']);
            $st = $db->prepare('SELECT * FROM users WHERE username = ?');
            $st->execute([$name]);
            $user = $st->fetch() ?: null;
            if ($route === 'POST register') {
                if ($user) send(409, ['error' => 'That username is taken']);
                $db->prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)')
                    ->execute([$name, password_hash($pw, PASSWORD_DEFAULT), nowMs()]);
                $st = $db->prepare('SELECT * FROM users WHERE id = ?');
                $st->execute([(int)$db->lastInsertId()]);
                $user = $st->fetch();
            } elseif (!$user || !password_verify($pw, $user['pass_hash'])) {
                send(401, ['error' => 'Wrong username or password']);
            }
            send(200, ['token' => signToken((int)$user['id'], $secret), 'user' => publicUser($user), 'prefs' => readPrefs($user)]);
        }

        case 'GET me': {
            $user = requireUser($db, $secret);
            send(200, ['user' => publicUser($user), 'prefs' => readPrefs($user)]);
        }

        case 'PUT prefs': {
            $user = requireUser($db, $secret);
            $b = json_decode((string)file_get_contents('php://input', false, null, 0, MAX_BODY + 1));
            $prefs = is_object($b) ? ($b->prefs ?? null) : null;
            if (!is_object($prefs)) send(400, ['error' => 'prefs must be an object']);
            // merge so different clients/features can each own their own keys
            $merged = (object)array_merge((array)readPrefs($user), (array)$prefs);
            $json = json_encode($merged, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if (strlen($json) > MAX_PREFS) send(413, ['error' => 'Preferences too large']);
            $db->prepare('UPDATE users SET prefs = ? WHERE id = ?')->execute([$json, $user['id']]);
            send(200, ['prefs' => $merged]);
        }

        case 'POST scores': {
            $user = requireUser($db, $secret);
            $b = body();
            $score = clampInt($b['score'] ?? 0, 10_000_000_000);
            $db->prepare('INSERT INTO scores (user_id, score, lines, level, max_combo, duration_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                ->execute([
                    $user['id'], $score, clampInt($b['lines'] ?? 0, 1_000_000), clampInt($b['level'] ?? 0, 10_000),
                    clampInt($b['maxCombo'] ?? 0, 10_000), clampInt($b['durationSec'] ?? 0, 1_000_000), nowMs(),
                ]);
            $prev = (int)$user['best'];
            $isBest = $score > $prev;
            if ($isBest) $db->prepare('UPDATE users SET best = ? WHERE id = ? AND best < ?')->execute([$score, $user['id'], $score]);
            $best = max($score, $prev);
            $st = $db->prepare('SELECT COUNT(*) + 1 FROM users WHERE best > ?');
            $st->execute([$best]);
            send(200, ['best' => $best, 'isBest' => $isBest, 'rank' => (int)$st->fetchColumn()]);
        }

        case 'GET leaderboard': {
            $limit = min(50, max(1, (int)($_GET['limit'] ?? 10) ?: 10));
            $st = $db->prepare('SELECT username, best FROM users WHERE best > 0 ORDER BY best DESC, id ASC LIMIT ?');
            $st->bindValue(1, $limit, PDO::PARAM_INT);
            $st->execute();
            $entries = array_map(fn ($r) => ['username' => $r['username'], 'best' => (int)$r['best']], $st->fetchAll());
            send(200, ['entries' => $entries]);
        }
    }
    send(404, ['error' => 'Not found']);
} catch (Throwable $e) {
    error_log('neurophase: ' . $e);
    send(500, ['error' => 'Server error']);
}
