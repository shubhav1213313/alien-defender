// Integration tests for the Banana puzzle challenge REST API.
// The Banana API is MOCKED here (see tests/live for the real connectivity check).
const request = require('supertest');
const { createTestApp } = require('../helpers/testApp');
const { ChallengeService } = require('../../src/services/challengeService');
const { PuzzleService } = require('../../src/services/puzzleService');
const { BananaApiError } = require('../../src/services/bananaService');
const { TriviaService } = require('../../src/services/triviaService');

const SOLUTIONS = [2, 8, 5];

// Every fetch returns a new image; solutions cycle through SOLUTIONS.
function appWith(fetchPuzzle) {
  let i = 0;
  const puzzles = new PuzzleService({
    fetchPuzzle: fetchPuzzle || (async () => {
      const n = i;
      i += 1;
      return { image: `data:image/png;base64,AAAA${n}`, solution: SOLUTIONS[n % SOLUTIONS.length], source: 'banana', latencyMs: 250 };
    }),
    logger: { warn: () => {} },
  });
  return createTestApp({ challengeService: new ChallengeService({ puzzleProvider: puzzles }) }).app;
}

async function start(app, body = { kind: 'level', wave: 1 }) {
  const res = await request(app).post('/api/challenges').send(body);
  expect(res.status).toBe(201);
  return res.body.data.arenaId;
}

// pattern: true = answer correctly, false = answer wrongly.
async function play(app, id, pattern) {
  const results = [];
  for (const right of pattern) {
    const q = await request(app).get(`/api/challenges/${id}/question`).expect(200);
    const { questionIndex } = q.body.data;
    const solution = SOLUTIONS[questionIndex % SOLUTIONS.length];
    const a = await request(app).post(`/api/challenges/${id}/answer`)
      .send({ questionIndex, answer: right ? solution : (solution + 1) % 10 }).expect(200);
    results.push(a.body.data);
  }
  return results;
}

describe('GET /api/challenges/rules', () => {
  test('a level: 10 puzzles, 3 lives, its time limit, hints and streak abilities', async () => {
    const res = await request(appWith()).get('/api/challenges/rules?kind=level&wave=2');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      kind: 'level', wave: 2, name: 'Pilot', questions: 10, lives: 3, timeLimitSeconds: 45, hints: 2,
      preview: 'LEVEL 2 · PILOT · 10 ALIENS · SOLVE 10 BANANA PUZZLES',
    });
    expect(res.body.data.streakAbilities).toHaveLength(5);
  });

  test('difficulty changes the time limit', async () => {
    const res = await request(appWith()).get('/api/challenges/rules?kind=level&wave=1&difficulty=hard');
    expect(res.body.data.timeLimitSeconds).toBe(45);
  });

  test('the boss: break 10 shield layers', async () => {
    const res = await request(appWith()).get('/api/challenges/rules?kind=boss&wave=5');
    expect(res.body.data).toMatchObject({ targetCorrect: 10, hints: 0, preview: 'BREAK ALL 10 SHIELD LAYERS OF THE MOTHERSHIP' });
  });

  test.each(['kind=level&wave=6', 'kind=boss&wave=1', 'kind=wave&wave=1', 'kind=special&wave=1', 'wave=9', 'wave=1&difficulty=expert'])(
    'rejects %s with 400', async (q) => {
      expect((await request(appWith()).get(`/api/challenges/rules?${q}`)).status).toBe(400);
    },
  );
});

