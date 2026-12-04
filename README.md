# Alien Defender: The Last Stand

A browser-based **puzzle game built on the Banana API**. Solve live Banana
puzzles to power Earth's defence cannon against an alien invasion. Short
arcade shooter bonus rounds between levels act as rewards. Built for
**CIS046-3 Software for Enterprise**.

> **Status:** complete. Five-level Banana puzzle campaign with lives,
> streaks, stars and server-side scoring; a Mothership boss that is beaten
> by solving puzzles; 30-second shooter bonus rounds; MySQL accounts with
> saved scores, leaderboard and achievements; ZenQuotes as a second API;
> sound and music; an admin dashboard with role-based access control; and
> CSRF protection.

## The game: a Banana API puzzle campaign

The core of the game is **Marc Conrad's Banana API**. Every level, every
point that matters and the final boss come from solving live Banana
puzzles. Shooting only appears as a short bonus round between levels.

**Story.** Aliens are attacking Earth, and the only way to power Earth's
defence cannon is to solve Banana puzzles. The puzzle fills the left of
the game screen. On the right, the alien fleet moves towards Earth:

- every **correct answer** fires Earth's cannon and destroys one alien
- every **wrong answer** or timeout lets the fleet move closer and strike
  Earth's shield, which costs one of Earth's **3 lives**

### Puzzle levels (the main game)

Five levels of live Banana API puzzles, one puzzle per alien in the fleet.
Level 1 is a short warm-up of **5 aliens** on every difficulty; levels 2–5
have **10**:

| Level | Name | Aliens / puzzles | Correct answers to pass | Time per puzzle (Normal) | Hints for the level | Base points per correct answer |
|---|---|---|---|---|---|---|
| 1 | Cadet | 5 | 3 | 60 s | 3 | 100 |
| 2 | Pilot | 10 | 8 | 45 s | 2 | 200 |
| 3 | Captain | 10 | 8 | 35 s | 1 | 300 |
| 4 | Commander | 10 | 8 | 25 s | 1 (costs 100 points) | 400 |
| 5 | Earth Defender | 10 | 8 | 20 s | none | 500 |

- Answer with the **0–9 buttons** or number keys. You get one answer per
  puzzle. **H** shows a hint: the answer's parity and range, never the
  answer itself.
- **Lives:** Earth's shield starts every level with 3 lives. Lose all 3
  and Earth falls, which means game over. To pass a level, destroy at
  least the number of aliens in the table above (3 of 5 in level 1, 8 of
  10 later), which is the same as keeping at least one life.
- **Stars:** all correct = ★★★, one miss = ★★☆, two misses = ★☆☆
  (5/5, 4/5, 3/5 in level 1; 10/10, 9/10, 8/10 later).
- **Points:** for each correct answer you get the level's base points,
  plus up to 100 for speed. This is then multiplied by your **streak**:
  x2 from 3 correct in a row, x3 from 5 in a row. A passed level adds a
  500 x level clear bonus.
- **Difficulty** changes the time per puzzle (Easy +25 %, Hard −25 %) and
  the score multiplier (0.75 / 1 / 1.5).
- While you solve one puzzle, the server is already fetching the next
  one, so the game does not wait for the API between puzzles.

### The Mothership (final boss, also puzzles)

After level 5 the Mothership arrives with **10 shield layers**. Every
correct answer breaks one layer; every wrong answer is a strike on Earth.
Break all 10 layers before Earth loses its 3 lives to win (30 s per
puzzle, no hints, +5000 points). Winning on Hard **without a single wrong
answer** earns **Legendary Defender**. Leftover Knowledge Energy is
converted into points on the victory screen.

### Bonus rounds (the secondary shooter)

After each passed level there is a **30-second bonus round** that uses
the shooter engine: five alien types (**Scout**, **Zigzag Raider**,
**Armored Alien**, **Sniper**, **Kamikaze**), with level N using alien
wave N.

- How strong your ship is depends on the puzzles. The level's stars set
  your fire rate, and your answer streaks unlock the abilities.
