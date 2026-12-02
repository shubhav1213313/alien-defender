// The backup puzzle source (Open Trivia DB) and the fallback logic in
// PuzzleService. All offline: the APIs are replaced by fakes.
const {
  parseTriviaResponse, fetchTriviaQuestions, TriviaService, TriviaApiError, ATTRIBUTION,
} = require('../../src/services/triviaService');
const { PuzzleService } = require('../../src/services/puzzleService');
const { ChallengeService } = require('../../src/services/challengeService');

// A real-shaped Open Trivia DB response (encode=url3986).
const enc = encodeURIComponent;
const apiResponse = (count = 3, code = 0) => JSON.stringify({
  response_code: code,
  results: Array.from({ length: count }, (_, i) => ({
    type: 'multiple',
    question: enc(`What is ${i} + 1? "quoted" & <b>`),
    correct_answer: enc(String(i + 1)),
    incorrect_answers: [enc('100'), enc('200'), enc('300')],
  })),
});

const silent = { warn() {} };
const offline = (code = 'TIMEOUT') => async () => { throw Object.assign(new Error('down'), { code }); };

describe('Open Trivia DB response parsing', () => {
  test('decodes URL-encoded text without any HTML handling', () => {
    const [first] = parseTriviaResponse(apiResponse(1));
    expect(first).toEqual({ question: 'What is 0 + 1? "quoted" & <b>', correct: '1', incorrect: ['100', '200', '300'] });
  });

  test.each([
    [JSON.stringify({ response_code: 5, results: [] }), 'RATE_LIMITED'],
    [JSON.stringify({ response_code: 1, results: [] }), 'NO_RESULTS'],
    [JSON.stringify({ response_code: 2, results: [] }), 'INVALID_RESPONSE'],
    ['<html>', 'INVALID_RESPONSE'],
    [JSON.stringify({ results: [] }), 'INVALID_RESPONSE'],
    [JSON.stringify({ response_code: 0, results: [{ question: 'x' }] }), 'NO_RESULTS'],
  ])('rejects %s with %s', (text, code) => {
    expect(() => parseTriviaResponse(text)).toThrow(expect.objectContaining({ code }));
  });

  test('fetch: HTTP errors, timeouts and network errors become clear error codes', async () => {
    const http = async () => ({ ok: false, status: 500 });
    await expect(fetchTriviaQuestions({ fetchImpl: http })).rejects.toMatchObject({ code: 'HTTP_ERROR' });
    const abort = async (url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    await expect(fetchTriviaQuestions({ fetchImpl: abort, timeoutMs: 10 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(fetchTriviaQuestions({ fetchImpl: async () => { throw new Error('ECONNRESET'); } })).rejects.toMatchObject({ code: 'NETWORK' });
    const ok = await fetchTriviaQuestions({ fetchImpl: async () => ({ ok: true, text: async () => apiResponse(2) }) });
    expect(ok.questions).toHaveLength(2);
    expect(ok.latencyMs).toEqual(expect.any(Number));
  });
});

describe('TriviaService', () => {
  test('one batch call serves many puzzles (cache shared by every player)', async () => {
    const fetchQuestions = jest.fn(async () => ({ questions: parseTriviaResponse(apiResponse(5)), latencyMs: 120 }));
    const trivia = new TriviaService({ fetchQuestions });
    for (let i = 0; i < 6; i += 1) await trivia.getPuzzle();
    expect(fetchQuestions).toHaveBeenCalledTimes(1);
    expect(trivia.status).toMatchObject({ source: 'opentdb', latencyMs: 120, error: null });
  });

  test('a puzzle has 4 shuffled options and the solution is the number of the right one', async () => {
    const trivia = new TriviaService({ fetchQuestions: async () => ({ questions: parseTriviaResponse(apiResponse(1)), latencyMs: 5 }) });
    for (let i = 0; i < 10; i += 1) {
      const p = await trivia.getPuzzle();
      expect(p).toMatchObject({ type: 'trivia', source: 'opentdb', attribution: ATTRIBUTION });
      expect([...p.options].sort()).toEqual(['1', '100', '200', '300']);
      expect(p.options[p.solution - 1]).toBe('1');
    }
  });

  test('respects the rate limit: no second call within 5.5 s', async () => {
    let clock = 0;
    const fetchQuestions = jest.fn(offline('NETWORK'));
    const trivia = new TriviaService({ fetchQuestions, now: () => clock });
    await expect(trivia.getPuzzle()).rejects.toBeInstanceOf(Error);
    await expect(trivia.getPuzzle()).rejects.toMatchObject({ code: 'NO_RESULTS' });
    expect(fetchQuestions).toHaveBeenCalledTimes(1);
    clock += 6000;
    await expect(trivia.getPuzzle()).rejects.toBeInstanceOf(Error);
    expect(fetchQuestions).toHaveBeenCalledTimes(2);
  });

  test('if a refresh fails, the old questions keep being used', async () => {
    let clock = 0;
    let fail = false;
    const fetchQuestions = jest.fn(async () => {
      if (fail) throw new TriviaApiError('down', 'TIMEOUT');
      return { questions: parseTriviaResponse(apiResponse(2)), latencyMs: 9 };
    });
    const trivia = new TriviaService({ fetchQuestions, now: () => clock, ttlMs: 1000 });
    await trivia.getPuzzle();
    fail = true;
    clock += 10_000; // cache is stale now
    await expect(trivia.getPuzzle()).resolves.toMatchObject({ type: 'trivia' });
    expect(trivia.status.error).toBe('TIMEOUT');
  });
});

describe('PuzzleService: Banana API first, Open Trivia DB as backup', () => {
  const banana = async () => ({ image: 'data:image/png;base64,AAAA', solution: 4, source: 'banana', latencyMs: 80 });
  const backup = (overrides = {}) => ({ getPuzzle: jest.fn(async () => ({ type: 'trivia', question: 'Q?', options: ['a', 'b', 'c', 'd'], solution: 2, source: 'opentdb' })), status: { source: 'opentdb' }, ...overrides });

  test('the Banana API is used whenever it works (the backup is never called)', async () => {
    const trivia = backup();
    const service = new PuzzleService({ fetchPuzzle: banana, backup: trivia, logger: silent });
    expect(await service.getPuzzle()).toMatchObject({ type: 'banana', source: 'banana' });
    expect(trivia.getPuzzle).not.toHaveBeenCalled();
  });

  test('a Banana outage switches to the backup and records the Banana error', async () => {
    const service = new PuzzleService({ fetchPuzzle: offline('TIMEOUT'), backup: backup(), logger: silent });
    expect(await service.getPuzzle()).toMatchObject({ type: 'trivia', source: 'opentdb' });
    expect(service.lastStatus).toMatchObject({ source: 'banana', error: 'TIMEOUT' });
    expect(service.backupStatus).toEqual({ source: 'opentdb' });
  });

  test('circuit breaker: for 30 s the backup is used directly, then Banana is tried again', async () => {
    let clock = 0;
    const fetchPuzzle = jest.fn(offline('TIMEOUT'));
    const service = new PuzzleService({ fetchPuzzle, backup: backup(), logger: silent, now: () => clock });
    await service.getPuzzle();
    await service.getPuzzle();
    expect(fetchPuzzle).toHaveBeenCalledTimes(1); // no second 4-second wait
    clock += 31_000;
    fetchPuzzle.mockImplementation(banana);
    expect(await service.getPuzzle()).toMatchObject({ type: 'banana' });
    expect(fetchPuzzle).toHaveBeenCalledTimes(2);
  });

  test('both sources down: a clear 503, and the next Retry tries Banana first again', async () => {
    const fetchPuzzle = jest.fn(offline('NETWORK'));
    const trivia = backup({ getPuzzle: jest.fn(offline('RATE_LIMITED')) });
    const service = new PuzzleService({ fetchPuzzle, backup: trivia, logger: silent });
    await expect(service.getPuzzle()).rejects.toMatchObject({
      status: 503, code: 'PUZZLE_API_UNAVAILABLE', message: expect.stringMatching(/backup puzzle service are both unavailable/),
    });
    await expect(service.getPuzzle()).rejects.toMatchObject({ status: 503 });
    expect(fetchPuzzle).toHaveBeenCalledTimes(2);
  });

  test('without a backup the behaviour is unchanged: 503 with Retry', async () => {
    const service = new PuzzleService({ fetchPuzzle: offline('TIMEOUT'), logger: silent });
    await expect(service.getPuzzle()).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/^The Banana puzzle service is unavailable/) });
  });
});

describe('A level served from the backup', () => {
  function setup() {
    const trivia = new TriviaService({ fetchQuestions: async () => ({ questions: parseTriviaResponse(apiResponse(12)), latencyMs: 40 }) });
    const puzzles = new PuzzleService({ fetchPuzzle: offline('TIMEOUT'), backup: trivia, logger: silent });
    const service = new ChallengeService({ puzzleProvider: puzzles, idGenerator: () => 't1', prefetch: false });
    service.createArena({ kind: 'level', wave: 1 });
    return service;
  }

  test('the question shows text and 4 options - never the solution', async () => {
    const service = setup();
    const q = await service.getQuestion('t1');
    expect(q).toMatchObject({ type: 'trivia', image: null, source: 'opentdb', attribution: ATTRIBUTION });
    expect(q.options).toHaveLength(4);
    expect(q.question).toMatch(/^What is \d+ \+ 1\?/);
    expect(JSON.stringify(q)).not.toMatch(/"solution"|"correctAnswer"|"correct_answer"/);
    expect(Object.keys(q)).not.toContain('solution');
  });

  test('the answer is the option number (1-4) and is checked on the server', async () => {
    const service = setup();
    const q = await service.getQuestion('t1');
    const right = Number(q.question.match(/What is (\d+)/)[1]) + 1;
    const option = q.options.indexOf(String(right)) + 1;
    expect(service.submitAnswer('t1', { questionIndex: 0, answer: option })).toMatchObject({ correct: true, correctAnswer: option });
  });

  test('the hint rules out one wrong option', async () => {
    const service = setup();
    const q = await service.getQuestion('t1');
    const right = q.options.indexOf(String(Number(q.question.match(/What is (\d+)/)[1]) + 1)) + 1;
    const { hint } = service.useHint('t1');
    const ruledOut = Number(hint.match(/^It is not option ([1-4])\.$/)[1]);
    expect(ruledOut).not.toBe(right);
  });

  test('questions do not repeat within a level', async () => {
    const service = setup();
    const seen = new Set();
    for (let i = 0; i < 10; i += 1) {
      const q = await service.getQuestion('t1');
      seen.add(q.question);
      service.submitAnswer('t1', { questionIndex: i, answer: 1 });
      if (service.publicArena(service.getArena('t1')).completed) break;
    }
    expect(seen.size).toBe(service.publicArena(service.getArena('t1')).answered);
  });
});
