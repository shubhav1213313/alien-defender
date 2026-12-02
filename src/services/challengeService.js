const crypto = require('crypto');
const { KINDS, DIFFICULTIES, validWave, rulesFor, pointsForAnswer, isFinished, isPassed, calculateRewards } = require('./arenaRules');

// Seconds of network grace allowed on top of the visible time limit.
const SUBMIT_GRACE_SECONDS = 3;
// Extra Banana fetches allowed when the API repeats a puzzle already used in
// the same challenge, before giving up with a 503 (Retry).
const DUPLICATE_REFETCHES = 3;

class ChallengeError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ChallengeError';
    this.status = status;
    if (code) this.code = code;
  }
}

// Runs the Banana puzzle challenges (levels and the boss). The server is the
// referee: it fetches every puzzle live from the Banana API, keeps the
// solutions to itself, times each puzzle, and counts lives, streaks and
// points. Each puzzle accepts exactly one answer and the result can be
// claimed exactly once.
//
// While the player is solving one puzzle the next one is already being
// fetched (prefetch), so the game does not wait for the API between puzzles.
//
// Challenges are kept in memory with a time-to-live (single game server);
// results of logged-in players are stored in MySQL when claimed.
class ChallengeService {
  constructor({ puzzleProvider, now = () => Date.now(), ttlMs = 30 * 60 * 1000, idGenerator = () => crypto.randomUUID(), prefetch = true }) {
    this.puzzles = puzzleProvider;
    this.now = now;
    this.ttlMs = ttlMs;
    this.newId = idGenerator;
    this.prefetchEnabled = prefetch;
    this.arenas = new Map();
  }

  // userId / gameSessionId are set when a logged-in player starts the
  // challenge during a recorded game; guests' challenges have neither.
  createArena({ kind = 'level', wave, difficulty = 'normal', userId = null, gameSessionId = null }) {
    if (!KINDS.includes(kind)) throw new ChallengeError('kind must be level or boss', 400);
    if (!validWave(kind, wave)) throw new ChallengeError(`wave ${wave} is not valid for a ${kind} challenge`, 400);
    if (!DIFFICULTIES.includes(difficulty)) throw new ChallengeError('difficulty must be easy, normal or hard', 400);
    this.removeExpired();
    const arena = {
      id: this.newId(),
      kind,
      wave,
      difficulty,
      rules: rulesFor(kind, wave, difficulty),
      questions: [],
      currentIndex: 0,
      correctCount: 0,
      wrongCount: 0,
      streak: 0,
      bestStreak: 0,
      points: 0,
      hintsUsed: 0,
      prefetch: null,
      rewardsClaimed: false,
      createdAt: this.now(),
      userId,
      gameSessionId,
    };
    this.arenas.set(arena.id, arena);
    this.prefetchNext(arena);
    return this.publicArena(arena);
  }

  // A player's challenge is only visible to that player (404 for anyone
  // else, so ids cannot be probed). Guest challenges rely on their random id.
  getArena(id, requesterId = null) {
    const arena = this.arenas.get(id);
    if (!arena || this.now() - arena.createdAt > this.ttlMs || (arena.userId !== null && arena.userId !== requesterId)) {
      throw new ChallengeError('Challenge not found or expired', 404);
    }
    return arena;
  }

  isComplete(arena) {
    return isFinished(arena.rules, { answered: arena.currentIndex, correct: arena.correctCount, wrong: arena.wrongCount });
  }

  publicArena(arena) {
    const completed = this.isComplete(arena);
    return {
      arenaId: arena.id,
      kind: arena.kind,
      wave: arena.wave,
      name: arena.rules.name,
      difficulty: arena.difficulty,
      timeLimitSeconds: arena.rules.timeLimitSeconds,
      maxQuestions: arena.rules.maxQuestions,
      targetCorrect: arena.rules.targetCorrect,
      lives: arena.rules.lives,
      livesLeft: arena.rules.lives - arena.wrongCount,
      hintsLeft: arena.rules.hints - arena.hintsUsed,
      answered: arena.currentIndex,
      correct: arena.correctCount,
      wrong: arena.wrongCount,
      streak: arena.streak,
      points: arena.points,
      completed,
      passed: completed ? isPassed(arena.rules, { correct: arena.correctCount, wrong: arena.wrongCount }) : null,
      rewardsClaimed: arena.rewardsClaimed,
    };
  }

