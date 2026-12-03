/**
 * @jest-environment jsdom
 */
// UI tests for the Banana puzzle screen - the main screen of the game - in a
// simulated browser using the REAL public/index.html. The server API is
// mocked with the real ChallengeService and rules behind it.
import fs from 'fs';
import path from 'path';
import { PuzzleScreen, describeReward } from '../../public/js/ui/PuzzleScreen.js';
import { EventBus } from '../../public/js/game/EventBus.js';
const { ChallengeService } = require('../../src/services/challengeService');
const { PuzzleUnavailableError } = require('../../src/services/puzzleService');
const { describeChallenge } = require('../../src/services/arenaRules');

const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
const SOLUTIONS = [4, 6, 1];
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };

function mockApi({ apiDown = false, backup = false } = {}) {
  let i = 0;
  const state = { apiDown };
  const service = new ChallengeService({
    prefetch: false,
    puzzleProvider: { getPuzzle: async () => {
      if (state.apiDown) throw new PuzzleUnavailableError({ code: 'TIMEOUT' });
      const n = i;
      i += 1;
      if (backup) {
        // What PuzzleService returns while the Banana API is down.
        return { type: 'trivia', question: `Which number is ${n}?`, options: [String(n), 'x', 'y', 'z'], solution: 1,
          source: 'opentdb', latencyMs: 70, attribution: { text: 'Question from the Open Trivia Database, licensed CC BY-SA 4.0', url: 'https://opentdb.com/' } };
      }
      return { image: `data:image/png;base64,iVBORw0KGgo${n}`, solution: SOLUTIONS[n % 3], source: 'banana', latencyMs: 300 };
    } },
  });
  const calls = [];
  const api = jest.fn(async (p, { method = 'GET', body } = {}) => {
    calls.push(`${method} ${p}`);
    const url = new URL(p, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[2] === 'rules') {
      return describeChallenge(url.searchParams.get('kind'), Number(url.searchParams.get('wave')), url.searchParams.get('difficulty'));
    }
    if (parts.length === 2) return service.createArena(body);
    const [, , id, action] = parts;
    if (action === 'question') return service.getQuestion(id);
    if (action === 'answer') return service.submitAnswer(id, body);
    if (action === 'claim') return service.claimRewards(id);
    if (action === 'hint') return service.useHint(id);
    throw new Error(`unexpected ${p}`);
  });
  return { api, calls, state };
}

function setup(options, feedbackMs = { correct: 0, wrong: 0 }) {
  document.documentElement.innerHTML = html.replace(/<script[\s\S]*?<\/script>/g, '');
  const bus = new EventBus();
  const engine = {
    bus,
    onPuzzleAnswer: jest.fn(() => true),
    applyArenaRewards: jest.fn(() => true),
    finishArena: jest.fn(() => true),
    quitToMenu: jest.fn(() => true),
  };
  const { api, calls, state } = mockApi(options);
  const root = document.getElementById('screen-arena');
  root.hidden = false;
  new PuzzleScreen({ engine, root, api, getDifficulty: () => 'normal', feedbackMs });
  return { bus, engine, calls, state, body: () => document.querySelector('[data-arena="body"]') };
}

const buttonWith = (text) => [...document.querySelectorAll('#screen-arena button')].find((b) => b.textContent.includes(text));
const click = async (text) => {
  const button = buttonWith(text);
  if (!button) throw new Error(`No button "${text}" in: ${document.querySelector('#screen-arena').textContent}`);
  button.click();
  await flush();
};
const pressDigit = async (d) => { document.querySelector(`[data-digit="${d}"]`).click(); await flush(); };
const solutionFor = (index) => SOLUTIONS[index % 3];

async function openLevel(ctx, wave = 1) {
  ctx.bus.emit('arena:open', { kind: 'level', wave });
  await flush();
  await click('Start the level');
}

// Answers puzzles in order; each entry true = right, false = wrong.
// The screen moves on by itself after the feedback.
async function answer(pattern, startIndex = 0) {
  for (const [k, right] of pattern.entries()) {
    const s = solutionFor(startIndex + k);
    await pressDigit(right ? s : (s + 1) % 10);
    await flush();
  }
}

test('the page shows the puzzle campaign concept and has no old screens', () => {
  expect(html).toMatch(/Banana API puzzle campaign/);
  expect(html).not.toMatch(/upgrade/i);
  expect(html).not.toMatch(/special-offer|SPECIAL PUZZLE/);
  expect(html).toMatch(/data-state="puzzle"/);
});

