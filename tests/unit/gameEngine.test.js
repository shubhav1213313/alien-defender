import { GameEngine, BONUS_ROUND, FIRE_COOLDOWN_BY_STARS } from '../../public/js/game/GameEngine.js';
import { GameState } from '../../public/js/game/GameStateManager.js';
import { Projectile } from '../../public/js/game/Projectile.js';
import { skipBanner, startBonusRound, levelReward } from '../helpers/engineHelpers.js';

// A controllable fake input: tests choose which actions are held, and can
// trigger one-shot actions just like a key press would.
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

// The engine runs headless (no canvas) so the simulation can be tested.
function newEngine() {
  const input = fakeInput();
  const engine = new GameEngine({ input });
  return { engine, input };
}

// A bonus round with no scripted aliens, so a test controls every enemy.
function quietBonusRound(options) {
  const { engine, input } = newEngine();
  startBonusRound(engine, options);
  engine.waves.stop();
  return { engine, input };
}

describe('GameEngine: the game starts with a Banana puzzle level', () => {
  test('nothing moves while in the menu', () => {
    const { engine, input } = newEngine();
    input.held.add('right');
    const x = engine.player.x;
    engine.update(0.1);
    expect(engine.player.x).toBe(x);
  });

  test('startGame shows the LEVEL 1 banner, then opens the first puzzle level', () => {
    const { engine } = newEngine();
    const started = jest.fn();
    const opened = jest.fn();
    engine.bus.on('game:start', started);
    engine.bus.on('arena:open', opened);
    expect(engine.startGame()).toBe(true);
    expect(engine.state.state).toBe(GameState.WAVE_TRANSITION);
    expect(engine.banner).toEqual({ title: 'LEVEL 1', subtitle: 'Cadet · 5 Banana puzzles' });
    expect(started).toHaveBeenCalled();
    // A duplicate start (e.g. Enter + button click) is ignored.
    expect(engine.startGame()).toBe(false);
    skipBanner(engine);
    expect(engine.state.state).toBe(GameState.PUZZLE);
    expect(opened).toHaveBeenCalledWith({ kind: 'level', wave: 1, level: 1 });
    expect(engine.startGame()).toBe(false); // Enter during a puzzle does not restart
    expect(engine.enemies).toHaveLength(0); // no combat during puzzles
  });

  test('pause is not possible during a puzzle (the server keeps its time)', () => {
    const { engine, input } = newEngine();
    engine.startGame();
    skipBanner(engine);
    input.press('pause');
    expect(engine.state.state).toBe(GameState.PUZZLE);
  });

  test('each verdict moves Earth\'s lives and the fleet beside the puzzle', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    const answers = [];
    engine.bus.on('quiz:answer', (a) => answers.push(a));
    expect(engine.scene.aliensLeft).toBe(5); // level 1: five aliens on every difficulty
    expect(engine.scene.fleetSize).toBe(5);
    engine.onPuzzleAnswer({ correct: true, livesLeft: 3 });
    expect(engine.scene.aliensLeft).toBe(4); // Earth's cannon destroyed one
    engine.onPuzzleAnswer({ correct: false, livesLeft: 2 });
    expect(engine.earth.lives).toBe(2);
    expect(engine.scene.steps).toBe(1); // the fleet moved closer
    expect(answers).toEqual([{ correct: true, livesLeft: 3 }, { correct: false, livesLeft: 2 }]);
  });

  test('a passed level adds the server\'s points and leads to the bonus round', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    engine.applyArenaRewards('a1', levelReward(1, { scoreBonus: 2500, stars: 2 }));
    expect(engine.applyArenaRewards('a1', levelReward(1))).toBe(false); // once per challenge
    expect(engine.score).toBe(2500);
    engine.finishArena();
    expect(engine.banner.title).toBe('BONUS ROUND');
    skipBanner(engine);
    expect(engine.state.state).toBe(GameState.PLAYING);
    expect(engine.bonus).toMatchObject({ level: 1 });
    expect(engine.player.fireCooldown).toBe(FIRE_COOLDOWN_BY_STARS[2]); // stars = fire power
  });

  test('a failed level (no lives left) ends the game: Earth has fallen', () => {
    const { engine } = newEngine();
    const over = jest.fn();
    engine.bus.on('game:over', over);
    engine.startGame();
    skipBanner(engine);
    engine.applyArenaRewards('a1', levelReward(1, { passed: false, stars: 0, correct: 4, wrong: 3, total: 7, livesLeft: 0 }));
    engine.finishArena();
    expect(engine.state.state).toBe(GameState.GAME_OVER);
    expect(over).toHaveBeenCalledWith(expect.objectContaining({ reason: 'earthFallen', arenaCorrect: 4, arenaQuestions: 7 }));
  });

  test('finishArena does nothing before the server result is applied', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    expect(engine.finishArena()).toBe(false);
    expect(engine.state.state).toBe(GameState.PUZZLE);
  });

  test('quitting from a puzzle goes back to the menu', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    expect(engine.quitToMenu()).toBe(true);
    expect(engine.state.state).toBe(GameState.MENU);
    expect(engine.scene.active).toBe(false);
  });
});