  // Starts fetching the next puzzle in the background. A failure is
  // swallowed here; getQuestion() then fetches again and reports the error.
  prefetchNext(arena) {
    if (!this.prefetchEnabled || this.isComplete(arena) || arena.prefetch) return;
    arena.prefetch = this.freshPuzzle(arena).catch(() => null);
  }

  // Returns the current puzzle. Asking again returns the SAME puzzle (no
  // rerolling). If the API is down the error propagates (503) and nothing is
  // stored, so Retry works.
  async getQuestion(id, requesterId = null) {
    const arena = this.getArena(id, requesterId);
    if (this.isComplete(arena)) throw new ChallengeError('This challenge is over', 409);
    const index = arena.currentIndex;
    if (!arena.questions[index]) {
      let puzzle = null;
      if (arena.prefetch) {
        const pending = arena.prefetch;
        puzzle = await pending;
        if (arena.prefetch === pending) arena.prefetch = null;
      }
      if (!puzzle) puzzle = await this.freshPuzzle(arena);
      // Another request may have stored a question while we were waiting.
      if (!arena.questions[index]) {
        arena.questions[index] = { ...puzzle, index, issuedAt: this.now(), answered: false, hintUsed: false };
      }
    }
    const q = arena.questions[index];
    const isTrivia = q.type === 'trivia';
    return {
      arenaId: arena.id,
      questionIndex: index,
      questionNumber: index + 1,
      maxQuestions: arena.rules.maxQuestions,
      targetCorrect: arena.rules.targetCorrect,
      // 'banana' = picture puzzle, answer 0-9; 'trivia' = Open Trivia DB
      // backup question (only while the Banana API is down), answer 1-4.
      type: isTrivia ? 'trivia' : 'banana',
      image: isTrivia ? null : q.image,
      question: isTrivia ? q.question : null,
      options: isTrivia ? [...q.options] : null,
      attribution: isTrivia ? q.attribution : null,
      source: q.source,
      latencyMs: q.latencyMs,
      timeLimitSeconds: arena.rules.timeLimitSeconds,
      secondsRemaining: Math.max(0, arena.rules.timeLimitSeconds - Math.floor((this.now() - q.issuedAt) / 1000)),
      hintAvailable: arena.hintsUsed < arena.rules.hints && !q.hintUsed,
      hintsLeft: arena.rules.hints - arena.hintsUsed,
      livesLeft: arena.rules.lives - arena.wrongCount,
      correct: arena.correctCount,
      streak: arena.streak,
      points: arena.points,
    };
  }

  // A puzzle not already used in this challenge (compared by its Banana
  // image, or by the question text for a backup trivia question).
  async freshPuzzle(arena) {
    const key = (p) => p.image || p.question;
    const used = new Set(arena.questions.filter(Boolean).map(key));
    for (let attempt = 0; attempt <= DUPLICATE_REFETCHES; attempt += 1) {
      const puzzle = await this.puzzles.getPuzzle();
      if (!used.has(key(puzzle))) return puzzle;
    }
    const err = new ChallengeError('The Banana API kept repeating the same puzzle. Please retry.', 503, 'PUZZLE_API_UNAVAILABLE');
    err.expose = true; // safe message, shown to the player
    throw err;
  }