describe('A puzzle level', () => {
  test('intro: level name, 10 live Banana puzzles, lives, hints and streak abilities', async () => {
    const ctx = setup();
    ctx.bus.emit('arena:open', { kind: 'level', wave: 2 });
    await flush();
    expect(document.querySelector('[data-arena="title"]').textContent).toBe('LEVEL 2 · PILOT');
    expect(ctx.body().querySelector('.reward-preview').textContent).toBe('LEVEL 2 · PILOT · 10 ALIENS · SOLVE 10 BANANA PUZZLES');
    const text = ctx.body().textContent;
    expect(text).toMatch(/live Banana API/);
    expect(text).toMatch(/45 seconds per puzzle/);
    expect(text).toMatch(/2 hints/);
    expect(text).toMatch(/3 lives/);
    expect(text).toMatch(/Destroy at least 8 of them/);
    expect(text).toMatch(/3 in a row = Plasma Shield/);
    expect(ctx.calls[0]).toBe('GET /api/challenges/rules?kind=level&wave=2&difficulty=normal');
  });

  test('each puzzle: the live image, 0-9 buttons, progress, Earth lives, streak and points', async () => {
    const ctx = setup();
    await openLevel(ctx);
    const img = ctx.body().querySelector('img.arena-puzzle');
    expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,iVBORw0KGgo0$/);
    expect(ctx.body().querySelectorAll('[data-digit]')).toHaveLength(10);
    const status = ctx.body().querySelector('.arena-progress').textContent;
    expect(status).toMatch(/PUZZLE 1 OF 5/); // level 1: five aliens
    expect(status).toMatch(/Earth ♥♥♥/);
    expect(status).toMatch(/Live Banana API · 300 ms/);
  });

  test('a correct answer tells the engine (cannon fires) and moves to the next puzzle by itself', async () => {
    const ctx = setup();
    await openLevel(ctx);
    await pressDigit(solutionFor(0));
    expect(ctx.engine.onPuzzleAnswer).toHaveBeenCalledWith(expect.objectContaining({ correct: true, livesLeft: 3 }));
    await flush();
    expect(ctx.body().querySelector('.arena-progress').textContent).toMatch(/PUZZLE 2 OF 5/);
  });

  test('a wrong answer shows the solution and costs one of Earth\'s lives', async () => {
    const ctx = setup();
    await openLevel(ctx);
    await pressDigit((solutionFor(0) + 1) % 10);
    expect(ctx.engine.onPuzzleAnswer).toHaveBeenCalledWith(expect.objectContaining({ correct: false, livesLeft: 2, correctAnswer: 4 }));
    await flush();
    expect(ctx.body().querySelector('.arena-progress').textContent).toMatch(/Earth ♥♥♡/);
  });

  test('number keys 0-9 also answer', async () => {
    const ctx = setup();
    await openLevel(ctx);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: String(solutionFor(0)) }));
    await flush();
    expect(ctx.engine.onPuzzleAnswer).toHaveBeenCalledWith(expect.objectContaining({ correct: true }));
  });

  test('double clicks send only one answer', async () => {
    const ctx = setup();
    await openLevel(ctx);
    const button = document.querySelector(`[data-digit="${solutionFor(0)}"]`);
    button.click();
    button.click();
    await flush();
    expect(ctx.calls.filter((c) => c.startsWith('POST') && c.endsWith('/answer'))).toHaveLength(1);
  });

  test('hint: an honest hint without the answer, counted against the level', async () => {
    const ctx = setup();
    await openLevel(ctx);
    await click('Hint (3 left)');
    expect(ctx.body().querySelector('.arena-hint').textContent).toBe('Hint: The answer is an even number between 0 and 4. · 2 left');
    expect(buttonWith('Hint').disabled).toBe(true);
  });

  test('level 1 intro: 5 aliens, destroy at least 3 to pass', async () => {
    const ctx = setup();
    ctx.bus.emit('arena:open', { kind: 'level', wave: 1 });
    await flush();
    expect(ctx.body().querySelector('.reward-preview').textContent).toBe('LEVEL 1 · CADET · 5 ALIENS · SOLVE 5 BANANA PUZZLES');
    expect(ctx.body().textContent).toMatch(/5 aliens, one per puzzle\. Destroy at least 3 of them/);
  });

  test('level 1: 3 of 5 correct clears the level with 1 star', async () => {
    const ctx = setup();
    await openLevel(ctx);
    await answer([true, false, true, false, true]);
    await flush();
    expect(ctx.engine.applyArenaRewards).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ passed: true, stars: 1, correct: 3, total: 5 }));
    expect(ctx.body().textContent).toMatch(/LEVEL 1 CLEARED ★☆☆/);
  });

  test('10/10: the level is cleared with 3 stars, streak abilities and points; continue starts the bonus round', async () => {
    const ctx = setup();
    await openLevel(ctx, 2);
    await answer(Array(10).fill(true));
    await flush();
    expect(ctx.engine.applyArenaRewards).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      passed: true, stars: 3, correct: 10, bestStreak: 10,
    }));
    const text = ctx.body().textContent;
    expect(text).toMatch(/LEVEL 2 CLEARED ★★★/);
    expect(text).toMatch(/10 \/ 10/);
    expect(text).toMatch(/VOID STORM ready for the bonus rounds \(key 5\)/);
    await click('Start the bonus round');
    expect(ctx.engine.finishArena).toHaveBeenCalledTimes(1);
  });

  test('three wrong answers: Earth\'s shield has fallen', async () => {
    const ctx = setup();
    await openLevel(ctx);
    await answer([false, true, false, false]);
    await flush();
    expect(ctx.body().textContent).toMatch(/EARTH'S SHIELD HAS FALLEN/);
    expect(ctx.engine.applyArenaRewards).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ passed: false }));
    await click('See final score');
    expect(ctx.engine.finishArena).toHaveBeenCalledTimes(1);
  });

  test('Banana API down: Retry or Quit to menu - nothing is fabricated', async () => {
    const ctx = setup({ apiDown: true });
    await openLevel(ctx);
    expect(ctx.body().textContent).toMatch(/Banana puzzle service is unavailable/);
    expect(ctx.body().querySelector('img')).toBeNull();
    ctx.state.apiDown = false;
    await click('Retry');
    expect(ctx.body().querySelector('img.arena-puzzle')).not.toBeNull();
    ctx.state.apiDown = true;
    const other = setup({ apiDown: true });
    await openLevel(other);
    await click('Quit to menu');
    expect(other.engine.quitToMenu).toHaveBeenCalled();
  });

  test('the Quit button in the panel leaves the game at any time', async () => {
    const ctx = setup();
    await openLevel(ctx);
    document.querySelector('[data-arena="quit"]').click();
    expect(ctx.engine.quitToMenu).toHaveBeenCalled();
  });
});