describe('Puzzle level lifecycle', () => {
  test('creates a level of 10 live Banana puzzles', async () => {
    const res = await request(appWith()).post('/api/challenges').send({ kind: 'level', wave: 3 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'level', wave: 3, maxQuestions: 10, livesLeft: 3, hintsLeft: 1 });
  });

  test('kind defaults to level', async () => {
    const res = await request(appWith()).post('/api/challenges').send({ wave: 1 });
    expect(res.body.data.kind).toBe('level');
  });

  test('puzzle responses contain the genuine image but never the solution', async () => {
    const app = appWith();
    const id = await start(app);
    const res = await request(app).get(`/api/challenges/${id}/question`);
    expect(res.body.data).toMatchObject({ questionNumber: 1, maxQuestions: 5, source: 'banana', latencyMs: 250, livesLeft: 3 });
    expect(res.body.data.image).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(res.body)).not.toMatch(/solution/);
  });

  test('a full level over HTTP: 9/10 passes with 2 stars; the server reports points and streaks', async () => {
    const app = appWith();
    const id = await start(app, { kind: 'level', wave: 2 });
    const results = await play(app, id, [true, true, true, true, true, false, true, true, true, true]);
    expect(results[4]).toMatchObject({ correct: true, streak: 5 });
    expect(results[5]).toMatchObject({ correct: false, livesLeft: 2, streak: 0 });
    expect(results.at(-1)).toMatchObject({ completed: true, passed: true });
    const { body } = await request(app).post(`/api/challenges/${id}/claim`).expect(200);
    expect(body.data).toMatchObject({ passed: true, stars: 2, correct: 9, total: 10, bestStreak: 5, clearBonus: 1000 });
    expect(body.data.abilities.map((a) => a.id)).toEqual(['plasmaShield', 'hyperBlaster']);
    expect((await request(app).post(`/api/challenges/${id}/claim`)).status).toBe(409); // no duplicate rewards
  });

  test('three wrong answers end the level: Earth has no lives left', async () => {
    const app = appWith();
    const id = await start(app);
    const results = await play(app, id, [false, false, false]);
    expect(results.at(-1)).toMatchObject({ completed: true, passed: false, livesLeft: 0 });
    expect((await request(app).get(`/api/challenges/${id}/question`)).status).toBe(409);
    const { body } = await request(app).post(`/api/challenges/${id}/claim`).expect(200);
    expect(body.data).toMatchObject({ passed: false, stars: 0 });
  });

  test('the boss over HTTP: 10 correct answers break the Mothership shield', async () => {
    const app = appWith();
    const id = await start(app, { kind: 'boss', wave: 5 });
    const results = await play(app, id, Array(10).fill(true));
    expect(results.at(-1)).toMatchObject({ completed: true, passed: true, correctCount: 10 });
    const { body } = await request(app).post(`/api/challenges/${id}/claim`).expect(200);
    expect(body.data).toMatchObject({ kind: 'boss', passed: true, clearBonus: 5000 });
  });

  test('duplicate submissions are rejected with 409', async () => {
    const app = appWith();
    const id = await start(app);
    await request(app).get(`/api/challenges/${id}/question`);
    await request(app).post(`/api/challenges/${id}/answer`).send({ questionIndex: 0, answer: 9 }).expect(200);
    expect((await request(app).post(`/api/challenges/${id}/answer`).send({ questionIndex: 0, answer: 2 })).status).toBe(409);
  });

  test.each([['abc'], ['-1'], ['1.5'], ['1000'], [{ $gt: 0 }]])('invalid answer %p -> 400', async (answer) => {
    const app = appWith();
    const id = await start(app);
    await request(app).get(`/api/challenges/${id}/question`);
    expect((await request(app).post(`/api/challenges/${id}/answer`).send({ questionIndex: 0, answer })).status).toBe(400);
  });

  test('hint: 200 in level 1, 403 in level 5 and the boss', async () => {
    const app = appWith();
    const one = await start(app);
    await request(app).get(`/api/challenges/${one}/question`);
    expect((await request(app).post(`/api/challenges/${one}/hint`)).body.data).toMatchObject({ hint: expect.stringMatching(/even|odd/), hintsLeft: 2 });
    for (const body of [{ kind: 'level', wave: 5 }, { kind: 'boss', wave: 5 }]) {
      const id = await start(app, body);
      await request(app).get(`/api/challenges/${id}/question`);
      expect((await request(app).post(`/api/challenges/${id}/hint`)).status).toBe(403);
    }
  });
});

