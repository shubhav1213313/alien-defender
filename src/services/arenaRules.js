// Rules of the Banana puzzle campaign - the core of the game.
//
//   level - puzzle levels 1-5. Each level is 10 live Banana API puzzles.
//           Earth's shield has 3 lives: every wrong answer (or timeout)
//           costs one. Finish all 10 with a life left to pass the level.
//   boss  - the final Mothership after level 5. Its shield has 10 layers;
//           every correct answer breaks one. 3 wrong answers and Earth falls.
//
// The server owns every rule here: it times each puzzle, checks answers,
// counts lives and streaks and calculates the points. The browser only
// shows the results.
//
// HONESTY NOTE: the Banana API has no difficulty parameter, so later levels
// are harder only because of shorter time limits and fewer hints.

const TOTAL_LEVELS = 5;
const LIVES = 3;
const BOSS_LAYERS = 10;

const LEVELS = Object.freeze({
  1: Object.freeze({ name: 'Cadet', timeLimitSeconds: 60, hints: 3, hintPenalty: 0 }),
  2: Object.freeze({ name: 'Pilot', timeLimitSeconds: 45, hints: 2, hintPenalty: 0 }),
  3: Object.freeze({ name: 'Captain', timeLimitSeconds: 35, hints: 1, hintPenalty: 0 }),
  4: Object.freeze({ name: 'Commander', timeLimitSeconds: 25, hints: 1, hintPenalty: 100 }),
  5: Object.freeze({ name: 'Earth Defender', timeLimitSeconds: 20, hints: 0, hintPenalty: 0 }),
});

const BOSS = Object.freeze({ name: 'Mothership', timeLimitSeconds: 30, hints: 0, hintPenalty: 0 });

const KINDS = Object.freeze(['level', 'boss']);
const DIFFICULTIES = ['easy', 'normal', 'hard'];
// Difficulty changes the time per puzzle (the score multiplier is applied
// by the game, like every other bonus).
const TIME_FACTOR = Object.freeze({ easy: 1.25, normal: 1, hard: 0.75 });

// Points: base points for the level + up to 100 for speed, multiplied by
// the current streak of correct answers.
const BASE_POINTS_PER_LEVEL = 100;
const BOSS_BASE_POINTS = 600;
const MAX_SPEED_BONUS = 100;
const LEVEL_CLEAR_BONUS = 500; // x level number
const BOSS_DEFEAT_BONUS = 5000;
const ENERGY_PER_CORRECT = 10;

// Answer streaks unlock the abilities used in the bonus rounds.
const STREAK_ABILITIES = Object.freeze([
  Object.freeze({ streak: 3, id: 'plasmaShield', name: 'Plasma Shield', slot: 1 }),
  Object.freeze({ streak: 5, id: 'hyperBlaster', name: 'Hyper Blaster', slot: 2 }),
  Object.freeze({ streak: 7, id: 'tripleBeam', name: 'Triple Beam', slot: 3 }),
  Object.freeze({ streak: 9, id: 'empShockwave', name: 'EMP Shockwave', slot: 4 }),
  Object.freeze({ streak: 10, id: 'voidStorm', name: 'VOID STORM', slot: 5 }),
]);

function validWave(kind, wave) {
  if (kind === 'level') return Number.isInteger(wave) && wave >= 1 && wave <= TOTAL_LEVELS;
  if (kind === 'boss') return wave === TOTAL_LEVELS;
  return false;
}

// The rules of one challenge, with the time limit scaled by difficulty.
function rulesFor(kind, wave, difficulty = 'normal') {
  if (!KINDS.includes(kind)) throw new Error(`Unknown challenge kind: ${kind}`);
  const base = kind === 'boss' ? BOSS : LEVELS[wave];
  const factor = TIME_FACTOR[difficulty] || 1;
  const isBoss = kind === 'boss';
  return Object.freeze({
    kind,
    wave,
    name: base.name,
    // A level is exactly 10 puzzles; the boss lasts until 10 layers break
    // or 3 lives are lost (so at most 12 puzzles).
    maxQuestions: isBoss ? BOSS_LAYERS + LIVES - 1 : 10,
    targetCorrect: isBoss ? BOSS_LAYERS : 10,
    lives: LIVES,
    timeLimitSeconds: Math.round(base.timeLimitSeconds * factor),
    hints: base.hints,
    hintPenalty: base.hintPenalty,
    basePoints: isBoss ? BOSS_BASE_POINTS : BASE_POINTS_PER_LEVEL * wave,
  });
}

function streakMultiplier(streak) {
  if (streak >= 5) return 3;
  if (streak >= 3) return 2;
  return 1;
}

