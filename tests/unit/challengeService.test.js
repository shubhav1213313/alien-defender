const { ChallengeService, SUBMIT_GRACE_SECONDS, DUPLICATE_REFETCHES } = require('../../src/services/challengeService');
const { PuzzleUnavailableError } = require('../../src/services/puzzleService');

// Mock Banana provider: a new image every call; solutions cycle 3, 7, 1.
function mockProvider(solutions = [3, 7, 1]) {
  let i = 0;
  return {
    getPuzzle: jest.fn(async () => {
      const n = i;
      i += 1;
      return { image: `data:image/png;base64,AAAA${n}`, solution: solutions[n % solutions.length], source: 'banana', latencyMs: 100 };
    }),
  };
}
const solutionOf = (index, solutions = [3, 7, 1]) => solutions[index % solutions.length];

function setup({ kind = 'level', wave = 1, difficulty = 'normal', provider = mockProvider(), prefetch = false } = {}) {
  let clock = 1_000_000;
  const service = new ChallengeService({ puzzleProvider: provider, now: () => clock, idGenerator: () => 'c1', prefetch });
  const arena = service.createArena({ kind, wave, difficulty });
  return { service, provider, arena, advance: (s) => { clock += s * 1000; } };
}

// Answers puzzles in order: true = the right answer, false = a wrong one.
async function play(service, pattern) {
  const results = [];
  for (const right of pattern) {
    const q = await service.getQuestion('c1');
    const solution = solutionOf(q.questionIndex);
    results.push(service.submitAnswer('c1', { questionIndex: q.questionIndex, answer: right ? solution : (solution + 1) % 10 }));
  }
  return results;
}

