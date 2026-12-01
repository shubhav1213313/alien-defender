import { GameEngine, TOTAL_LEVELS } from '../../public/js/game/GameEngine.js';
import { GameState } from '../../public/js/game/GameStateManager.js';
import { skipBanner, finishPuzzle, levelReward, bossReward } from '../helpers/engineHelpers.js';

function fakeInput() {
  const held = new Set();
  const listeners = {};
  return {
    held,
    isDown: (a) => held.has(a),
    on: (a, cb) => { (listeners[a] ||= []).push(cb); },
    press: (a) => (listeners[a] || []).forEach((cb) => cb()),
    releaseAll: () => held.clear(),
  };
}

const endBonusRound = (engine) => {
  for (let t = 0; t < 40 && engine.bonus; t += 0.1) engine.update(0.1);
};

function newGame() {
  const input = fakeInput();
  const engine = new GameEngine({ input });
  const log = [];
  engine.bus.on('arena:open', ({ kind, wave }) => log.push(`${kind}:${wave}`));
  engine.bus.on('bonus:start', ({ level }) => log.push(`bonus:${level}`));
  engine.startGame('normal');
  skipBanner(engine);
  return { engine, input, log };
}

describe('Campaign flow: Banana puzzles first, shooting second', () => {
  test('levels 1-5 each followed by a bonus round, then the Mothership puzzle battle, then victory', () => {
    const { engine, log } = newGame();
    const victory = jest.fn();
    engine.bus.on('game:victory', victory);
    for (let level = 1; level <= TOTAL_LEVELS; level += 1) {
      expect(engine.state.state).toBe(GameState.PUZZLE);
      finishPuzzle(engine, levelReward(level));
      skipBanner(engine);
      expect(engine.state.state).toBe(GameState.PLAYING);
      endBonusRound(engine);
      skipBanner(engine);
    }
    expect(engine.arena).toEqual({ kind: 'boss', wave: 5 });
    expect(engine.scene.layers).toBe(10);
    finishPuzzle(engine, bossReward());
    expect(engine.state.state).toBe(GameState.VICTORY);
    expect(log).toEqual(['level:1', 'bonus:1', 'level:2', 'bonus:2', 'level:3', 'bonus:3', 'level:4', 'bonus:4', 'level:5', 'bonus:5', 'boss:5']);
    expect(victory).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'victory', wave: 5, wavesCleared: 5, bossDefeated: true, arenaCorrect: 60, arenaQuestions: 60, stars: 15,
    }));
  });

  test('running out of lives in level 3 ends the game - no bonus round', () => {
    const { engine, log } = newGame();
    const over = jest.fn();
    engine.bus.on('game:over', over);
    for (let level = 1; level <= 2; level += 1) {
      finishPuzzle(engine, levelReward(level, { correct: 8, wrong: 2, stars: 1, livesLeft: 1 }));
      skipBanner(engine);
      endBonusRound(engine);
      skipBanner(engine);
    }
    finishPuzzle(engine, levelReward(3, { passed: false, correct: 5, wrong: 3, total: 8, stars: 0, livesLeft: 0 }));
    expect(engine.state.state).toBe(GameState.GAME_OVER);
    expect(log.at(-1)).toBe('level:3');
    expect(over).toHaveBeenCalledWith(expect.objectContaining({ reason: 'earthFallen', wave: 3, wavesCleared: 2, levelStars: [1, 1] }));
  });

  test('losing the Mothership battle ends the game', () => {
    const { engine } = newGame();
    for (let level = 1; level <= TOTAL_LEVELS; level += 1) {
      finishPuzzle(engine, levelReward(level));
      skipBanner(engine);
      endBonusRound(engine);
      skipBanner(engine);
    }
    finishPuzzle(engine, bossReward({ passed: false, correct: 6, wrong: 3, livesLeft: 0 }));
    expect(engine.state.state).toBe(GameState.GAME_OVER);
    expect(engine.stats.bossDefeated).toBe(false);
  });

  test('puzzle points dominate: the server-calculated points become the score', () => {
    const { engine } = newGame();
    finishPuzzle(engine, levelReward(1, { scoreBonus: 4321 }));
    expect(engine.score).toBe(4321);
  });

  test('every level starts with Earth at 3 lives again', () => {
    const { engine } = newGame();
    engine.onPuzzleAnswer({ correct: false, livesLeft: 2 });
    engine.onPuzzleAnswer({ correct: false, livesLeft: 1 });
    finishPuzzle(engine, levelReward(1, { correct: 8, wrong: 2, stars: 1, livesLeft: 1 }));
    skipBanner(engine);
    endBonusRound(engine);
    skipBanner(engine);
    expect(engine.earth.lives).toBe(3);
    expect(engine.scene.aliensLeft).toBe(10);
  });

  test('pausing during a banner resumes back into the banner', () => {
    const { engine, input } = newGame();
    finishPuzzle(engine, levelReward(1));
    input.press('pause');
    expect(engine.state.state).toBe(GameState.PAUSED);
    input.press('pause');
    expect(engine.state.state).toBe(GameState.WAVE_TRANSITION);
    skipBanner(engine);
    expect(engine.bonus).not.toBeNull();
  });

  test('leftover Knowledge Energy turns into points after victory', () => {
    const { engine } = newGame();
    for (let level = 1; level <= TOTAL_LEVELS; level += 1) {
      finishPuzzle(engine, levelReward(level));
      skipBanner(engine);
      endBonusRound(engine);
      skipBanner(engine);
    }
    expect(engine.abilities.energy).toBe(100);
    finishPuzzle(engine, bossReward({ energy: 0 }));
    expect(engine.stats.energyBonus).toBe(1000);
  });
});