- Kills score **half points**, and a bonus round can **never lose the
  game**: if your ship is destroyed, the round just ends early. The game
  is decided by the puzzles only.

| Answer streak | Ability (key) | Effect | Energy | Cooldown |
|---|---|---|---|---|
| 3 in a row | **Plasma Shield** (1) | 6 s barrier: no damage, enemy bullets touching it are destroyed | 20 | 18 s |
| 5 in a row | **Hyper Blaster** (2) | 8 s: 2.5x fire rate and double damage | 25 | 16 s |
| 7 in a row | **Triple Beam** (3) | 10 s: every shot splits into three | 25 | 16 s |
| 9 in a row | **EMP Shockwave** (4) | Clears enemy bullets, 4 damage to all aliens, 2 s stun | 35 | 22 s |
| 10 in a row | **VOID STORM** (5) | 6 s lightning: up to 3 aliens struck every 0.4 s | 50 | 40 s |

Each correct answer also gives **+10 Knowledge Energy**, which abilities
spend.

### The server is the referee

The browser never knows a solution before answering. The server:

- fetches each puzzle from the Banana API
- keeps the solution to itself and times every puzzle
- counts lives and streaks
- calculates the points, stars, abilities and clear bonus
- records each level result in `quiz_attempts`

The browser only shows what the server says.

**Honesty notes:**

- The Banana API has no difficulty parameter (verified: only `out` and
  `base64` exist). Later levels are harder only because of shorter time
  limits and fewer hints, and the intro screen says so.
- The game never invents puzzles. Every puzzle comes live from the Banana
  API or, during an outage, from the backup API below. If both are
  unavailable the server answers `503 PUZZLE_API_UNAVAILABLE` and the
  screen offers **Retry** or **Quit to menu**.
- The whole campaign can be won with the minimum pass (3/5 in level 1,
  8/10 in every later level) and without ever using an ability, as an automated full-game
  test shows.

### Backup puzzle API: Open Trivia DB