// Points for one correct answer. `streak` includes this answer.
function pointsForAnswer(rules, { secondsRemaining, streak }) {
  const fraction = Math.max(0, Math.min(1, secondsRemaining / rules.timeLimitSeconds));
  const speedBonus = Math.round(MAX_SPEED_BONUS * fraction);
  return (rules.basePoints + speedBonus) * streakMultiplier(streak);
}

// Has the challenge ended? A level ends after 10 puzzles or when Earth's
// lives run out; the boss ends when its shield breaks or the lives run out.
function isFinished(rules, { answered, correct, wrong }) {
  return wrong >= rules.lives || correct >= rules.targetCorrect || answered >= rules.maxQuestions;
}

function isPassed(rules, { correct, wrong }) {
  if (wrong >= rules.lives) return false;
  return rules.kind === 'boss' ? correct >= rules.targetCorrect : true;
}

// Stars for a passed level: 10/10 = 3, 9/10 = 2, 8/10 = 1.
function starsFor(rules, { correct, passed }) {
  if (!passed || rules.kind !== 'level') return 0;
  return Math.max(1, Math.min(3, correct - 7));
}

function abilitiesForStreak(bestStreak) {
  return STREAK_ABILITIES.filter((a) => bestStreak >= a.streak).map(({ id, name, slot }) => ({ id, name, slot }));
}

// Final result of a challenge, calculated on the server from its own records.
function calculateRewards({ kind, wave, difficulty = 'normal', correct, answered, wrong, bestStreak = 0, points = 0 }) {
  const rules = rulesFor(kind, wave, difficulty);
  for (const [name, value] of Object.entries({ correct, answered, wrong })) {
    if (!Number.isInteger(value) || value < 0 || value > rules.maxQuestions) throw new Error(`Invalid ${name}: ${value}`);
  }
  if (correct + wrong !== answered) throw new Error('correct + wrong must equal answered');
  const passed = isPassed(rules, { correct, wrong });
  const clearBonus = passed ? (kind === 'boss' ? BOSS_DEFEAT_BONUS : LEVEL_CLEAR_BONUS * wave) : 0;
  const reward = {
    kind,
    wave,
    name: rules.name,
    difficulty,
    correct,
    wrong,
    total: answered,
    livesLeft: Math.max(0, rules.lives - wrong),
    passed,
    stars: starsFor(rules, { correct, passed }),
    bestStreak,
    puzzlePoints: points,
    clearBonus,
    scoreBonus: points + clearBonus,
    energy: correct * ENERGY_PER_CORRECT,
    abilities: kind === 'level' ? abilitiesForStreak(bestStreak) : [],
    achievements: [],
  };
  if (kind === 'boss' && passed && difficulty === 'hard' && wrong === 0) reward.achievements.push('legendary_defender');
  return reward;
}

// Everything the level intro screen shows, from the same rules that score it.
function describeChallenge(kind, wave, difficulty = 'normal') {
  const rules = rulesFor(kind, wave, difficulty);
  const isBoss = kind === 'boss';
  return {
    kind,
    wave,
    name: rules.name,
    difficulty,
    questions: rules.maxQuestions,
    targetCorrect: rules.targetCorrect,
    lives: rules.lives,
    timeLimitSeconds: rules.timeLimitSeconds,
    hints: rules.hints,
    hintPenalty: rules.hintPenalty,
    basePoints: rules.basePoints,
    streakAbilities: isBoss ? [] : STREAK_ABILITIES.map(({ streak, id, name, slot }) => ({ streak, id, name, slot })),
    preview: isBoss
      ? `BREAK ALL ${BOSS_LAYERS} SHIELD LAYERS OF THE MOTHERSHIP`
      : `LEVEL ${wave} · ${rules.name.toUpperCase()} · SOLVE 10 BANANA PUZZLES`,
    note: 'Every puzzle comes live from the Banana API, which has no difficulty setting - '
      + 'later levels are harder only because of shorter time limits and fewer hints. '
      + 'If the Banana API is down, maths questions from the Open Trivia Database are used as a clearly labelled backup.',
  };
}

module.exports = {
  TOTAL_LEVELS, LIVES, BOSS_LAYERS, LEVELS, BOSS, KINDS, DIFFICULTIES, TIME_FACTOR, STREAK_ABILITIES,
  LEVEL_CLEAR_BONUS, BOSS_DEFEAT_BONUS, ENERGY_PER_CORRECT,
  validWave, rulesFor, streakMultiplier, pointsForAnswer, isFinished, isPassed, starsFor, abilitiesForStreak,
  calculateRewards, describeChallenge,
};
