const { fetchBananaPuzzle } = require('./bananaService');

// Fetches the puzzles for the game.
//   1. The Banana API (Marc Conrad) is ALWAYS the main source.
//   2. If it fails and a backup is configured (Open Trivia DB, see
//      triviaService.js), the backup supplies the puzzle instead, clearly
//      labelled. For the next 30 seconds the backup is used directly, so
//      players do not wait for a Banana timeout on every puzzle; after that
//      the Banana API is tried again (a simple circuit breaker).
//   3. If no source works the request fails with a clear 503 and the player
//      is offered "Retry" (or can quit to the menu). Puzzles are never
//      invented by this code.
// Records the last outcome of each source so the UI can show API status.
class PuzzleUnavailableError extends Error {
  constructor(cause, { backupTried = false } = {}) {
    super(backupTried
      ? 'The Banana puzzle service and the backup puzzle service are both unavailable right now. Please retry in a moment.'
      : 'The Banana puzzle service is unavailable right now. Please retry in a moment.');
    this.name = 'PuzzleUnavailableError';
    this.status = 503;
    this.expose = true; // safe message, shown to the player
    this.code = 'PUZZLE_API_UNAVAILABLE';
    this.reason = cause.code || 'UNKNOWN'; // TIMEOUT | NETWORK | HTTP_ERROR | INVALID_RESPONSE
  }
}

const BANANA_RETRY_AFTER_MS = 30 * 1000;

class PuzzleService {
  constructor({
    fetchPuzzle = fetchBananaPuzzle, timeoutMs = 4000, logger = console, backup = null,
    retryAfterMs = BANANA_RETRY_AFTER_MS, now = () => Date.now(),
  } = {}) {
    this.fetchPuzzle = fetchPuzzle;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.backup = backup;
    this.retryAfterMs = retryAfterMs;
    this.now = now;
    this.bananaDownUntil = 0;
    this.lastStatus = { source: null, latencyMs: null, error: null, at: null };
  }

  // Status of the backup source (null when there is no backup).
  get backupStatus() {
    return this.backup ? this.backup.status : null;
  }

  async getPuzzle() {
    // While the Banana API is known to be down, go straight to the backup.
    if (this.backup && this.now() < this.bananaDownUntil) return this.fromBackup({ code: this.lastStatus.error });
    try {
      const puzzle = await this.fetchPuzzle({ timeoutMs: this.timeoutMs });
      this.lastStatus = { source: 'banana', latencyMs: puzzle.latencyMs, error: null, at: new Date().toISOString() };
      this.bananaDownUntil = 0;
      return { type: 'banana', ...puzzle };
    } catch (err) {
      this.logger.warn(`[puzzles] Banana API unavailable (${err.code || err.name}): ${err.message}`);
      this.lastStatus = { source: 'banana', latencyMs: null, error: err.code || 'UNKNOWN', at: new Date().toISOString() };
      if (!this.backup) throw new PuzzleUnavailableError(err);
      this.bananaDownUntil = this.now() + this.retryAfterMs;
      return this.fromBackup(err);
    }
  }

  async fromBackup(bananaError) {
    try {
      return await this.backup.getPuzzle();
    } catch (err) {
      this.logger.warn(`[puzzles] backup puzzle source unavailable too (${err.code || err.name}): ${err.message}`);
      this.bananaDownUntil = 0; // nothing works: the next Retry tries the Banana API first again
      throw new PuzzleUnavailableError(bananaError, { backupTried: true });
    }
  }
}

module.exports = { PuzzleService, PuzzleUnavailableError, BANANA_RETRY_AFTER_MS };
