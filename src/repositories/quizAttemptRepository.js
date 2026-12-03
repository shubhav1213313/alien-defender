// Data access for quiz_attempts: Banana puzzle level and boss results,
// recorded by the server itself when a result is claimed (the browser never
// reports its own puzzle score).
class QuizAttemptRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async record({ userId, gameSessionId = null, kind = 'level', wave, difficulty, correct, total, bestStreak = 0, points = 0 }) {
    const [result] = await this.pool.execute(
      `INSERT INTO quiz_attempts (user_id, game_session_id, kind, wave, difficulty, correct, total, best_streak, points)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, gameSessionId, kind, wave, difficulty, correct, total, bestStreak, points],
    );
    return result.insertId;
  }

  // Server-verified puzzle totals for one game (levels and boss).
  async totalsForSession(gameSessionId) {
    const [rows] = await this.pool.execute(
      'SELECT COALESCE(SUM(correct), 0) AS correct, COALESCE(SUM(total), 0) AS total FROM quiz_attempts WHERE game_session_id = ?',
      [gameSessionId],
    );
    return { correct: Number(rows[0].correct), total: Number(rows[0].total) };
  }

  // Lifetime totals used by achievements and the profile.
  async userTotals(userId) {
    const [rows] = await this.pool.execute(
      `SELECT COALESCE(SUM(correct), 0) AS correct,
              COALESCE(SUM(total), 0) AS total,
              COALESCE(MAX(best_streak), 0) AS bestStreak,
              COALESCE(SUM(kind = 'level' AND correct = total AND correct = IF(wave = 1, 5, 10)), 0) AS perfectLevels,
              COALESCE(SUM(kind = 'boss' AND correct >= 10), 0) AS bossWins,
              COALESCE(SUM(kind = 'boss' AND difficulty = 'hard' AND correct >= 10 AND correct = total), 0) AS flawlessHardBoss
       FROM quiz_attempts WHERE user_id = ?`,
      [userId],
    );
    return Object.fromEntries(Object.entries(rows[0]).map(([k, v]) => [k, Number(v)]));
  }
}

module.exports = { QuizAttemptRepository };
