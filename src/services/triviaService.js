// BACKUP puzzle source: the Open Trivia Database (https://opentdb.com).
// It is used ONLY while the Banana API is unavailable, and every question is
// clearly labelled as coming from Open Trivia DB.
//
// Verified behaviour (2026-12-02):
//   GET https://opentdb.com/api.php?amount=50&category=19&type=multiple&encode=url3986
//   -> { response_code: 0, results: [{ question, correct_answer, incorrect_answers: [3] }, ...] }
//   - category 19 = "Science: Mathematics" (80 questions in total)
//   - encode=url3986 returns every text field URL-encoded, so we decode it
//     with decodeURIComponent instead of dealing with HTML entities
//   - response_code: 0 ok, 1 not enough questions, 2 invalid parameter,
//     5 rate limited (one request per 5 seconds per IP)
//   - No API key needed. Licence: CC BY-SA 4.0 - attribution is shown with
//     every question (see ATTRIBUTION).
//
// Design: one batch call fills an in-memory cache that serves every player
// (single-flight, at most one call per 5.5 s, refreshed hourly). If a
// refresh fails, the old cache keeps being used.
const TRIVIA_URL = 'https://opentdb.com/api.php?amount=50&category=19&type=multiple&encode=url3986';
const ATTRIBUTION = Object.freeze({
  text: 'Question from the Open Trivia Database, licensed CC BY-SA 4.0',
  url: 'https://opentdb.com/',
});

class TriviaApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'TriviaApiError';
    this.code = code; // TIMEOUT | NETWORK | HTTP_ERROR | INVALID_RESPONSE | RATE_LIMITED | NO_RESULTS
  }
}

const decode = (value) => {
  try {
    return decodeURIComponent(value).trim();
  } catch {
    throw new TriviaApiError('Open Trivia DB returned badly encoded text', 'INVALID_RESPONSE');
  }
};

// Validates the raw response text and returns well-formed questions only.
function parseTriviaResponse(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new TriviaApiError('Open Trivia DB returned invalid JSON', 'INVALID_RESPONSE');
  }
  if (!data || typeof data.response_code !== 'number') throw new TriviaApiError('Open Trivia DB response has no response_code', 'INVALID_RESPONSE');
  if (data.response_code === 5) throw new TriviaApiError('Open Trivia DB rate limit reached', 'RATE_LIMITED');
  if (data.response_code === 1) throw new TriviaApiError('Open Trivia DB has no questions for this request', 'NO_RESULTS');
  if (data.response_code !== 0 || !Array.isArray(data.results)) {
    throw new TriviaApiError(`Open Trivia DB answered with response_code ${data.response_code}`, 'INVALID_RESPONSE');
  }
  const questions = data.results
    .filter((r) => r && typeof r.question === 'string' && typeof r.correct_answer === 'string'
      && Array.isArray(r.incorrect_answers) && r.incorrect_answers.length === 3
      && r.incorrect_answers.every((a) => typeof a === 'string'))
    .map((r) => ({ question: decode(r.question), correct: decode(r.correct_answer), incorrect: r.incorrect_answers.map(decode) }));
  if (questions.length === 0) throw new TriviaApiError('Open Trivia DB returned no usable questions', 'NO_RESULTS');
  return questions;
}

// One batch request, aborted after timeoutMs. Measures real latency.
async function fetchTriviaQuestions({ fetchImpl = fetch, timeoutMs = 4000, url = TRIVIA_URL } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  let text;
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new TriviaApiError(`Open Trivia DB responded with HTTP ${response.status}`, 'HTTP_ERROR');
    text = await response.text();
  } catch (err) {
    if (err instanceof TriviaApiError) throw err;
    if (err.name === 'AbortError') throw new TriviaApiError(`Open Trivia DB timed out after ${timeoutMs}ms`, 'TIMEOUT');
    throw new TriviaApiError(`Open Trivia DB network error: ${err.message}`, 'NETWORK');
  } finally {
    clearTimeout(timer);
  }
  return { questions: parseTriviaResponse(text), latencyMs: Date.now() - started };
}

class TriviaService {
  constructor({
    fetchQuestions = fetchTriviaQuestions, timeoutMs = 4000, ttlMs = 60 * 60 * 1000, minIntervalMs = 5500,
    now = () => Date.now(), rng = Math.random,
  } = {}) {
    this.fetchQuestions = fetchQuestions;
    this.timeoutMs = timeoutMs;
    this.ttlMs = ttlMs;
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.rng = rng;
    this.cache = [];
    this.fetchedAt = null;
    this.lastAttemptAt = null;
    this.inFlight = null;
    this.status = { source: null, latencyMs: null, error: null, at: null };
  }

  get cacheFresh() {
    return this.cache.length > 0 && this.now() - this.fetchedAt < this.ttlMs;
  }

  // Fills the cache when it is empty or stale (single-flight, rate-limit aware).
  async refresh() {
    if (this.inFlight) return this.inFlight;
    if (this.lastAttemptAt !== null && this.now() - this.lastAttemptAt < this.minIntervalMs) return undefined;
    this.lastAttemptAt = this.now();
    this.inFlight = (async () => {
      try {
        const { questions, latencyMs } = await this.fetchQuestions({ timeoutMs: this.timeoutMs });
        this.cache = questions;
        this.fetchedAt = this.now();
        this.status = { source: 'opentdb', latencyMs, error: null, at: new Date(this.now()).toISOString() };
      } catch (err) {
        this.status = { source: 'opentdb', latencyMs: null, error: err.code || 'UNKNOWN', at: new Date(this.now()).toISOString() };
        if (this.cache.length === 0) throw err;
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  // Fisher-Yates shuffle (returns a new array).
  shuffle(items) {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  // A puzzle in the same shape as a Banana puzzle, plus the question text
  // and four options. The solution is the option number (1-4) and, like the
  // Banana solution, never leaves the server before the player answers.
  async getPuzzle() {
    if (!this.cacheFresh) await this.refresh();
    if (this.cache.length === 0) throw new TriviaApiError('No Open Trivia DB questions available', 'NO_RESULTS');
    // Questions are dealt like a shuffled deck: no repeats until all are used.
    if (!this.deck || this.deck.length === 0 || this.deckSource !== this.cache) {
      this.deck = this.shuffle(this.cache.map((_, i) => i));
      this.deckSource = this.cache;
    }
    const item = this.cache[this.deck.pop()];
    const options = this.shuffle([item.correct, ...item.incorrect]);
    return {
      type: 'trivia',
      question: item.question,
      options,
      solution: options.indexOf(item.correct) + 1,
      source: 'opentdb',
      latencyMs: this.status.latencyMs,
      attribution: ATTRIBUTION,
    };
  }
}

module.exports = { TRIVIA_URL, ATTRIBUTION, TriviaApiError, TriviaService, parseTriviaResponse, fetchTriviaQuestions };
