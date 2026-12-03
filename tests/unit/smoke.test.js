import { GameEngine } from '../../public/js/game/GameEngine.js';
import { GameState } from '../../public/js/game/GameStateManager.js';
const { ChallengeService } = require('../../src/services/challengeService');

// A stand-in 2D canvas context: every drawing method is a no-op, every
// property can be set. Lets render() run in Node to catch runtime errors in
// drawing code (typos, undefined fields) that unit tests would otherwise miss.
function stubCanvas() {
  const ctx = new Proxy({}, {
    get: (target, prop) => (prop in target ? target[prop] : () => ({ addColorStop() {} })),
    set: (target, prop, value) => { target[prop] = value; return true; },
  });
  return { getContext: () => ctx };
}

// Plays a whole game headlessly through the REAL engine and the REAL
// server-side ChallengeService (only the Banana API itself is mocked).
// `answer(kind, index)` decides whether each puzzle is answered correctly.
// In bonus rounds the ship chases the nearest alien, firing constantly, and
// optionally uses its abilities.
async function playFullGame({ difficulty = 'normal', answer, useAbilities = false }) {
  let n = 0;
  const service = new ChallengeService({
    puzzleProvider: { getPuzzle: async () => { n += 1; return { image: `IMG${n}`, solution: n % 10, source: 'banana', latencyMs: 1 }; } },
    prefetch: false,
  });
  const held = new Set(['fire']);
  const input = { isDown: (a) => held.has(a), on: () => {}, releaseAll: () => {} };
  const engine = new GameEngine({ canvas: stubCanvas(), input });
  const log = { stages: [], states: [], abilityUses: 0, bonusKills: [] };
  engine.bus.on('arena:open', ({ kind, wave }) => log.stages.push(`${kind}:${wave}`));
  engine.bus.on('bonus:start', ({ level }) => log.stages.push(`bonus:${level}`));
  engine.bus.on('bonus:end', ({ kills }) => log.bonusKills.push(kills));
  engine.bus.on('state:change', ({ to }) => log.states.push(to));
  engine.bus.on('ability:activated', () => { log.abilityUses += 1; });

  engine.startGame(difficulty);
  const dt = 1 / 60;
  let ids = 0;
  for (let frame = 0; frame < 20 * 60 * 60; frame += 1) {
    if (engine.state.is(GameState.VICTORY) || engine.state.is(GameState.GAME_OVER)) break;
    if (engine.state.is(GameState.PUZZLE)) {
      // What the puzzle screen does, against the real server rules.
      const { kind, wave } = engine.arena;
      const { arenaId } = service.createArena({ kind, wave, difficulty });
      for (let i = 0; ; i += 1) {
        const q = await service.getQuestion(arenaId);
        const solution = Number(q.image.slice(3)) % 10;
        const result = service.submitAnswer(arenaId, { questionIndex: i, answer: answer(kind, wave, i) ? solution : (solution + 1) % 10 });
        engine.onPuzzleAnswer(result);
        engine.update(dt);
        engine.render();
        if (result.completed) break;
      }
      ids += 1;
      expect(engine.applyArenaRewards(arenaId, service.claimRewards(arenaId))).toBe(true);
      engine.render();
      expect(engine.finishArena()).toBe(true);
      continue;
    }
    held.delete('left');
    held.delete('right');
    const dx = (e) => Math.abs(e.x - engine.player.x);
    const target = engine.enemies.filter((e) => e.y > 0).reduce((best, e) => (!best || dx(e) < dx(best) ? e : best), null);
    if (target && Math.abs(target.x - engine.player.x) > 8) held.add(target.x < engine.player.x ? 'left' : 'right');
    if (useAbilities && engine.bonus && frame % 120 === 0) engine.activateAbility(1 + ((frame / 120) % 5));
    engine.update(dt);
    engine.render();
  }
  return { engine, log, challenges: ids };
}

const always = () => true;

test.each(['easy', 'normal', 'hard'])('%s: perfect answers win the campaign: 5 levels, 5 bonus rounds, the Mothership', async (difficulty) => {
  const { engine, log } = await playFullGame({ difficulty, answer: always });
  expect(engine.state.state).toBe(GameState.VICTORY);
  expect(log.stages).toEqual(['level:1', 'bonus:1', 'level:2', 'bonus:2', 'level:3', 'bonus:3', 'level:4', 'bonus:4', 'level:5', 'bonus:5', 'boss:5']);
  // Level 1 has 5 puzzles, levels 2-5 have 10, the Mothership 10: 55 in all.
  expect(engine.stats).toMatchObject({ arenaCorrect: 55, arenaQuestions: 55, wavesCleared: 5, bossDefeated: true, bestStreak: 10 });
  expect(engine.stats.levelStars).toEqual([3, 3, 3, 3, 3]);
  // A 10-answer streak unlocks every ability.
  expect([...engine.abilities.slots.values()].sort()).toEqual(['empShockwave', 'hyperBlaster', 'plasmaShield', 'tripleBeam', 'voidStorm']);
  // The puzzles are worth far more than the shooting.
  const puzzlePoints = engine.score - engine.stats.energyBonus;
  expect(puzzlePoints).toBeGreaterThan(50000);
});

test('the minimum pass (3/5 in level 1, 8/10 later) still wins; the bonus rounds are never needed', async () => {
  const { engine } = await playFullGame({ answer: (kind, wave, i) => (kind === 'boss' ? i >= 2 : i < (wave === 1 ? 3 : 8)) });
  expect(engine.state.state).toBe(GameState.VICTORY);
  expect(engine.stats.levelStars).toEqual([1, 1, 1, 1, 1]);
});

test('three wrong answers in level 1 end the game straight away', async () => {
  const { engine, log } = await playFullGame({ answer: () => false });
  expect(engine.state.state).toBe(GameState.GAME_OVER);
  expect(log.stages).toEqual(['level:1']);
  expect(engine.stats).toMatchObject({ arenaCorrect: 0, arenaQuestions: 3, wavesCleared: 0 });
  // There is no other way out of a puzzle level than its result.
  expect(log.states).toEqual(['waveTransition', 'puzzle', 'gameOver']);
});

test('abilities are used in the bonus rounds and the game still ends in victory', async () => {
  const { engine, log } = await playFullGame({ difficulty: 'hard', answer: always, useAbilities: true });
  expect(engine.state.state).toBe(GameState.VICTORY);
  expect(log.abilityUses).toBeGreaterThan(5);
  expect(log.bonusKills.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
});