If the Banana API goes down, the game keeps running with maths questions
from the [Open Trivia Database](https://opentdb.com/)
(`src/services/triviaService.js`). The Banana API always stays the main
source.

- **How the switch works:** `PuzzleService` always tries the Banana API
  first. If the Banana API fails (timeout, network or HTTP error, or an
  invalid response), the puzzle comes from Open Trivia DB instead.
- **Circuit breaker:** for the next **30 seconds** the backup is used
  directly, so players do not wait 4 s for a Banana timeout on every
  puzzle. After that the Banana API is tried again.
- **The request:** `GET https://opentdb.com/api.php?amount=50&category=19&type=multiple&encode=url3986`.
  Category 19 is *Science: Mathematics* (80 questions). `encode=url3986`
  returns URL-encoded text, which the server decodes with
  `decodeURIComponent`, so no HTML handling is needed.
- **Rate limit:** Open Trivia DB allows one request per 5 seconds per IP.
  One batch of 50 questions is cached in memory for an hour and shared by
  every player. Requests are single-flight and never closer than 5.5 s
  apart, and a failed refresh keeps the old cache. Questions are dealt like
  a shuffled deck, so none repeats until all have been used.
- **Same rules as Banana puzzles:** each question has four shuffled
  options, answered with **keys 1–4**. The server keeps the right option
  number to itself, checks the answer and scores it with the same rules
  (time, lives, streaks, points). The hint rules out one wrong option.
- **Clearly labelled:** the screen shows *"Backup: Open Trivia DB"* and
  explains that the Banana API is unavailable. The top bar and the admin
  dashboard show the status of both APIs.
- **Licence:** Open Trivia DB content is licensed **CC BY-SA 4.0**, and
  the required credit with a link to opentdb.com is shown under every
  backup question.

## Roles and the admin dashboard (RBAC)

Two roles: **player** (default for every new account) and **admin**.

- Every `/api/admin/*` route checks the role **on the server, against the
  database, on every request** - never a value sent by the browser or
  cached at login. Guests get **401**, players get **403 Forbidden**.
- Admins see an *Admin Dashboard* button with: player/game/puzzle counts,
  external API status, an *Add an admin* form (username, email, password
  for a new admin account), a user list (promote/demote, and *Edit login*
  to set a user's new email and/or password) and recent scores
  (remove cheated scores from the leaderboard).
- **Login as Admin** on the main menu signs in with admin credentials and
  opens the dashboard. A player account is refused (403) even with the
  right password, and no session is started.
- When an admin changes a user's password, it is bcrypt-hashed like any
  other and every login session of that user is ended (the admin's own
  session is kept), so whoever knew the old password is signed out.
- Safety rules: admins cannot change their own role and the last admin
  cannot be demoted.
- Public registration always creates players - there is **no way to make
  yourself admin through the website**. Create the first admin from the
  terminal, either as a brand-new account or by promoting a registered one:
  ```powershell
  npm run admin:create  -- admin_name admin@example.com Passw0rd1
  npm run admin:promote -- your_username
  npm run admin:demote  -- your_username
  ```

## CSRF protection

Every `POST`/`PATCH`/`DELETE` request must send an `X-CSRF-Token` header
matching a random 256-bit token stored in the visitor's server-side session
(synchronizer token pattern; compared in constant time). Another website
cannot read the token, so it cannot forge requests even though the browser
would attach the session cookie. The token is fetched from
`GET /api/csrf-token`, **rotated at login** together with the session id,
discarded at logout, and refreshed automatically by the browser client if
it goes stale. `SameSite=Lax` cookies add a second, independent layer.
Missing or wrong tokens get `403 { code: "CSRF_INVALID" }`.

## Second external API: ZenQuotes

Motivational quotes on the menu, game-over and victory screens come from
[ZenQuotes](https://zenquotes.io/) **via our server** (verified behaviour, 2026-10-31):

- One call to `https://zenquotes.io/api/quotes` returns 50 quotes, which
  are **cached for an hour** and shared by every player - as the ZenQuotes
  docs recommend. Concurrent requests share a single API call.
- The free tier allows **5 requests per 30 s per IP** and sends no CORS
  headers, so the browser could not call it directly anyway.
- When rate limited, ZenQuotes still answers HTTP 200 with a fake quote
  ("Too many requests…"); the service detects this as `RATE_LIMITED`.
- **3 s timeout**; after a failure it waits 60 s before retrying, keeps
  serving the old cache if it has one, and otherwise uses built-in
  fallback quotes labelled "offline quote". Quotes are never requested
  during gameplay, so the API can never slow the game down.
- The required attribution link to https://zenquotes.io/ is shown with
  every ZenQuotes quote.
- The top bar shows the last **measured latency** of the external APIs
  (Banana, the Open Trivia DB backup once it has been used, and ZenQuotes;
  `GET /api/status` reports measurements and never calls the APIs).

## Player accounts (virtual identity)

- **Register / log in** (username or email) from the menu. Guests can still
  play; only logged-in players' games are saved.
- Passwords are hashed with **bcrypt** (cost 12) - never stored in plain text.
- **Server-side sessions stored in MySQL**. The browser only holds a
  random session id in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in
  production). A new session id is issued at login (session fixation).
- **15-minute inactivity timeout** and an **8-hour absolute lifetime**,
  enforced on the server; the player is told why they were logged out.
- **Profile**: games played, high score, aliens destroyed, boss victories,
  Banana puzzles solved, puzzle accuracy, best answer streak, perfect
  levels, high score, Mothership victories, bonus-round aliens, recent
  games, trophy showcase.
- **Global leaderboard**: each player's best score, filterable by difficulty.
- **11 achievements**, almost all earned through Banana puzzles, unlocked
  from server-recorded results and stored in MySQL: First Solve, Puzzle
  Hunter (100 solved), Level Survivor, Boss Slayer, First Victory, Streak
  Master (7 in a row), Perfect Level (every puzzle of a level correct), Knowledge Master (250
  solved), Hardened Defender, Legendary Defender, Storm Caller (10 in a
  row).

### What the server does not trust

| Value | Source of truth |
|---|---|
| Who the player is | Signed session cookie → MySQL session |
| Play duration | Server timestamps (`game_sessions.started_at`) |
| Puzzle answers, lives, streaks, points | The server: `ChallengeService`; results written to `quiz_attempts` when claimed |
| Score, kills, combo… | Sent by the browser → type/range checks + plausibility checks against server-measured time (`422` if impossible) |
| Duplicate submissions | `finished_at IS NULL` condition inside a transaction (`409`) |

**Limitation:** the game simulation runs in the browser, so a determined
player could still submit forged but *plausible* numbers. Preventing that
completely would require running the game on the server. The checks above
reject malformed and physically impossible results and make cheating harder,
not impossible.

## Look and feel

Neon sci-fi interface (`public/css/theme.css`): Orbitron and Rajdhani
fonts (Google Fonts, falling back to Segoe UI offline), an animated CSS
starfield behind the page, glass panels, glowing gradient buttons and a
gradient logo. In the game canvas: nebulae and twinkling parallax stars, a
curved **Earth horizon** with continents and drifting clouds
(`public/js/game/EarthRenderer.js`), and Earth's energy-shield arc - cyan
showing Earth's lives (cyan when healthy, red when low), flickering at
every wrong answer. During a level the puzzle panel covers the left of
the canvas and the alien fleet (or the Mothership with its shield rings)
reacts on the right (`public/js/game/PuzzleScene.js`). A pulsing red
vignette warns when the hull is low in a bonus round. Animations respect the
"reduce motion" accessibility setting.

## Technology stack

| Layer | Technology |
|---|---|
| Presentation | HTML5, CSS3, vanilla JavaScript (ES modules), HTML5 Canvas |
| Business logic | Node.js, Express.js (REST + JSON) |
| Data access | MySQL 8, `mysql2/promise` connection pool, repository classes, SQL migrations |
| Security | Helmet, bcrypt, express-session + MySQL store, RBAC, CSRF, rate limiting |
| Testing | Jest, Supertest, babel-jest (lets Jest import the browser ES modules) |

## Folder structure

```
alienn-defender/
├── public/              # Presentation layer – the ONLY folder served to browsers
│   ├── index.html
│   ├── css/
│   └── js/
│       ├── main.js      # Browser entry point (wires engine + UI)
│       ├── api/         # fetch wrapper for the REST API
│       ├── game/        # Game engine modules (ES modules, unit tested in Jest)
│       └── ui/          # Arena, account, profile, leaderboard, score saving
├── src/                 # Business logic layer (never served statically)
│   ├── config/          # Environment configuration
│   ├── db/pool.js       # The single shared MySQL connection pool
│   ├── routes/          # Express routes
│   ├── controllers/     # Request/response handling
│   ├── services/        # Business rules (auth, scores, arena, Banana API)
│   ├── repositories/    # Data access layer (SQL lives here only)
│   ├── validation/      # Input validation rules
│   ├── middleware/      # Sessions, auth, error handling
│   ├── app.js           # Builds the Express app (dependencies injectable for tests)
│   └── server.js        # Checks MySQL, starts the HTTP listener
├── database/migrations/ # SQL schema, applied by scripts/migrate.js
├── scripts/migrate.js   # npm run db:migrate
├── tests/
│   ├── unit/            # Game logic, rules, UI (jsdom) tests
│   ├── integration/     # HTTP/API tests with Supertest (in-memory DB)
│   ├── db/              # REAL MySQL tests (npm run test:db)
│   ├── live/            # REAL Banana API tests (npm run test:live)
│   └── helpers/         # In-memory repositories, test app factory
└── docs/                # Architecture, demo and viva notes
```

## Getting started (Windows + VS Code)

1. Install [Node.js 20+](https://nodejs.org/) and MySQL 8.
2. Open the `alienn-defender` folder in VS Code and open a terminal
   (**Terminal → New Terminal**, PowerShell).
3. Install dependencies:
   ```powershell
   npm install
   ```
4. Copy `.env.example` to `.env` and fill in your own values (at least
   `DB_PASSWORD` and a random `SESSION_SECRET`). `.env` is git-ignored and
   must never be committed.
5. Make sure the **MySQL80** Windows service is running (`services.msc`).
6. Create the database and tables:
   ```powershell
   npm run db:migrate
   ```
   This creates `DB_NAME` if needed and applies each file in
   `database/migrations` once (tracked in `schema_migrations`), including
   the 11 achievement definitions. Running it again is safe.
7. Run the tests: `npm test`
8. Start the server: `npm start`, then open <http://localhost:3000>.
   The console prints `MySQL connected (...)` - or a hint if the
   password/database is wrong.

### Database tables

`users` · `game_sessions` (one per game started) · `scores` (one result
per session) · `quiz_attempts` (each puzzle level or boss battle: kind, correct, total, best streak, points) · `achievements` (catalogue)
· `user_achievements` · `sessions` (login sessions) · `schema_migrations`.
Foreign keys use `ON DELETE CASCADE`, so deleting a user removes their
games, scores, quiz attempts and trophies.

## Controls

| Key | Action |
|---|---|
| 0–9 | Answer the Banana puzzle on screen |
| H | Use a hint (if the level has any left) |
| W A S D / Arrow keys | Move (bonus rounds) |
| Space | Shoot (hold, bonus rounds) |
| 1 2 3 4 5 | Activate unlocked abilities (bonus rounds) |
| P / Esc | Pause / resume (bonus rounds and banners; puzzles are timed by the server) |
| Enter | Start a game from the menu or end screens |

## API endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | none | Liveness + database check → `{ status, database: "ok"/"unavailable" }` |
| GET | `/api/csrf-token` | none | `{ csrfToken }` for the `X-CSRF-Token` header (all POST/PATCH/DELETE need it) |
| GET | `/api/admin/overview` | **admin** | Counts + external API status (401 guest, 403 player) |
| GET | `/api/admin/users` | **admin** | Users with games played and best score |
| PATCH | `/api/admin/users/:id/role` | **admin** | `{ role: "player" \| "admin" }`; not your own role; not the last admin |
| GET | `/api/admin/scores` | **admin** | 20 most recent scores |
| DELETE | `/api/admin/scores/:id` | **admin** | Remove a score from the leaderboard |
| PATCH | `/api/admin/users/:id/credentials` | **admin** | `{ email?, password? }` (at least one) → new login details; a password change signs the user out everywhere |
| POST | `/api/admin/admins` | **admin** | `{ username, email, password }` → 201 new admin account (same rules as registration; 409 duplicate) |
| POST | `/api/auth/register` | none | `{ username, email, password, avatar? }` → 201 + logged in; 400 field errors; 409 duplicate (10/hour) |
| POST | `/api/auth/login` | none | `{ identifier, password }` (username or email) → 200; 401 generic error (10 failures/15 min) |
| POST | `/api/auth/admin-login` | none | Same as login, but only admin accounts: player → 403, no session |
| POST | `/api/auth/logout` | none | Destroys the session |
| GET | `/api/auth/me` | none | `{ user }` or `{ user: null }` - restores identity after reload |
| POST | `/api/games` | **login** | `{ difficulty }` → `{ gameSessionId }` |
| POST | `/api/games/:id/result` | **login** | Final game summary → saved score, personal best, new achievements (400 / 404 / 409 / 422) |
| GET | `/api/profile` | **login** | Stats, recent games, achievements with unlock dates |
| GET | `/api/leaderboard` | none | `?difficulty=all\|easy\|normal\|hard&limit=1-50` best score per player |
| GET | `/api/achievements` | none | Achievement catalogue |
| GET | `/api/quotes/random` | none | `?context=menu\|gameover\|victory` → `{ quote, author, source: "zenquotes"\|"fallback", stale, attribution }` |
| GET | `/api/status` | none | Last measured status/latency of the Banana, Open Trivia DB (backup) and ZenQuotes APIs |
| GET | `/api/challenges/rules?kind=K&wave=N&difficulty=D` | none | `kind` = `level` (wave 1-5) or `boss` (wave 5): puzzles, lives, time, hints, streak abilities |
| POST | `/api/challenges` | none* | `{ kind, wave, difficulty?, gameSessionId? }` → new level or boss battle (rate limited: 20/min) |
| GET | `/api/challenges/:id` | none* | Progress: answered, correct, lives left, streak, points |
| GET | `/api/challenges/:id/question` | none* | Current puzzle: a live Banana image, or during an outage an Open Trivia DB question with 4 options (`type` is `banana` or `trivia`); never the solution; `503 PUZZLE_API_UNAVAILABLE` if both APIs are down |
| POST | `/api/challenges/:id/answer` | none* | `{ questionIndex, answer }` → correct?, solution revealed, points, streak, lives left; 409 on duplicates |
| POST | `/api/challenges/:id/hint` | none* | Limited per level (403 in level 5 and the boss) |
| POST | `/api/challenges/:id/claim` | none* | Server-calculated result: passed, stars, points, abilities - once per challenge (409 on repeat) |

\* Arenas are identified by an unguessable random id and kept in server
memory for 30 minutes. A logged-in player's challenge is visible only to that
player (others get 404), and its result is written to `quiz_attempts`.
`401` responses carry `code: "AUTH_REQUIRED"` or `"SESSION_EXPIRED"`;
`403` responses carry `code: "FORBIDDEN"` (role) or `"CSRF_INVALID"`.

## Tests

```powershell
npm test            # unit + integration tests: no network, no database needed
npm run test:db     # REAL MySQL: migrations, repositories, MySQL session store
                    #   (uses .env credentials; recreates alien_defender_test)
npm run test:live   # REAL Banana, Open Trivia DB and ZenQuotes APIs (needs internet)
```

Unknown `/api/*` routes return `404 { "success": false, "error": "Not found" }`.

## Troubleshooting

**Registration says "server problem" / "username or email already
registered", or the game looks different from expected.** Check that
http://localhost:3000 is really *this* project: open
<http://localhost:3000/api/health> - it must show `"app":"alienn-defender"`.
If it does not, another server (for example an older copy of the game in a
different folder) is using port 3000. `npm start` now refuses to start in
that case and prints `ERROR: port 3000 is already in use ...`. Stop the
other server (Ctrl+C in its terminal, or end its `node.exe` in Task
Manager), or set a different `PORT` in `.env`.

**You see an "Upgrade Bay", a "Knowledge Terminal" or a "Puzzle (Q)"
button.** None of these exist in this project - you are looking at an
older, different copy of the game (for example the `alien defender`
folder) that is still running on the same port. Stop it and start this
project with `npm start`; `/api/health` must show `"app":"alienn-defender"`.

**`npm start` says it cannot connect to MySQL.** Check the MySQL80 service
is running and `DB_USER` / `DB_PASSWORD` in `.env`; run `npm run db:migrate`
if the database does not exist yet.

## Security notes

- Helmet sets security headers including a Content Security Policy that
  only allows scripts from the site itself.
- Only `public/` is served statically; tests confirm `src/`, `.env`,
  `package.json` and `database/` cannot be downloaded.
- All SQL uses `?` placeholders (parameterised queries); a real-MySQL test
  confirms `' OR '1'='1` style input is treated as plain text.
- Login and registration are rate limited; login errors never reveal
  whether a username exists.
- Server data shown in the page is inserted as text, never as HTML.
- `npm audit --omit=dev` reports 0 vulnerabilities. An npm `overrides` entry
  forces `express-mysql-session` to use the patched top-level `mysql2`
  instead of its bundled older copy.



## Credits

- **Developed by:** Shubhav Dhital ([@shubhav1213313](https://github.com/shubhav1213313)),
  for CIS046-3 Software for Enterprise.
- **Reference project:** [DhanushNehru/alien-defender-game](https://github.com/DhanushNehru/alien-defender-game)
  was used as a reference and starting idea for this game.
- **AI assistance:** parts of this project were built with help from
  [Claude](https://claude.ai), Anthropic's AI assistant. All of the work was
  directed, reviewed and tested by me.
