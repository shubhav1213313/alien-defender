const {
  rulesFor, pointsForAnswer, streakMultiplier, isFinished, starsFor, abilitiesForStreak,
  calculateRewards, describeChallenge, validWave, LEVELS, LIVES, BOSS_LAYERS,
} = require('../../src/services/arenaRules');

describe('Puzzle levels (kind "level")', () => {
  test('five levels with shrinking time limits and fewer hints', () => {
    expect(Object.keys(LEVELS)).toEqual(['1', '2', '3', '4', '5']);
    expect([1, 2, 3, 4, 5].map((l) => rulesFor('level', l).timeLimitSeconds)).toEqual([60, 45, 35, 25, 20]);
    expect([1, 2, 3, 4, 5].map((l) => rulesFor('level', l).hints)).toEqual([3, 2, 1, 1, 0]);
    expect(rulesFor('level', 4).hintPenalty).toBe(100);
  });

  test('level 1 is 5 puzzles (3 correct to pass) on every difficulty; levels 2-5 are 10 (8 to pass)', () => {
    for (const difficulty of ['easy', 'normal', 'hard']) {
      expect(rulesFor('level', 1, difficulty)).toMatchObject({ maxQuestions: 5, targetCorrect: 5, passCorrect: 3, lives: LIVES });
    }
    for (const level of [2, 3, 4, 5]) {
      expect(rulesFor('level', level)).toMatchObject({ maxQuestions: 10, targetCorrect: 10, passCorrect: 8, lives: LIVES });
    }
  });

  test('level 1: 3 of 5 correct passes, 2 of 5 fails; it ends after the 5th puzzle', () => {
    const rules = rulesFor('level', 1);
    expect(isFinished(rules, { answered: 4, correct: 3, wrong: 1 })).toBe(false);
    expect(isFinished(rules, { answered: 5, correct: 3, wrong: 2 })).toBe(true);
    expect(calculateRewards({ kind: 'level', wave: 1, correct: 3, answered: 5, wrong: 2 })).toMatchObject({ passed: true, stars: 1, livesLeft: 1 });
    expect(calculateRewards({ kind: 'level', wave: 1, correct: 5, answered: 5, wrong: 0 })).toMatchObject({ passed: true, stars: 3 });
    expect(calculateRewards({ kind: 'level', wave: 1, correct: 4, answered: 5, wrong: 1 })).toMatchObject({ passed: true, stars: 2 });
    expect(calculateRewards({ kind: 'level', wave: 1, correct: 2, answered: 5, wrong: 3 })).toMatchObject({ passed: false, stars: 0 });
  });

  test('difficulty changes the time per puzzle', () => {
    expect(rulesFor('level', 1, 'easy').timeLimitSeconds).toBe(75);
    expect(rulesFor('level', 1, 'normal').timeLimitSeconds).toBe(60);
    expect(rulesFor('level', 1, 'hard').timeLimitSeconds).toBe(45);
  });

  test('a level ends after 10 puzzles or when the 3 lives are gone', () => {
    const rules = rulesFor('level', 2);
    expect(isFinished(rules, { answered: 9, correct: 9, wrong: 0 })).toBe(false);
    expect(isFinished(rules, { answered: 10, correct: 8, wrong: 2 })).toBe(true);
    expect(isFinished(rules, { answered: 3, correct: 0, wrong: 3 })).toBe(true);
  });

  test('stars: 10/10 = 3, 9/10 = 2, 8/10 = 1, failed = 0', () => {
    const rules = rulesFor('level', 2);
    expect(starsFor(rules, { correct: 10, passed: true })).toBe(3);
    expect(starsFor(rules, { correct: 9, passed: true })).toBe(2);
    expect(starsFor(rules, { correct: 8, passed: true })).toBe(1);
    expect(starsFor(rules, { correct: 5, passed: false })).toBe(0);
  });

  test('validates which waves each kind may use', () => {
    expect([0, 1, 5, 6].map((w) => validWave('level', w))).toEqual([false, true, true, false]);
    expect([4, 5].map((w) => validWave('boss', w))).toEqual([false, true]);
    expect(validWave('wave', 1)).toBe(false);
    expect(validWave('special', 1)).toBe(false);
  });
});

