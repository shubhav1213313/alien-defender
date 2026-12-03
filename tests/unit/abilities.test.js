import { GameEngine, VOID_STORM } from '../../public/js/game/GameEngine.js';
import { AbilityManager } from '../../public/js/game/AbilityManager.js';
import { ABILITIES } from '../../public/js/game/AbilityDefinitions.js';
import { EventBus } from '../../public/js/game/EventBus.js';
import { Projectile } from '../../public/js/game/Projectile.js';
import { startBonusRound, skipBanner, levelReward } from '../helpers/engineHelpers.js';
const { STREAK_ABILITIES, calculateRewards } = require('../../src/services/arenaRules');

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

describe('AbilityManager', () => {
  let abilities;
  beforeEach(() => { abilities = new AbilityManager(new EventBus()); });

  test('energy is capped at 100', () => {
    abilities.addEnergy(80);
    expect(abilities.addEnergy(50)).toBe(20);
  });

  test('locked, cooldown and energy all block activation', () => {
    const engine = { player: { effects: {} } };
    expect(abilities.activate(1, engine)).toEqual({ ok: false, reason: 'locked' });
    abilities.unlock('plasmaShield');
    expect(abilities.activate(1, engine)).toEqual({ ok: false, reason: 'energy' });
    abilities.addEnergy(100);
    expect(abilities.activate(1, engine)).toEqual({ ok: true });
    expect(abilities.activate(1, engine)).toEqual({ ok: false, reason: 'cooldown' });
    abilities.update(ABILITIES.plasmaShield.cooldown);
    expect(abilities.activate(1, engine)).toEqual({ ok: true });
  });

  test('unlocking twice is ignored (no duplicate rewards)', () => {
    expect(abilities.unlock('tripleBeam')).toBe(true);
    expect(abilities.unlock('tripleBeam')).toBe(false);
  });

  test('every ability the server awards for a streak exists, in the right key slot, with cost and cooldown', () => {
    for (const { id, slot } of STREAK_ABILITIES) expect(ABILITIES[id].slot).toBe(slot);
    for (const a of Object.values(ABILITIES)) {
      expect(a.cost).toBeGreaterThan(0);
      expect(a.cooldown).toBeGreaterThan(0);
    }
    expect(ABILITIES.voidStorm.cost).toBeGreaterThan(ABILITIES.empShockwave.cost);
  });
});

describe('Answer streaks unlock abilities in the game', () => {
  test('the server result of a level unlocks its streak abilities and energy', () => {
    const engine = new GameEngine({ input: fakeInput() });
    engine.startGame();
    skipBanner(engine);
    const reward = calculateRewards({ kind: 'level', wave: 2, correct: 9, answered: 10, wrong: 1, bestStreak: 7, points: 2000 });
    engine.applyArenaRewards('a1', reward);
    expect([1, 2, 3, 4, 5].map((slot) => engine.abilities.slotInfo(slot) && engine.abilities.slotInfo(slot).id))
      .toEqual(['plasmaShield', 'hyperBlaster', 'tripleBeam', null, null]);
    expect(engine.abilities.energy).toBe(90);
    expect(engine.stats.bestStreak).toBe(7);
  });
});

describe('Ability effects in the bonus round (each one is different)', () => {
  function armed(id) {
    const input = fakeInput();
    const engine = startBonusRound(new GameEngine({ input }));
    engine.waves.stop(); // only the aliens each test spawns
    engine.abilities.unlock(id);
    engine.abilities.addEnergy(100);
    return { engine, input, slot: ABILITIES[id].slot };
  }

  test('keys 1-5 activate abilities only in the bonus round', () => {
    const { engine, input } = armed('plasmaShield');
    input.press('ability1');
    expect(engine.player.hasPlasmaShield).toBe(true);
    const puzzling = new GameEngine({ input: fakeInput() });
    puzzling.startGame();
    skipBanner(puzzling);
    puzzling.abilities.unlock('plasmaShield');
    puzzling.abilities.addEnergy(100);
    expect(puzzling.activateAbility(1)).toEqual({ ok: false, reason: 'inactive' });
  });

  test('Plasma Shield: no damage taken and enemy bullets touching it are destroyed', () => {
    const { engine, slot } = armed('plasmaShield');
    engine.activateAbility(slot);
    engine.damagePlayer(500);
    expect(engine.player.health).toBe(100);
    const bullet = new Projectile({ x: engine.player.x + 40, y: engine.player.y, vx: 0, vy: 0, owner: 'enemy' });
    engine.projectiles.push(bullet);
    engine.update(0.001);
    expect(bullet.active).toBe(false);
  });

  test('Hyper Blaster: faster fire and double damage', () => {
    const { engine, slot } = armed('hyperBlaster');
    engine.activateAbility(slot);
    const [shot] = engine.player.fire();
    expect(shot.damage).toBe(2);
    expect(engine.player.cooldownTimer).toBeCloseTo(engine.player.fireCooldown * 0.4);
  });

  test('Triple Beam: three projectiles per shot', () => {
    const { engine, slot } = armed('tripleBeam');
    engine.activateAbility(slot);
    expect(engine.player.fire()).toHaveLength(3);
  });

  test('EMP Shockwave: clears bullets, damages every alien and stuns them', () => {
    const { engine, slot } = armed('empShockwave');
    const scout = engine.spawnEnemy('scout', 100, 100);
    const tank = engine.spawnEnemy('armored', 300, 100);
    engine.projectiles.push(new Projectile({ x: 50, y: 50, owner: 'enemy' }));
    engine.activateAbility(slot);
    expect(scout.alive).toBe(false);
    expect(tank.health).toBe(tank.maxHealth - 4);
    expect(engine.projectiles.some((p) => p.owner === 'enemy')).toBe(false);
    const y = tank.y;
    engine.update(1);
    expect(tank.y).toBe(y); // stunned
    expect(engine.stats.shotsHit).toBe(0); // ability hits do not inflate accuracy
  });

  test('VOID STORM: lightning strikes several aliens over 6 s', () => {
    const { engine, slot } = armed('voidStorm');
    const tanks = [100, 300, 500, 700].map((x) => engine.spawnEnemy('armored', x, 100));
    engine.stunTimer = 100; // keep them still for the test
    engine.activateAbility(slot);
    engine.update(0.01);
    expect(tanks.filter((t) => t.health < t.maxHealth)).toHaveLength(VOID_STORM.targetsPerStrike);
    for (let t = 0; t < 7; t += 0.05) engine.update(0.05);
    expect(engine.voidStorm).toBeNull();
    expect(tanks.every((t) => !t.alive)).toBe(true);
  });

  test('abilities and their effects end with the bonus round', () => {
    const { engine, slot } = armed('voidStorm');
    engine.activateAbility(slot);
    engine.endBonusRound('time');
    expect(engine.voidStorm).toBeNull();
    expect(engine.enemies).toHaveLength(0);
    expect(engine.abilities.has('voidStorm')).toBe(true); // stays unlocked for later rounds
  });

  test('stars from the level set the bonus-round fire power', () => {
    const slow = startBonusRound(new GameEngine({ input: fakeInput() }), { reward: levelReward(1, { stars: 1 }) });
    const fast = startBonusRound(new GameEngine({ input: fakeInput() }), { reward: levelReward(1, { stars: 3 }) });
    expect(fast.player.fireCooldown).toBeLessThan(slow.player.fireCooldown);
  });
});
