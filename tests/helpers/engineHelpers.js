// Helpers that drive the GameEngine through its real flow in unit tests:
// banner -> Banana puzzle level -> server result -> bonus round.
import { GameState } from '../../public/js/game/GameStateManager.js';

let nextArenaId = 1;

// A server-style level result (see src/services/arenaRules.js).
export function levelReward(level, overrides = {}) {
  return {
    kind: 'level', wave: level, name: 'Test', difficulty: 'normal', correct: 10, wrong: 0, total: 10, livesLeft: 3,
    passed: true, stars: 3, bestStreak: 10, puzzlePoints: 1000, clearBonus: 500 * level, scoreBonus: 1000 + 500 * level,
    energy: 100, abilities: [], achievements: [], ...overrides,
  };
}

export function bossReward(overrides = {}) {
  return {
    kind: 'boss', wave: 5, name: 'Mothership', difficulty: 'normal', correct: 10, wrong: 0, total: 10, livesLeft: 3,
    passed: true, stars: 0, bestStreak: 10, puzzlePoints: 6000, clearBonus: 5000, scoreBonus: 11000,
    energy: 100, abilities: [], achievements: [], ...overrides,
  };
}

// Lets the current banner run out.
export function skipBanner(engine) {
  for (let i = 0; i < 60 && engine.state.is(GameState.WAVE_TRANSITION); i += 1) engine.update(0.05);
}

// Finishes the open puzzle challenge with the given server result.
export function finishPuzzle(engine, reward) {
  engine.applyArenaRewards(`arena-${nextArenaId++}`, reward);
  return engine.finishArena();
}

// From the menu straight into the first bonus round (level 1 passed).
export function startBonusRound(engine, { difficulty = 'normal', reward = levelReward(1) } = {}) {
  engine.startGame(difficulty);
  skipBanner(engine); // LEVEL 1 banner -> puzzle
  finishPuzzle(engine, reward);
  skipBanner(engine); // BONUS ROUND banner -> combat
  return engine;
}