describe('Scoring', () => {
  test('streak multiplier: x1, x2 from 3 in a row, x3 from 5 in a row', () => {
    expect([1, 2, 3, 4, 5, 9].map(streakMultiplier)).toEqual([1, 1, 2, 2, 3, 3]);
  });

  test('points = (100 x level + speed bonus up to 100) x streak multiplier', () => {
    const rules = rulesFor('level', 3); // 35 s
    expect(pointsForAnswer(rules, { secondsRemaining: 35, streak: 1 })).toBe(400);
    expect(pointsForAnswer(rules, { secondsRemaining: 0, streak: 1 })).toBe(300);
    expect(pointsForAnswer(rules, { secondsRemaining: 17.5, streak: 3 })).toBe(700);
    expect(pointsForAnswer(rules, { secondsRemaining: 35, streak: 5 })).toBe(1200);
  });

  test('answer streaks unlock the abilities used in bonus rounds', () => {
    expect(abilitiesForStreak(2)).toEqual([]);
    expect(abilitiesForStreak(3).map((a) => a.id)).toEqual(['plasmaShield']);
    expect(abilitiesForStreak(7).map((a) => a.id)).toEqual(['plasmaShield', 'hyperBlaster', 'tripleBeam']);
    expect(abilitiesForStreak(10).map((a) => a.slot)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('calculateRewards', () => {
  test('a passed level: stars, clear bonus, energy and streak abilities', () => {
    const r = calculateRewards({ kind: 'level', wave: 2, correct: 9, answered: 10, wrong: 1, bestStreak: 6, points: 3000 });
    expect(r).toMatchObject({
      passed: true, stars: 2, livesLeft: 2, total: 10, clearBonus: 1000, scoreBonus: 4000, energy: 90, puzzlePoints: 3000,
    });
    expect(r.abilities.map((a) => a.id)).toEqual(['plasmaShield', 'hyperBlaster']);
  });

  test('a failed level (3 wrong answers) gives no clear bonus and no stars', () => {
    const r = calculateRewards({ kind: 'level', wave: 2, correct: 4, answered: 7, wrong: 3, bestStreak: 4, points: 900 });
    expect(r).toMatchObject({ passed: false, stars: 0, livesLeft: 0, clearBonus: 0, scoreBonus: 900 });
  });

  test('the boss is beaten by 10 correct answers before 3 wrong ones', () => {
    expect(rulesFor('boss', 5)).toMatchObject({ targetCorrect: BOSS_LAYERS, maxQuestions: 12, hints: 0 });
    const won = calculateRewards({ kind: 'boss', wave: 5, correct: 10, answered: 12, wrong: 2, bestStreak: 8, points: 9000 });
    expect(won).toMatchObject({ passed: true, clearBonus: 5000, abilities: [], achievements: [] });
    const lost = calculateRewards({ kind: 'boss', wave: 5, correct: 7, answered: 10, wrong: 3 });
    expect(lost).toMatchObject({ passed: false, clearBonus: 0 });
  });

  test('a flawless boss victory on Hard earns Legendary Defender', () => {
    const r = calculateRewards({ kind: 'boss', wave: 5, difficulty: 'hard', correct: 10, answered: 10, wrong: 0 });
    expect(r.achievements).toEqual(['legendary_defender']);
    const notFlawless = calculateRewards({ kind: 'boss', wave: 5, difficulty: 'hard', correct: 10, answered: 11, wrong: 1 });
    expect(notFlawless.achievements).toEqual([]);
  });

  test('rejects impossible counts', () => {
    expect(() => calculateRewards({ kind: 'level', wave: 2, correct: 11, answered: 11, wrong: 0 })).toThrow(/Invalid/);
    expect(() => calculateRewards({ kind: 'level', wave: 1, correct: 6, answered: 6, wrong: 0 })).toThrow(/Invalid/);
    expect(() => calculateRewards({ kind: 'level', wave: 2, correct: 5, answered: 9, wrong: 1 })).toThrow(/equal/);
    expect(() => calculateRewards({ kind: 'special', wave: 1, correct: 1, answered: 1, wrong: 0 })).toThrow(/Unknown/);
  });
});

describe('describeChallenge', () => {
  test('a level intro names the level and lists the streak abilities', () => {
    const d = describeChallenge('level', 3, 'hard');
    expect(d).toMatchObject({ name: 'Captain', questions: 10, passCorrect: 8, lives: 3, timeLimitSeconds: 26, hints: 1 });
    expect(d.preview).toBe('LEVEL 3 · CAPTAIN · 10 ALIENS · SOLVE 10 BANANA PUZZLES');
    expect(describeChallenge('level', 1, 'hard')).toMatchObject({ questions: 5, passCorrect: 3 });
    expect(d.streakAbilities.map((a) => a.streak)).toEqual([3, 5, 7, 9, 10]);
    expect(d.note).toMatch(/no difficulty setting/);
  });

  test('the boss intro explains the 10 shield layers', () => {
    expect(describeChallenge('boss', 5).preview).toBe('BREAK ALL 10 SHIELD LAYERS OF THE MOTHERSHIP');
  });
});

test('the browser alien fleet has one alien per puzzle of each level', async () => {
  const { FLEET_SIZE_BY_LEVEL } = await import('../../public/js/game/PuzzleScene.js');
  for (const level of [1, 2, 3, 4, 5]) expect(FLEET_SIZE_BY_LEVEL[level]).toBe(rulesFor('level', level).maxQuestions);
});
