// LIVE tests - call the REAL Banana, Open Trivia DB and ZenQuotes APIs over the internet.
// Not part of `npm test` (which is fully mocked and offline).
// Run with: npm run test:live
const request = require('supertest');
const { fetchBananaPuzzle } = require('../../src/services/bananaService');
const { createTestApp } = require('../helpers/testApp');
const { PuzzleService } = require('../../src/services/puzzleService');
const { TriviaService, fetchTriviaQuestions } = require('../../src/services/triviaService');

jest.setTimeout(30000);

describe('LIVE: Marc Conrad Banana API', () => {
  test('returns a real PNG puzzle with an integer solution', async () => {
    const puzzle = await fetchBananaPuzzle({ timeoutMs: 10000 });
    expect(puzzle.source).toBe('banana');
    expect(puzzle.image).toMatch(/^data:image\/png;base64,iVBORw0KGgo/); // PNG signature
    expect(Number.isInteger(puzzle.solution)).toBe(true);
    console.log(`Banana API OK - solution ${puzzle.solution}, latency ${puzzle.latencyMs}ms, image ${Math.round(puzzle.image.length / 1024)}KB`);
  });

  // The solution is never sent before answering, so the live test cannot
  // know it in advance: it answers 0 and checks that the server marks the
  // answer and reveals each live puzzle's solution afterwards. A level ends
  // after 3 wrong answers (or 10 puzzles), so this plays until the server
  // says the level is over. Every puzzle must be a different live image.
  test('a puzzle level over HTTP: live Banana puzzles end to end', async () => {
    const { app } = createTestApp({ puzzleService: new PuzzleService() }); // real Banana API, in-memory DB
    const created = await request(app).post('/api/challenges').send({ kind: 'level', wave: 1 }).expect(201);
    expect(created.body.data).toMatchObject({ maxQuestions: 10, livesLeft: 3 });
    const id = created.body.data.arenaId;
    const seen = [];
    const images = new Set();
    let last;
    for (let i = 0; !(last && last.completed); i += 1) {
      const q = await request(app).get(`/api/challenges/${id}/question`).expect(200);
      expect(q.body.data.source).toBe('banana');
      expect(q.body.data.image).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
      expect(JSON.stringify(q.body)).not.toMatch(/solution/);
      images.add(q.body.data.image);
      last = (await request(app).post(`/api/challenges/${id}/answer`).send({ questionIndex: i, answer: 0 }).expect(200)).body.data;
      seen.push(`${q.body.data.latencyMs}ms -> solution ${last.correctAnswer}`);
    }
    expect(images.size).toBe(last.answered); // no duplicate puzzle within the level
    console.log(`Live level: ${seen.join(' | ')}`);
    const claim = await request(app).post(`/api/challenges/${id}/claim`).expect(200);
    expect(claim.body.data.total).toBe(last.answered);
  });
});

describe('LIVE: Open Trivia DB (backup puzzle source)', () => {
  test('returns real maths questions with one correct and three wrong answers', async () => {
    const { questions, latencyMs } = await fetchTriviaQuestions({ timeoutMs: 10000 });
    expect(questions.length).toBeGreaterThan(10);
    expect(questions[0]).toEqual({ question: expect.any(String), correct: expect.any(String), incorrect: expect.any(Array) });
    expect(questions[0].question).not.toMatch(/%[0-9A-F]{2}/); // URL encoding was decoded
    console.log(`Open Trivia DB OK - ${questions.length} questions in ${latencyMs}ms, e.g. "${questions[0].question}"`);
  });

  test('when the Banana API is down, a level is served from Open Trivia DB over HTTP', async () => {
    // Open Trivia DB allows one request per 5 seconds per IP, and the test
    // above has just made one.
    await new Promise((resolve) => { setTimeout(resolve, 6000); });
    const offlineBanana = async () => { throw Object.assign(new Error('simulated outage'), { code: 'TIMEOUT' }); };
    const puzzleService = new PuzzleService({ fetchPuzzle: offlineBanana, backup: new TriviaService(), logger: { warn() {} } });
    const { app } = createTestApp({ puzzleService });
    const created = await request(app).post('/api/challenges').send({ kind: 'level', wave: 1 }).expect(201);
    const q = await request(app).get(`/api/challenges/${created.body.data.arenaId}/question`).expect(200);
    expect(q.body.data).toMatchObject({ type: 'trivia', source: 'opentdb', image: null });
    expect(q.body.data.options).toHaveLength(4);
    expect(JSON.stringify(q.body)).not.toMatch(/solution|correct_answer/);
    console.log(`Backup question: ${q.body.data.question} ${JSON.stringify(q.body.data.options)}`);
  });
});

describe('LIVE: ZenQuotes API', () => {
  const { fetchZenQuotes, QuoteService } = require('../../src/services/quoteService');

  // ONE real call (the free tier allows 5 per 30 seconds). If the limit was
  // already used up by someone on this IP, RATE_LIMITED is reported and
  // the fallback path is verified instead.
  test('batch endpoint returns real quotes, or a correctly detected rate limit', async () => {
    try {
      const { quotes, latencyMs } = await fetchZenQuotes({ timeoutMs: 10000 });
      expect(quotes.length).toBeGreaterThan(10);
      expect(quotes[0]).toEqual({ quote: expect.any(String), author: expect.any(String) });
      console.log(`ZenQuotes OK - ${quotes.length} quotes in ${latencyMs}ms, e.g. "${quotes[0].quote}" - ${quotes[0].author}`);
    } catch (err) {
      expect(err.code).toBe('RATE_LIMITED');
      console.log('ZenQuotes rate limit active - detected correctly');
      const fallback = await new QuoteService({ fetchQuotes: async () => { throw err; }, logger: { warn() {} } }).getQuote('menu');
      expect(fallback.source).toBe('fallback');
    }
  });
});