describe('ChallengeService: puzzle levels', () => {
  test('validates kind, wave and difficulty', () => {
    const { service } = setup();
    expect(() => service.createArena({ kind: 'level', wave: 6 })).toThrow(/not valid/);
    expect(() => service.createArena({ kind: 'boss', wave: 2 })).toThrow(/not valid/);
    expect(() => service.createArena({ kind: 'wave', wave: 1 })).toThrow(/kind must be/);
    expect(() => service.createArena({ kind: 'special', wave: 1 })).toThrow(/kind must be/);
    expect(() => service.createArena({ kind: 'level', wave: 1, difficulty: 'expert' })).toThrow(/difficulty/);
    expect(() => service.createArena({ kind: '__proto__', wave: 1 })).toThrow(/kind must be/);
  });

  test('a level is 10 live Banana puzzles with 3 lives', async () => {
    const { service, arena, provider } = setup();
    expect(arena).toMatchObject({ maxQuestions: 10, lives: 3, livesLeft: 3, hintsLeft: 3, timeLimitSeconds: 60, name: 'Cadet' });
    const results = await play(service, Array(10).fill(true));
    expect(results.at(-1)).toMatchObject({ completed: true, passed: true, correctCount: 10, livesLeft: 3, answered: 10 });
    expect(provider.getPuzzle).toHaveBeenCalledTimes(10);
    await expect(service.getQuestion('c1')).rejects.toMatchObject({ status: 409 });
  });

  test('each wrong answer costs a life; the third ends the level as failed', async () => {
    const { service } = setup();
    const results = await play(service, [true, false, false, true, false]);
    expect(results.map((r) => r.livesLeft)).toEqual([3, 2, 1, 1, 0]);
    expect(results.at(-1)).toMatchObject({ completed: true, passed: false, answered: 5 });
    expect(service.claimRewards('c1')).toMatchObject({ passed: false, stars: 0, correct: 2, wrong: 3, total: 5 });
  });

  test('puzzles never include the solution', async () => {
    const { service } = setup();
    const q = await service.getQuestion('c1');
    expect(JSON.stringify(q)).not.toMatch(/solution|correctAnswer/);
    expect(q).toMatchObject({ questionNumber: 1, maxQuestions: 10, source: 'banana', latencyMs: 100, livesLeft: 3 });
  });

  test('asking again returns the same puzzle (no rerolling)', async () => {
    const { service, provider } = setup();
    const a = await service.getQuestion('c1');
    const b = await service.getQuestion('c1');
    expect(b.image).toBe(a.image);
    expect(provider.getPuzzle).toHaveBeenCalledTimes(1);
  });

  test('wrong answers reveal the solution and reset the streak', async () => {
    const { service } = setup();
    const [first, second, third] = await play(service, [true, true, false]);
    expect(first).toMatchObject({ streak: 1 });
    expect(second).toMatchObject({ streak: 2 });
    expect(third).toMatchObject({ correct: false, correctAnswer: 1, streak: 0, bestStreak: 2, pointsEarned: 0 });
  });

  test('points are calculated on the server: speed bonus and streak multiplier', async () => {
    const { service, advance } = setup({ wave: 2 }); // 200 base, 45 s
    await service.getQuestion('c1');
    expect(service.submitAnswer('c1', { questionIndex: 0, answer: 3 }).pointsEarned).toBe(300); // instant: 200 + 100
    await service.getQuestion('c1');
    advance(45);
    expect(service.submitAnswer('c1', { questionIndex: 1, answer: 7 }).pointsEarned).toBe(200); // no time left
    await service.getQuestion('c1');
    const third = service.submitAnswer('c1', { questionIndex: 2, answer: 1 });
    expect(third).toMatchObject({ streak: 3, pointsEarned: 600, points: 1100 }); // x2 from 3 in a row
  });

  test('only one scored submission per puzzle', async () => {
    const { service } = setup();
    await service.getQuestion('c1');
    service.submitAnswer('c1', { questionIndex: 0, answer: 5 });
    expect(() => service.submitAnswer('c1', { questionIndex: 0, answer: 3 })).toThrow('already been answered');
  });

  test('answers after the time limit (plus grace) count as wrong', async () => {
    const { service, advance } = setup();
    await service.getQuestion('c1');
    advance(60 + SUBMIT_GRACE_SECONDS + 1);
    expect(service.submitAnswer('c1', { questionIndex: 0, answer: 3 })).toMatchObject({ correct: false, timedOut: true, livesLeft: 2 });
  });

  test('hints: narrow the answer without revealing it, limited per level', async () => {
    const { service } = setup({ wave: 3 }); // 1 hint in level 3
    await service.getQuestion('c1');
    expect(service.useHint('c1')).toMatchObject({ hint: 'The answer is an odd number between 0 and 4.', hintsLeft: 0, penalty: 0 });
    expect(() => service.useHint('c1')).toThrow('already used');
    service.submitAnswer('c1', { questionIndex: 0, answer: 3 });
    expect((await service.getQuestion('c1')).hintAvailable).toBe(false);
    expect(() => service.useHint('c1')).toThrow('No hints left');
  });

  test('level 4 hints cost points; level 5 has none', async () => {
    const four = setup({ wave: 4 });
    await play(four.service, [true]);
    await four.service.getQuestion('c1');
    const hint = four.service.useHint('c1');
    expect(hint.penalty).toBe(100);
    expect(hint.points).toBe(four.service.publicArena(four.service.getArena('c1')).points);
    const five = setup({ wave: 5 });
    await five.service.getQuestion('c1');
    expect(() => five.service.useHint('c1')).toThrow(expect.objectContaining({ status: 403 }));
  });

  test('when the Banana API is down nothing is stored, so Retry works', async () => {
    let fail = true;
    const provider = { getPuzzle: jest.fn(async () => {
      if (fail) throw new PuzzleUnavailableError({ code: 'TIMEOUT' });
      return { image: 'data:image/png;base64,AAAA', solution: 4, source: 'banana', latencyMs: 5 };
    }) };
    const { service } = setup({ provider });
    await expect(service.getQuestion('c1')).rejects.toMatchObject({ status: 503, code: 'PUZZLE_API_UNAVAILABLE' });
    fail = false;
    expect((await service.getQuestion('c1')).questionNumber).toBe(1);
  });

  test('a repeated Banana puzzle within a level is skipped', async () => {
    const images = ['P1', 'P1', 'P2'];
    let i = 0;
    const provider = { getPuzzle: jest.fn(async () => ({ image: images[i], solution: [3, 3, 8][i++], source: 'banana', latencyMs: 5 })) };
    const { service } = setup({ provider });
    const first = await service.getQuestion('c1');
    service.submitAnswer('c1', { questionIndex: 0, answer: 3 });
    const second = await service.getQuestion('c1');
    expect([first.image, second.image]).toEqual(['P1', 'P2']);
    expect(service.submitAnswer('c1', { questionIndex: 1, answer: 8 })).toMatchObject({ correct: true, correctCount: 2 });
  });

  test('if the Banana API keeps repeating the same puzzle: 503, nothing stored, Retry works', async () => {
    let image = 'SAME';
    const provider = { getPuzzle: jest.fn(async () => ({ image, solution: 1, source: 'banana', latencyMs: 5 })) };
    const { service } = setup({ provider });
    await service.getQuestion('c1');
    service.submitAnswer('c1', { questionIndex: 0, answer: 1 });
    await expect(service.getQuestion('c1')).rejects.toMatchObject({ status: 503, code: 'PUZZLE_API_UNAVAILABLE', expose: true });
    expect(provider.getPuzzle).toHaveBeenCalledTimes(1 + DUPLICATE_REFETCHES + 1);
    image = 'NEW';
    expect((await service.getQuestion('c1')).image).toBe('NEW');
  });

  test('the result can be claimed once, only when the level is over', async () => {
    const { service } = setup({ wave: 2 });
    expect(() => service.claimRewards('c1')).toThrow('Finish the challenge first');
    await play(service, [true, true, true, true, true, false, true, true, true, true]);
    const reward = service.claimRewards('c1');
    expect(reward).toMatchObject({ passed: true, stars: 2, correct: 9, wrong: 1, bestStreak: 5, clearBonus: 1000 });
    expect(reward.abilities.map((a) => a.id)).toEqual(['plasmaShield', 'hyperBlaster']);
    expect(reward.scoreBonus).toBe(reward.puzzlePoints + 1000);
    expect(() => service.claimRewards('c1')).toThrow('already claimed');
  });

  test('expired or unknown challenges return 404', () => {
    const { service, advance } = setup();
    expect(() => service.getArena('nope')).toThrow(expect.objectContaining({ status: 404 }));
    advance(31 * 60);
    expect(() => service.getArena('c1')).toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe('ChallengeService: the Mothership boss', () => {
  test('10 correct answers break all shield layers', async () => {
    const { service, arena } = setup({ kind: 'boss', wave: 5 });
    expect(arena).toMatchObject({ targetCorrect: 10, maxQuestions: 12, hintsLeft: 0, timeLimitSeconds: 30 });
    const results = await play(service, [true, false, true, true, true, true, false, true, true, true, true, true]);
    expect(results.at(-1)).toMatchObject({ completed: true, passed: true, correctCount: 10, livesLeft: 1 });
    expect(service.claimRewards('c1')).toMatchObject({ passed: true, clearBonus: 5000 });
  });

  test('3 wrong answers and Earth falls', async () => {
    const { service } = setup({ kind: 'boss', wave: 5 });
    const results = await play(service, [false, true, false, false]);
    expect(results.at(-1)).toMatchObject({ completed: true, passed: false, livesLeft: 0 });
  });
});

describe('ChallengeService: prefetching the next puzzle', () => {
  test('the next Banana puzzle is fetched while the current one is solved', async () => {
    const { service, provider } = setup({ prefetch: true });
    await Promise.resolve(); // prefetch started at creation
    expect(provider.getPuzzle).toHaveBeenCalledTimes(1);
    const first = await service.getQuestion('c1');
    expect(provider.getPuzzle).toHaveBeenCalledTimes(1); // served from the prefetch
    service.submitAnswer('c1', { questionIndex: 0, answer: 3 });
    expect(provider.getPuzzle).toHaveBeenCalledTimes(2); // next one already on its way
    const second = await service.getQuestion('c1');
    expect(second.image).not.toBe(first.image);
    expect(provider.getPuzzle).toHaveBeenCalledTimes(2);
  });

  test('a failed prefetch is retried when the puzzle is requested', async () => {
    let fail = true;
    const provider = { getPuzzle: jest.fn(async () => {
      if (fail) throw new PuzzleUnavailableError({ code: 'NETWORK' });
      return { image: 'IMG', solution: 2, source: 'banana', latencyMs: 9 };
    }) };
    const { service } = setup({ provider, prefetch: true });
    await Promise.resolve();
    fail = false;
    expect((await service.getQuestion('c1')).image).toBe('IMG');
    expect(provider.getPuzzle).toHaveBeenCalledTimes(2);
  });

  test('nothing is prefetched once the level is over', async () => {
    const { service, provider } = setup({ prefetch: true });
    await play(service, [false, false, false]);
    const calls = provider.getPuzzle.mock.calls.length;
    await Promise.resolve();
    expect(provider.getPuzzle).toHaveBeenCalledTimes(calls);
    expect(calls).toBe(3);
  });
});