describe('Banana API outage (no fabricated puzzles)', () => {
  test('503 with a clear message and code; Retry succeeds once the API is back', async () => {
    let down = true;
    let i = 0;
    const app = appWith(async () => {
      if (down) throw new BananaApiError('Banana API timed out after 4000ms', 'TIMEOUT');
      i += 1;
      return { image: `data:image/png;base64,AAAA${i}`, solution: 2, source: 'banana', latencyMs: 9 };
    });
    const id = await start(app);
    const fail = await request(app).get(`/api/challenges/${id}/question`);
    expect(fail.status).toBe(503);
    expect(fail.body).toEqual({ success: false, code: 'PUZZLE_API_UNAVAILABLE',
      error: 'The Banana puzzle service is unavailable right now. Please retry in a moment.' });
    down = false;
    const retry = await request(app).get(`/api/challenges/${id}/question`);
    expect(retry.status).toBe(200);
    expect(retry.body.data.source).toBe('banana');
  });
});

describe('Backup puzzle API: Open Trivia DB while the Banana API is down', () => {
  function appWithBackup({ bananaDown = true } = {}) {
    const trivia = new TriviaService({
      fetchQuestions: async () => ({
        latencyMs: 55,
        questions: [1, 2, 3, 4, 5].map((n) => ({ question: `What is ${n} x 1?`, correct: String(n), incorrect: ['70', '80', '90'] })),
      }),
    });
    const puzzles = new PuzzleService({
      fetchPuzzle: async () => {
        if (bananaDown) throw new BananaApiError('Banana API timed out after 4000ms', 'TIMEOUT');
        return { image: 'data:image/png;base64,AAAA', solution: 3, source: 'banana', latencyMs: 9 };
      },
      backup: trivia,
      logger: { warn: () => {} },
    });
    return createTestApp({ puzzleService: puzzles, challengeService: new ChallengeService({ puzzleProvider: puzzles }) }).app;
  }

  test('the level goes on with labelled Open Trivia DB questions, answered with 1-4', async () => {
    const app = appWithBackup();
    const id = await start(app);
    const q = await request(app).get(`/api/challenges/${id}/question`).expect(200);
    expect(q.body.data).toMatchObject({ type: 'trivia', source: 'opentdb', image: null, latencyMs: 55,
      attribution: { url: 'https://opentdb.com/' } });
    const n = Number(q.body.data.question.match(/What is (\d)/)[1]);
    const option = q.body.data.options.indexOf(String(n)) + 1;
    const a = await request(app).post(`/api/challenges/${id}/answer`).send({ questionIndex: 0, answer: option }).expect(200);
    expect(a.body.data).toMatchObject({ correct: true, correctAnswer: option, livesLeft: 3 });
  });

  test('GET /api/status reports the Banana outage and the backup in use', async () => {
    const app = appWithBackup();
    const id = await start(app);
    await request(app).get(`/api/challenges/${id}/question`).expect(200);
    const { body } = await request(app).get('/api/status').expect(200);
    expect(body.data.banana).toMatchObject({ source: 'banana', error: 'TIMEOUT' });
    expect(body.data.trivia).toMatchObject({ source: 'opentdb', latencyMs: 55, error: null });
  });

  test('while the Banana API works, the backup is never used', async () => {
    const app = appWithBackup({ bananaDown: false });
    const id = await start(app);
    const q = await request(app).get(`/api/challenges/${id}/question`).expect(200);
    expect(q.body.data).toMatchObject({ type: 'banana', source: 'banana' });
    expect((await request(app).get('/api/status')).body.data.trivia).toMatchObject({ source: null });
  });
});

describe('Rate limiting', () => {
  test('creating too many challenges in a minute returns 429', async () => {
    const { app } = createTestApp({
      challengeService: new ChallengeService({ puzzleProvider: { getPuzzle: async () => ({}) }, prefetch: false }),
      rateLimiting: true,
    });
    let last;
    for (let i = 0; i < 21; i += 1) last = await request(app).post('/api/challenges').send({ kind: 'level', wave: 1 });
    expect(last.status).toBe(429);
  });
});