describe('Backup question while the Banana API is down', () => {
  test('shows the Open Trivia DB question, 4 options, a clear label and the licence credit', async () => {
    const ctx = setup({ backup: true });
    await openLevel(ctx);
    const body = ctx.body();
    expect(body.querySelector('img')).toBeNull();
    expect(body.querySelector('.trivia-question').textContent).toBe('Which number is 0?');
    expect([...body.querySelectorAll('.trivia-option')].map((b) => b.textContent)).toEqual(['1 0', '2 x', '3 y', '4 z']);
    expect(body.querySelector('.badge.backup').textContent).toBe('Backup: Open Trivia DB · 70 ms');
    expect(body.textContent).toMatch(/Banana API is unavailable right now/);
    expect(body.querySelector('.trivia-credit').textContent).toMatch(/Open Trivia Database, licensed CC BY-SA 4.0/);
    expect(body.querySelector('.trivia-credit a').getAttribute('href')).toBe('https://opentdb.com/');
  });

  test('keys 1-4 answer; other number keys are ignored', async () => {
    const ctx = setup({ backup: true });
    await openLevel(ctx);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '7' }));
    await flush();
    expect(ctx.engine.onPuzzleAnswer).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }));
    await flush();
    expect(ctx.engine.onPuzzleAnswer).toHaveBeenCalledWith(expect.objectContaining({ correct: true }));
  });

  test('a wrong answer names the right option', async () => {
    // Feedback stays on screen (no automatic advance) so it can be read.
    const ctx = setup({ backup: true }, { correct: 60000, wrong: 60000 });
    await openLevel(ctx);
    await pressDigit(3);
    expect(ctx.engine.onPuzzleAnswer).toHaveBeenCalledWith(expect.objectContaining({ correct: false, correctAnswer: 1 }));
    expect(ctx.body().textContent).toMatch(/The answer was option 1 \(0\)/);
    await click('Next puzzle'); // also cancels the automatic advance
  });
});

describe('The Mothership', () => {
  test('ten correct answers break its shield layers; claim victory', async () => {
    const ctx = setup();
    ctx.bus.emit('arena:open', { kind: 'boss', wave: 5 });
    await flush();
    expect(document.querySelector('[data-arena="title"]').textContent).toBe('THE MOTHERSHIP');
    expect(ctx.body().textContent).toMatch(/No hints/);
    await click('Face the Mothership');
    expect(ctx.body().querySelector('.arena-progress').textContent).toMatch(/SHIELD LAYERS 10\/10/);
    expect(buttonWith('Hint')).toBeUndefined();
    await answer(Array(10).fill(true));
    await flush();
    expect(ctx.body().textContent).toMatch(/MOTHERSHIP DESTROYED/);
    await click('Claim victory');
    expect(ctx.engine.finishArena).toHaveBeenCalled();
  });
});

test('describeReward lists points, bonus, abilities, energy and achievements', () => {
  expect(describeReward({
    kind: 'level', puzzlePoints: 3200, clearBonus: 1000, energy: 90,
    abilities: [{ id: 'plasmaShield', slot: 1 }], achievements: ['legendary_defender'],
  })).toEqual([
    '+3,200 puzzle points',
    '+1,000 level clear bonus',
    'Plasma Shield ready for the bonus rounds (key 1)',
    '+90 Knowledge Energy',
    'Achievement: Legendary Defender',
  ]);
  expect(describeReward({})).toEqual(['No points this time']);
});