  // One scored submission per puzzle. `answer` null = time ran out.
  submitAnswer(id, { questionIndex, answer }, requesterId = null) {
    const arena = this.getArena(id, requesterId);
    if (this.isComplete(arena)) throw new ChallengeError('This challenge is over', 409);
    if (questionIndex !== arena.currentIndex) {
      throw new ChallengeError('This puzzle has already been answered', 409);
    }
    const q = arena.questions[questionIndex];
    if (!q) throw new ChallengeError('Puzzle has not been issued yet', 409);

    const elapsedSeconds = (this.now() - q.issuedAt) / 1000;
    const timedOut = answer === null || elapsedSeconds > arena.rules.timeLimitSeconds + SUBMIT_GRACE_SECONDS;
    const correct = !timedOut && Number(answer) === q.solution;

    q.answered = true;
    arena.currentIndex += 1;
    let pointsEarned = 0;
    if (correct) {
      arena.correctCount += 1;
      arena.streak += 1;
      arena.bestStreak = Math.max(arena.bestStreak, arena.streak);
      const secondsRemaining = Math.max(0, arena.rules.timeLimitSeconds - elapsedSeconds);
      pointsEarned = pointsForAnswer(arena.rules, { secondsRemaining, streak: arena.streak });
      arena.points += pointsEarned;
    } else {
      arena.wrongCount += 1;
      arena.streak = 0;
    }
    const completed = this.isComplete(arena);
    if (!completed) this.prefetchNext(arena);

    return {
      questionIndex,
      correct,
      timedOut,
      correctAnswer: q.solution,
      pointsEarned,
      points: arena.points,
      streak: arena.streak,
      bestStreak: arena.bestStreak,
      answered: arena.currentIndex,
      correctCount: arena.correctCount,
      wrongCount: arena.wrongCount,
      livesLeft: arena.rules.lives - arena.wrongCount,
      maxQuestions: arena.rules.maxQuestions,
      targetCorrect: arena.rules.targetCorrect,
      completed,
      passed: completed ? isPassed(arena.rules, { correct: arena.correctCount, wrong: arena.wrongCount }) : null,
    };
  }

  // Narrows the answer down without giving it away. Each level has its own
  // number of hints; some levels charge points for them.
  useHint(id, requesterId = null) {
    const arena = this.getArena(id, requesterId);
    if (arena.rules.hints === 0) throw new ChallengeError('No hints are allowed in this stage', 403);
    if (this.isComplete(arena)) throw new ChallengeError('This challenge is over', 409);
    const q = arena.questions[arena.currentIndex];
    if (!q) throw new ChallengeError('Puzzle has not been issued yet', 409);
    if (q.hintUsed) throw new ChallengeError('Hint already used for this puzzle', 409);
    if (arena.hintsUsed >= arena.rules.hints) throw new ChallengeError('No hints left in this level', 409);
    q.hintUsed = true;
    arena.hintsUsed += 1;
    const penalty = Math.min(arena.points, arena.rules.hintPenalty);
    arena.points -= penalty;
    let hint;
    if (q.type === 'trivia') {
      // Rules out one randomly chosen wrong option.
      const wrong = [1, 2, 3, 4].filter((n) => n !== q.solution);
      hint = `It is not option ${wrong[Math.floor(Math.random() * wrong.length)]}.`;
    } else {
      const parity = q.solution % 2 === 0 ? 'even' : 'odd';
      const range = q.solution < 5 ? 'between 0 and 4' : 'between 5 and 9';
      hint = `The answer is an ${parity} number ${range}.`;
    }
    return {
      questionIndex: q.index,
      hint,
      hintsLeft: arena.rules.hints - arena.hintsUsed,
      penalty,
      points: arena.points,
    };
  }

  // The result is calculated here, on the server, and can be claimed once.
  claimRewards(id, requesterId = null) {
    const arena = this.getArena(id, requesterId);
    if (!this.isComplete(arena)) throw new ChallengeError('Finish the challenge first', 409);
    if (arena.rewardsClaimed) throw new ChallengeError('Rewards already claimed', 409);
    arena.rewardsClaimed = true;
    return {
      arenaId: arena.id,
      ...calculateRewards({
        kind: arena.kind,
        wave: arena.wave,
        difficulty: arena.difficulty,
        correct: arena.correctCount,
        answered: arena.currentIndex,
        wrong: arena.wrongCount,
        bestStreak: arena.bestStreak,
        points: arena.points,
      }),
    };
  }

  removeExpired() {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, arena] of this.arenas) if (arena.createdAt < cutoff) this.arenas.delete(id);
  }
}

module.exports = { ChallengeService, ChallengeError, SUBMIT_GRACE_SECONDS, DUPLICATE_REFETCHES };