describe('GameEngine: the bonus round (secondary shooter)', () => {
  test('holding fire spawns projectiles that fly up and are removed off-screen', () => {
    const { engine, input } = quietBonusRound();
    input.held.add('fire');
    engine.update(0.016);
    expect(engine.projectiles).toHaveLength(1);
    input.held.delete('fire');
    for (let i = 0; i < 120; i += 1) engine.update(0.016);
    expect(engine.projectiles).toHaveLength(0);
  });

  test('pause key freezes the simulation and resumes it', () => {
    const { engine, input } = quietBonusRound();
    input.press('pause');
    expect(engine.state.state).toBe(GameState.PAUSED);
    input.held.add('left');
    const x = engine.player.x;
    engine.update(0.1);
    expect(engine.player.x).toBe(x);
    input.press('pause');
    input.held.add('left');
    engine.update(0.1);
    expect(engine.player.x).toBeLessThan(x);
  });

  test('enemy bullet hitting the player reduces shield/health and emits player:damaged', () => {
    const { engine } = quietBonusRound();
    const damaged = jest.fn();
    engine.bus.on('player:damaged', damaged);
    const { x, y } = engine.player;
    engine.projectiles.push(new Projectile({ x, y, vy: 0, owner: 'enemy', damage: 40 }));
    engine.update(0.016);
    expect(damaged).toHaveBeenCalled();
    expect(engine.player.shield).toBe(0);
    expect(engine.player.health).toBe(85);
  });

  test('a destroyed ship only ends the bonus round - never the game', () => {
    const { engine } = quietBonusRound();
    const over = jest.fn();
    engine.bus.on('game:over', over);
    engine.damagePlayer(1000);
    expect(over).not.toHaveBeenCalled();
    expect(engine.bonus).toBeNull();
    expect(engine.banner.title).toBe('LEVEL 2');
  });

  test('shooting an enemy to death awards HALF points and emits enemy:destroyed', () => {
    const { engine } = quietBonusRound();
    const before = engine.score;
    const destroyed = jest.fn();
    engine.bus.on('enemy:destroyed', destroyed);
    const scout = engine.spawnEnemy('scout', 300, 200);
    engine.projectiles.push(new Projectile({ x: scout.x, y: scout.y, vy: 0, owner: 'player' }));
    engine.update(0.001);
    expect(scout.alive).toBe(false);
    expect(engine.enemies).toHaveLength(0);
    expect(engine.score - before).toBe(scout.points * BONUS_ROUND.killPointFactor);
    expect(engine.stats.enemiesDestroyed).toBe(1);
    expect(destroyed).toHaveBeenCalledWith(expect.objectContaining({ type: 'scout', points: 100 }));
  });

  test('an enemy ramming the player is destroyed without awarding points', () => {
    const { engine } = quietBonusRound();
    const before = engine.score;
    const { x, y } = engine.player;
    engine.spawnEnemy('kamikaze', x, y);
    engine.update(0.001);
    expect(engine.enemies).toHaveLength(0);
    expect(engine.score).toBe(before);
    expect(engine.player.shield + engine.player.health).toBeLessThan(125);
  });

  test('enemy bullets are added to the world via spawnProjectile', () => {
    const { engine } = quietBonusRound();
    const tank = engine.spawnEnemy('armored', 300, 100);
    for (let t = 0; t < tank.fireInterval + 0.05; t += 1 / 60) engine.update(1 / 60);
    expect(engine.projectiles.filter((p) => p.owner === 'enemy').length).toBe(3);
  });

  test('the round lasts 30 seconds, then the next puzzle level begins', () => {
    const { engine } = newEngine();
    startBonusRound(engine);
    const ended = jest.fn();
    engine.bus.on('bonus:end', ended);
    for (let t = 0; t < BONUS_ROUND.seconds + 1 && engine.bonus; t += 0.05) engine.update(0.05);
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ reason: expect.stringMatching(/time|cleared/) }));
    expect(engine.banner.title).toBe('LEVEL 2');
    skipBanner(engine);
    expect(engine.state.state).toBe(GameState.PUZZLE);
    expect(engine.arena).toEqual({ kind: 'level', wave: 2 });
  });

  test('abilities only work in the bonus round', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    engine.abilities.unlock('plasmaShield');
    engine.abilities.addEnergy(100);
    expect(engine.activateAbility(1)).toEqual({ ok: false, reason: 'inactive' });
  });

  test('restart after game over gives a fresh game', () => {
    const { engine } = newEngine();
    engine.startGame();
    skipBanner(engine);
    engine.applyArenaRewards('x', levelReward(1, { passed: false, scoreBonus: 300 }));
    engine.finishArena();
    expect(engine.startGame()).toBe(true);
    expect(engine.score).toBe(0);
    expect(engine.level).toBe(1);
    expect(engine.earth.lives).toBe(3);
    expect(engine.player.health).toBe(engine.player.maxHealth);
    expect(engine.projectiles).toHaveLength(0);
  });
});
