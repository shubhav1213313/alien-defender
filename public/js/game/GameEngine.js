import { WORLD_WIDTH, WORLD_HEIGHT } from './constants.js';
import { Player, PLASMA_RADIUS } from './Player.js';
import { EventBus } from './EventBus.js';
import { GameStateManager, GameState } from './GameStateManager.js';
import { CollisionManager } from './CollisionManager.js';
import { ParticleSystem } from './ParticleSystem.js';
import { EnemyFactory } from './EnemyFactory.js';
import { WaveManager } from './WaveManager.js';
import { ScoreManager } from './ScoreManager.js';
import { getDifficulty } from './DifficultySettings.js';
import { AbilityManager } from './AbilityManager.js';
import { EarthRenderer } from './EarthRenderer.js';
import { PuzzleScene, SCENE, fleetSize } from './PuzzleScene.js';

const BANNER_SECONDS = 2.5;
export const TOTAL_LEVELS = 5;
export const EARTH_LIVES = 3;
export const LEVEL_NAMES = Object.freeze({ 1: 'Cadet', 2: 'Pilot', 3: 'Captain', 4: 'Commander', 5: 'Earth Defender' });
// The bonus shooter round after each passed level: short, and its kills are
// worth half points - the Banana puzzles are the main game.
export const BONUS_ROUND = Object.freeze({ seconds: 30, killPointFactor: 0.5 });
// Stars earned in the level make the ship fire faster in its bonus round.
export const FIRE_COOLDOWN_BY_STARS = Object.freeze([0.18, 0.16, 0.13, 0.1]);
const ENERGY_TO_SCORE = 10; // leftover energy converts to points at the end

// VOID STORM tuning (bonus rounds): lightning strikes random aliens.
export const VOID_STORM = Object.freeze({ interval: 0.4, targetsPerStrike: 3, damage: 3 });

// Owns the requestAnimationFrame loop and the game flow:
//   LEVEL n banner -> PUZZLE (5 live Banana puzzles in level 1, 10 later, run by the puzzle
//   screen and the server) -> BONUS ROUND banner -> 30 s shooter round ->
//   LEVEL n+1 ... -> after level 5 the Mothership puzzle battle -> victory.
// Three wrong answers in a level (Earth's 3 lives) end the game.
// update() never touches the canvas, so the whole flow can be driven from
// Jest by calling update() with a fixed dt.
export class GameEngine {
  constructor({ canvas = null, input, bus = new EventBus(), rng = Math.random }) {
    this.rng = rng;
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.input = input;
    this.bus = bus;
    this.state = new GameStateManager(bus);
    this.collisions = new CollisionManager(bus);
    this.particles = new ParticleSystem();
    this.scoreManager = new ScoreManager(bus);
    this.waves = new WaveManager({ bus, spawn: (type, x, y) => this.spawnEnemy(type, x, y) });
    this.abilities = new AbilityManager(bus);
    this.scene = new PuzzleScene({
      createEnemy: (type, x, y) => this.enemyFactory.create(type, x, y),
      particles: this.particles,
    });
    // Three parallax layers: far stars drift slowly, near stars quickly.
    const tints = ['#9ff6ff', '#ffffff', '#ffc2fb', '#c9d6ff'];
    this.stars = Array.from({ length: 120 }, () => {
      const near = Math.random();
      return {
        x: Math.random() * WORLD_WIDTH,
        y: Math.random() * WORLD_HEIGHT,
        speed: 12 + near * 90,
        size: near > 0.85 ? 2 : 1,
        tint: tints[Math.floor(Math.random() * tints.length)],
        twinkle: 1 + Math.random() * 3,
      };
    });
    this.earthView = new EarthRenderer();
    this.earthHitFlash = 0;
    this.clock = 0; // always runs (menus too) - drives purely visual animation
    this.lastTime = 0;
    this.running = false;
    this.loop = this.loop.bind(this);

    this.resetWorld(getDifficulty('normal'));
    this.registerEventHandlers();
    if (input && input.on) {
      input.on('pause', () => this.togglePause());
      for (const slot of [1, 2, 3, 4, 5]) input.on(`ability${slot}`, () => this.activateAbility(slot));
    }
  }

  get score() {
    return this.scoreManager.score;
  }

  resetWorld(difficulty) {
    this.difficulty = difficulty;
    this.enemyFactory = new EnemyFactory({ modifiers: difficulty.enemyModifiers });
    this.scoreManager.reset(difficulty.scoreMultiplier, BONUS_ROUND.killPointFactor);
    this.waves.reset(difficulty.spawnInterval);
    this.player = new Player();
    this.earth = { lives: EARTH_LIVES, maxLives: EARTH_LIVES };
    this.projectiles = [];
    this.enemies = [];
    this.particles.clear();
    this.scene.clear();
    this.damageFlash = 0;
    this.elapsed = 0;
    this.banner = null;
    this.transitionTimer = 0;
    this.pendingStage = null; // what starts when the banner ends: 'puzzle' | 'bonus' | 'boss'
    this.resumeState = GameState.PLAYING;
    this.level = 0;
    this.bonus = null; // { remaining, level, killsAtStart } during a bonus round
    this.alert = null;
    this.abilities.reset();
    this.stunTimer = 0; // EMP Shockwave: aliens frozen while > 0
    this.shockwaves = [];
    this.voidStorm = null;
    this.bolts = [];
    this.arena = null; // { kind, wave } while a Banana puzzle challenge is open
    this.lastReward = null; // the server's result for the current challenge
    this.appliedArenaIds = new Set(); // guards against applying results twice
    this.stats = {
      enemiesDestroyed: 0, shotsFired: 0, shotsHit: 0, wavesCleared: 0, bossDefeated: false,
      arenaCorrect: 0, arenaQuestions: 0, bestStreak: 0, levelStars: [], abilitiesUsed: 0, achievements: [], energyBonus: 0,
    };
  }

  // Event-driven reactions. Other systems (HUD, audio, recorder) can
  // subscribe to the same events independently.
  registerEventHandlers() {
    const { bus } = this;
    bus.on('collision:playerHit', ({ damage }) => this.damagePlayer(damage));
    bus.on('collision:enemyHit', ({ projectile, enemy }) => this.hitEnemy(enemy, projectile.damage));
    bus.on('collision:playerRammed', ({ enemy, damage }) => {
      enemy.alive = false;
      this.particles.burst(enemy.x, enemy.y, { color: enemy.color, count: 24 });
      this.damagePlayer(damage);
    });
    // The bonus round ends early once its wave is over.
    bus.on('wave:complete', () => { if (this.bonus) this.endBonusRound('cleared'); });
    bus.on('wave:failed', () => { if (this.bonus) this.endBonusRound('cleared'); });
  }

  // ---- World interactions (bonus round) ------------------------------------

  spawnProjectile(projectile) {
    this.projectiles.push(projectile);
  }

  spawnEnemy(type, x, y) {
    const enemy = this.enemyFactory.create(type, x, y);
    this.enemies.push(enemy);
    return enemy;
  }

  // fromShot is false for ability damage so accuracy stats stay honest.
  hitEnemy(enemy, damage, fromShot = true) {
    if (fromShot) this.stats.shotsHit += 1;
    const destroyed = enemy.takeHit(damage);
    this.particles.burst(enemy.x, enemy.y, { color: '#ffffff', count: 4, speed: 120, life: 0.25, size: 2 });
    if (!destroyed) return;
    this.stats.enemiesDestroyed += 1;
    this.particles.burst(enemy.x, enemy.y, { color: enemy.color, count: 26, speed: 260 });
    // ScoreManager listens for this event and awards (combo-scaled) points.
    this.bus.emit('enemy:destroyed', { enemy, type: enemy.type, points: enemy.points });
  }

  get target() {
    return this.player;
  }

  // ---- Special abilities (unlocked by answer streaks, used in bonus rounds)

  activateAbility(slot) {
    if (!this.bonus || !this.state.is(GameState.PLAYING)) return { ok: false, reason: 'inactive' };
    const result = this.abilities.activate(slot, this);
    if (result.ok) this.stats.abilitiesUsed += 1;
    return result;
  }

  empShockwave({ damage, stunSeconds }) {
    this.projectiles = this.projectiles.filter((p) => p.owner === 'player');
    this.shockwaves.push({ x: this.player.x, y: this.player.y, radius: 0, color: '#7bdff2' });
    this.stunTimer = Math.max(this.stunTimer, stunSeconds);
    for (const enemy of [...this.enemies]) {
      if (enemy.alive) this.hitEnemy(enemy, damage, false);
    }
  }

  startVoidStorm(duration) {
    this.voidStorm = { remaining: duration, strikeTimer: 0 };
  }

  updateVoidStorm(dt) {
    if (!this.voidStorm) return;
    this.voidStorm.remaining -= dt;
    this.voidStorm.strikeTimer -= dt;
    if (this.voidStorm.strikeTimer <= 0) {
      this.voidStorm.strikeTimer = VOID_STORM.interval;
      const targets = this.enemies.filter((e) => e.alive);
      for (let i = 0; i < VOID_STORM.targetsPerStrike && targets.length; i += 1) {
        const enemy = targets.splice(Math.floor(Math.random() * targets.length), 1)[0];
        this.bolts.push({ x: enemy.x, y: enemy.y, life: 0.18 });
        this.hitEnemy(enemy, VOID_STORM.damage, false);
      }
    }
    if (this.voidStorm && this.voidStorm.remaining <= 0) this.voidStorm = null;
  }

  updatePlasmaShield() {
    if (!this.player.hasPlasmaShield) return;
    const { x, y } = this.player;
    for (const p of this.projectiles) {
      if (p.owner === 'enemy' && Math.hypot(p.x - x, p.y - y) <= PLASMA_RADIUS + p.radius) {
        p.active = false;
        this.particles.burst(p.x, p.y, { color: '#50aaff', count: 5, speed: 100, life: 0.2, size: 2 });
      }
    }
  }

  // In a bonus round a destroyed ship only ends the round early - the game
  // itself is decided by the Banana puzzles.
  damagePlayer(baseAmount) {
    if (!this.bonus || !this.isActive) return;
    const amount = baseAmount * this.difficulty.playerDamageTaken;
    const result = this.player.takeDamage(amount);
    if (result.ignored) return;
    this.damageFlash = 0.25;
    this.particles.burst(this.player.x, this.player.y, { color: '#ff4d6d', count: 12 });
    this.bus.emit('player:damaged', { ...result, health: this.player.health, shield: this.player.shield });
    if (this.player.isDead) {
      this.particles.burst(this.player.x, this.player.y, { color: '#ffb347', count: 60, speed: 320, life: 1.2 });
      this.endBonusRound('destroyed');
    }
  }

  // ---- Flow control -------------------------------------------------------

  get isActive() {
    return this.state.is(GameState.PLAYING) || this.state.is(GameState.WAVE_TRANSITION);
  }

  // A new game can only start from the menu or an end screen.
  startGame(difficultyId = 'normal') {
    const startable = [GameState.MENU, GameState.GAME_OVER, GameState.VICTORY];
    if (!startable.includes(this.state.state)) return false;
    this.resetWorld(getDifficulty(difficultyId));
    this.bus.emit('game:start', { difficulty: this.difficulty.id });
    this.beginLevel(1);
    return true;
  }

  showBanner(title, subtitle, pendingStage) {
    this.banner = { title, subtitle };
    this.transitionTimer = BANNER_SECONDS;
    this.pendingStage = pendingStage;
    this.state.transition(GameState.WAVE_TRANSITION);
  }

  beginLevel(level) {
    this.level = level;
    this.showBanner(`LEVEL ${level}`, `${LEVEL_NAMES[level]} · ${fleetSize(level)} Banana puzzles`, 'puzzle');
  }

  beginBoss() {
    this.showBanner('WARNING', 'The Mothership - break its 10 shield layers', 'boss');
  }

  // Called when a banner finishes.
  startPendingStage() {
    const stage = this.pendingStage;
    this.pendingStage = null;
    this.banner = null;
    if (stage === 'puzzle') this.openPuzzle('level', this.level);
    else if (stage === 'boss') this.openPuzzle('boss', TOTAL_LEVELS);
    else if (stage === 'bonus') this.startBonusRound();
  }

  // ---- Banana puzzle challenges (the main game) -----------------------------
  // The engine opens a challenge and announces 'arena:open'. The puzzle
  // screen then runs the Banana puzzles through the server, reports each
  // verdict with onPuzzleAnswer(), applies the server's result with
  // applyArenaRewards() and finally calls finishArena().

  openPuzzle(kind, wave) {
    this.arena = { kind, wave };
    this.lastReward = null;
    this.earth.lives = EARTH_LIVES;
    this.projectiles = [];
    this.enemies = [];
    this.scene.setup(kind, wave);
    if (this.input) this.input.releaseAll();
    this.state.transition(GameState.PUZZLE);
    if (kind === 'boss') this.bus.emit('boss:spawn', { layers: 10 });
    this.bus.emit('arena:open', { kind, wave, level: this.level });
  }

  // The server's verdict for one puzzle: the scene shows it and Earth's
  // lives follow the server's count.
  onPuzzleAnswer({ correct, livesLeft }) {
    if (!this.arena || !this.state.is(GameState.PUZZLE)) return false;
    this.scene.onAnswer(correct);
    if (Number.isInteger(livesLeft)) this.earth.lives = Math.max(0, Math.min(EARTH_LIVES, livesLeft));
    if (!correct) {
      this.earthHitFlash = 0.6;
      this.damageFlash = Math.max(this.damageFlash, 0.15);
      this.bus.emit('earth:damaged', { lives: this.earth.lives });
    }
    this.bus.emit('quiz:answer', { correct, livesLeft: this.earth.lives });
    return true;
  }

  // Applies a server-calculated result, once per challenge id.
  applyArenaRewards(arenaId, reward) {
    if (!this.state.is(GameState.PUZZLE) || !this.arena || this.appliedArenaIds.has(arenaId)) return false;
    this.appliedArenaIds.add(arenaId);
    this.lastReward = reward;
    this.stats.arenaCorrect += reward.correct;
    this.stats.arenaQuestions += reward.total;
    this.stats.bestStreak = Math.max(this.stats.bestStreak, reward.bestStreak || 0);
    if (reward.kind === 'level' && reward.passed) {
      this.stats.wavesCleared += 1;
      this.stats.levelStars.push(reward.stars);
    }
    if (reward.energy) this.abilities.addEnergy(reward.energy);
    for (const ability of reward.abilities || []) this.abilities.unlock(ability.id);
    if (reward.scoreBonus) this.scoreManager.addBonus(reward.scoreBonus, 'puzzles');
    for (const id of reward.achievements || []) {
      if (!this.stats.achievements.includes(id)) this.stats.achievements.push(id);
    }
    this.bus.emit('arena:rewards', { arenaId, reward });
    return true;
  }

  // Leaves the challenge once its result was applied: a passed level leads
  // to its bonus round, a passed boss battle to victory, anything else
  // means Earth has fallen.
  finishArena() {
    if (!this.state.is(GameState.PUZZLE) || !this.arena || !this.lastReward) return false;
    const { kind } = this.arena;
    const reward = this.lastReward;
    this.arena = null;
    this.scene.clear();
    this.bus.emit('arena:closed', { kind, passed: reward.passed });
    if (!reward.passed) {
      this.endGame('earthFallen');
    } else if (kind === 'boss') {
      this.stats.bossDefeated = true;
      this.bus.emit('boss:defeated', { score: this.score });
      const energy = Math.floor(this.abilities.energy);
      if (energy > 0) this.stats.energyBonus = this.scoreManager.addBonus(energy * ENERGY_TO_SCORE, 'energy');
      this.endGame('victory');
    } else {
      const stars = reward.stars || 0;
      this.showBanner('BONUS ROUND', `${BONUS_ROUND.seconds} seconds · fire power ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`, 'bonus');
    }
    return true;
  }

  // ---- Bonus round (the secondary shooter) ----------------------------------

  startBonusRound() {
    const stars = this.lastReward ? this.lastReward.stars || 0 : 0;
    this.player = new Player();
    this.player.fireCooldown = FIRE_COOLDOWN_BY_STARS[stars];
    this.projectiles = [];
    this.enemies = [];
    this.bonus = { remaining: BONUS_ROUND.seconds, level: this.level, killsAtStart: this.stats.enemiesDestroyed };
    this.state.transition(GameState.PLAYING);
    this.waves.startWave(this.level);
    this.bus.emit('bonus:start', { level: this.level, seconds: BONUS_ROUND.seconds });
  }

  endBonusRound(reason) {
    if (!this.bonus) return;
    const kills = this.stats.enemiesDestroyed - this.bonus.killsAtStart;
    this.bonus = null;
    this.waves.stop();
    this.enemies = [];
    this.projectiles = [];
    this.voidStorm = null;
    this.stunTimer = 0;
    this.bus.emit('bonus:end', { reason, kills });
    if (this.level < TOTAL_LEVELS) this.beginLevel(this.level + 1);
    else this.beginBoss();
  }

  endGame(reason) {
    const summary = this.summary(reason);
    if (reason === 'victory') {
      this.state.transition(GameState.VICTORY);
      this.bus.emit('game:victory', summary);
    } else {
      this.state.transition(GameState.GAME_OVER);
      this.bus.emit('game:over', summary);
    }
  }

  summary(reason) {
    return {
      reason,
      difficulty: this.difficulty.id,
      score: this.score,
      wave: this.level, // level reached (stored as wave_reached)
      maxCombo: this.scoreManager.maxCombo,
      survivedSeconds: this.elapsed,
      ...this.stats,
      stars: this.stats.levelStars.reduce((n, s) => n + s, 0),
      levelStars: [...this.stats.levelStars],
      achievements: [...this.stats.achievements],
    };
  }

  // Pausing is possible in the bonus round and on banners only - each
  // puzzle's time is kept by the server.
  togglePause() {
    if (this.isActive) {
      this.resumeState = this.state.state;
      this.state.transition(GameState.PAUSED);
      if (this.input) this.input.releaseAll();
    } else if (this.state.is(GameState.PAUSED)) {
      this.state.transition(this.resumeState);
    }
  }

  quitToMenu() {
    if (!this.state.tryTransition(GameState.MENU)) return false;
    this.arena = null;
    this.bonus = null;
    this.scene.clear();
    this.enemies = [];
    this.projectiles = [];
    return true;
  }

  // ---- Loop ---------------------------------------------------------------

  start() {
    this.running = true;
    this.lastTime = performance.now();
    requestAnimationFrame(this.loop);
  }

  loop(now) {
    if (!this.running) return;
    // Cap dt so a backgrounded tab does not cause a huge jump on return.
    const dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;
    this.update(dt);
    this.render();
    requestAnimationFrame(this.loop);
  }

  update(dt) {
    this.updateStars(dt);
    this.particles.update(dt);
    this.damageFlash = Math.max(0, this.damageFlash - dt);
    this.scene.update(dt); // the fleet beside the puzzle animates on its own
    if (this.state.is(GameState.PUZZLE)) this.elapsed += dt;
    if (!this.state.isSimulating) return;

    this.elapsed += dt;
    this.scoreManager.update(dt);
    this.abilities.update(dt);
    this.stunTimer = Math.max(0, this.stunTimer - dt);
    for (const wave of this.shockwaves) wave.radius += 1400 * dt;
    this.shockwaves = this.shockwaves.filter((w) => w.radius < WORLD_WIDTH * 1.2);
    for (const bolt of this.bolts) bolt.life -= dt;
    this.bolts = this.bolts.filter((b) => b.life > 0);

    if (this.bonus && this.state.is(GameState.PLAYING)) this.updateBonusCombat(dt);

    if (this.state.is(GameState.WAVE_TRANSITION)) {
      this.transitionTimer -= dt;
      if (this.transitionTimer <= 0) this.startPendingStage();
    } else if (this.state.is(GameState.PLAYING) && this.bonus) {
      this.bonus.remaining -= dt;
      if (this.bonus.remaining <= 0) this.endBonusRound('time');
      else this.waves.update(dt, this.enemies.length);
    }
  }

  updateBonusCombat(dt) {
    this.player.update(dt, this.input);
    if (this.input.isDown('fire')) {
      const shots = this.player.fire();
      if (shots.length) {
        this.projectiles.push(...shots);
        this.stats.shotsFired += shots.length;
        this.bus.emit('player:fire', { count: shots.length });
      }
    }
    // EMP stun freezes aliens (they neither move nor shoot); bullets fly on.
    if (this.stunTimer <= 0) for (const enemy of this.enemies) enemy.update(dt, this);
    for (const p of this.projectiles) p.update(dt);
    this.updatePlasmaShield();
    this.updateVoidStorm(dt);
    this.collisions.checkPlayerProjectiles(this.projectiles, this.enemies);
    if (this.bonus) this.collisions.checkEnemyProjectiles(this.projectiles, this.player);
    if (this.bonus && !this.player.isInvulnerable) this.collisions.checkEnemyContact(this.enemies, this.player);
    // Aliens that slip past simply leave: Earth's lives depend on the puzzles.
    this.projectiles = this.projectiles.filter((p) => p.active);
    this.enemies = this.enemies.filter((e) => e.alive);
  }

  updateStars(dt) {
    this.clock += dt;
    this.earthView.update(dt);
    this.earthHitFlash = Math.max(0, this.earthHitFlash - dt);
    for (const star of this.stars) {
      star.y += star.speed * dt;
      if (star.y > WORLD_HEIGHT) {
        star.y = 0;
        star.x = Math.random() * WORLD_WIDTH;
      }
    }
  }

  // ---- Rendering ----------------------------------------------------------

  render() {
    const { ctx } = this;
    if (!ctx) return;
    this.drawSpace(ctx);
    // Earth is always on screen; its shield arc shows the lives left.
    this.earthView.draw(ctx, {
      shieldRatio: this.earth.lives / this.earth.maxLives,
      hitFlash: this.earthHitFlash,
      time: this.clock,
    });

    if (this.state.is(GameState.PUZZLE)) {
      // The puzzle panel covers the left of the canvas; the story strip
      // (fleet or Mothership) and its HUD are drawn on the right.
      this.scene.draw(ctx);
      this.particles.draw(ctx);
      this.drawPuzzleHud(ctx);
    } else if (!this.state.is(GameState.MENU)) {
      for (const enemy of this.enemies) enemy.draw(ctx);
      for (const p of this.projectiles) p.draw(ctx);
      if (this.bonus && !this.player.isDead) this.player.draw(ctx);
      this.particles.draw(ctx);
      this.drawShockwaves(ctx);
      this.drawBolts(ctx);
      if (this.stunTimer > 0) {
        ctx.fillStyle = 'rgba(123, 223, 242, 0.10)';
        ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      }
      if (this.voidStorm) {
        ctx.fillStyle = `rgba(114, 9, 183, ${0.10 + 0.05 * Math.sin(this.elapsed * 20)})`;
        ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      }
      this.drawHud(ctx);
      if (this.bonus) this.drawAbilityBar(ctx);
      if (this.banner) this.drawBanner(ctx);
      if (this.alert) this.drawAlert(ctx);
    }

    if (this.bonus && this.isActive && this.player.health / this.player.maxHealth < 0.35) this.drawDangerVignette(ctx);
    if (this.damageFlash > 0) {
      ctx.fillStyle = `rgba(255, 40, 70, ${this.damageFlash * 1.2})`;
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    }
  }

  // Deep-space backdrop: dark gradient, coloured nebulae, twinkling stars.
  drawSpace(ctx) {
    ctx.fillStyle = '#04050f';
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    const nebula = (x, y, r, color) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(4, 5, 15, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    nebula(WORLD_WIDTH * 0.2, WORLD_HEIGHT * 0.2, 340, 'rgba(140, 40, 220, 0.22)');
    nebula(WORLD_WIDTH * 0.85, WORLD_HEIGHT * 0.12, 300, 'rgba(0, 200, 255, 0.14)');
    nebula(WORLD_WIDTH * 0.7, WORLD_HEIGHT * 0.65, 320, 'rgba(255, 40, 180, 0.12)');
    for (const star of this.stars) {
      ctx.fillStyle = star.size > 1 ? '#ffffff' : star.tint;
      ctx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(this.clock * star.twinkle + star.x));
      ctx.fillRect(star.x, star.y, star.size, star.size);
    }
    ctx.globalAlpha = 1;
  }

  // Red pulsing edges when the hull is low - a warning that is hard to miss.
  drawDangerVignette(ctx) {
    const pulse = 0.35 + 0.25 * Math.sin(this.clock * 6);
    const g = ctx.createRadialGradient(WORLD_WIDTH / 2, WORLD_HEIGHT / 2, WORLD_HEIGHT * 0.45, WORLD_WIDTH / 2, WORLD_HEIGHT / 2, WORLD_WIDTH * 0.7);
    g.addColorStop(0, 'rgba(255, 30, 60, 0)');
    g.addColorStop(1, `rgba(255, 30, 60, ${pulse})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  }

  // Score, Earth's lives and the stage, above the fleet next to the puzzle.
  drawPuzzleHud(ctx) {
    const x = SCENE.left + SCENE.width / 2;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#9fb3d9';
    ctx.font = '13px Orbitron, Segoe UI, sans-serif';
    const stage = this.scene.kind === 'boss' ? 'MOTHERSHIP' : `LEVEL ${this.level}/${TOTAL_LEVELS} · ${(LEVEL_NAMES[this.level] || '').toUpperCase()}`;
    ctx.fillText(stage, x, 26);
    ctx.fillStyle = '#e6f1ff';
    ctx.font = 'bold 20px Orbitron, Segoe UI, sans-serif';
    ctx.fillText(`SCORE ${this.score.toLocaleString()}`, x, 52);
    ctx.font = '14px Orbitron, Segoe UI, sans-serif';
    ctx.fillStyle = this.earth.lives > 1 ? '#7bdff2' : '#ff4d6d';
    ctx.fillText(`EARTH SHIELD ${'♥'.repeat(this.earth.lives)}${'♡'.repeat(this.earth.maxLives - this.earth.lives)}`, x, 76);
    ctx.fillStyle = '#9fb3d9';
    ctx.fillText(this.scene.kind === 'boss' ? `SHIELD LAYERS ${this.scene.layers}/10` : `ALIEN FLEET ${this.scene.aliensLeft}/${this.scene.fleetSize}`, x, 98);
    ctx.restore();
  }

  // HUD for the bonus round (and the score on banners).
  drawHud(ctx) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e6f1ff';
    ctx.font = 'bold 20px Orbitron, Segoe UI, sans-serif';
    ctx.fillText(`SCORE ${this.score.toLocaleString()}`, WORLD_WIDTH - 16, 34);
    if (!this.bonus) {
      ctx.textAlign = 'left';
      return;
    }
    const { combo, multiplier } = this.scoreManager;
    if (combo > 1) {
      ctx.fillStyle = multiplier > 1 ? '#ffd166' : '#9fb3d9';
      ctx.font = 'bold 15px Orbitron, Segoe UI, sans-serif';
      ctx.fillText(`COMBO ${combo}  x${multiplier.toFixed(1)}`, WORLD_WIDTH - 16, 56);
    }
    ctx.textAlign = 'left';
    const bar = (x, y, label, value, max, color) => {
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(x, y, 180, 10);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 180 * Math.max(0, value / max), 10);
      ctx.fillStyle = '#e6f1ff';
      ctx.font = '12px Orbitron, Segoe UI, sans-serif';
      ctx.fillText(`${label} ${Math.ceil(value)}/${max}`, x, y - 4);
    };
    bar(16, 26, 'HULL', this.player.health, this.player.maxHealth, '#39f3c4');
    bar(16, 56, 'SHIELD', this.player.shield, this.player.maxShield, '#50aaff');

    // Bonus round title and countdown, centred at the top.
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd166';
    ctx.font = 'bold 14px Orbitron, Segoe UI, sans-serif';
    ctx.fillText(`BONUS ROUND ${this.bonus.level} · ${Math.ceil(this.bonus.remaining)}s`, WORLD_WIDTH / 2, 22);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(WORLD_WIDTH / 2 - 100, 30, 200, 4);
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(WORLD_WIDTH / 2 - 100, 30, 200 * Math.max(0, this.bonus.remaining / BONUS_ROUND.seconds), 4);
    ctx.fillStyle = '#9fb3d9';
    ctx.font = '12px Orbitron, Segoe UI, sans-serif';
    ctx.fillText('Bonus kills score half points - the puzzles decide the game', WORLD_WIDTH / 2, 50);
    ctx.textAlign = 'left';
  }

  drawShockwaves(ctx) {
    ctx.save();
    for (const w of this.shockwaves) {
      ctx.globalAlpha = Math.max(0, 1 - w.radius / (WORLD_WIDTH * 1.2));
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // VOID STORM lightning: jagged bolts from the top of the screen.
  drawBolts(ctx) {
    if (!this.bolts.length) return;
    ctx.save();
    ctx.strokeStyle = '#f9c6ff';
    ctx.shadowColor = '#f72585';
    ctx.shadowBlur = 16;
    ctx.lineWidth = 3;
    for (const bolt of this.bolts) {
      ctx.globalAlpha = Math.min(1, bolt.life / 0.1);
      ctx.beginPath();
      ctx.moveTo(bolt.x + 20, 0);
      for (let y = 40; y < bolt.y; y += 40) ctx.lineTo(bolt.x + (Math.random() - 0.5) * 40, y);
      ctx.lineTo(bolt.x, bolt.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Knowledge Energy meter and the five ability slots (keys 1-5). Each slot
  // shows: key, short name, energy cost, cooldown (dark fill) and - while the
  // effect is running - its remaining time as a coloured bar.
  drawAbilityBar(ctx) {
    const { abilities } = this;
    const width = 5 * 52 - 4;
    const left = WORLD_WIDTH - width - 16;
    const baseY = WORLD_HEIGHT - 58;
    ctx.save();
    ctx.font = '11px Orbitron, Segoe UI, sans-serif';
    ctx.fillStyle = '#e6f1ff';
    ctx.fillText(`KNOWLEDGE ENERGY ${Math.floor(abilities.energy)}/${abilities.maxEnergy}`, left, baseY - 8);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(left, baseY - 4, width, 6);
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(left, baseY - 4, width * (abilities.energy / abilities.maxEnergy), 6);

    const activeFor = {
      plasmaShield: this.player.effects.plasmaShield,
      hyperBlaster: this.player.effects.hyperBlaster,
      tripleBeam: this.player.effects.tripleBeam,
      voidStorm: this.voidStorm ? this.voidStorm.remaining : 0,
      empShockwave: this.stunTimer,
    };

    for (let slot = 1; slot <= 5; slot += 1) {
      const x = left + (slot - 1) * 52;
      const y = baseY + 6;
      const info = abilities.slotInfo(slot);
      const ready = info && !abilities.blockedReason(slot);
      ctx.fillStyle = info ? 'rgba(13, 22, 48, 0.85)' : 'rgba(255,255,255,0.05)';
      ctx.fillRect(x, y, 48, 40);
      ctx.strokeStyle = !info ? 'rgba(255,255,255,0.15)' : ready ? info.color : 'rgba(255,255,255,0.3)';
      ctx.lineWidth = ready ? 2 : 1;
      ctx.strokeRect(x, y, 48, 40);
      if (info && info.cooldownLeft > 0) {
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(x, y, 48, 40 * (info.cooldownLeft / info.cooldown));
      }
      ctx.fillStyle = info ? '#e6f1ff' : '#55617a';
      ctx.font = 'bold 12px Orbitron, Segoe UI, sans-serif';
      ctx.fillText(String(slot), x + 4, y + 13);
      ctx.font = '9px Orbitron, Segoe UI, sans-serif';
      if (info) {
        ctx.fillStyle = info.color;
        ctx.fillText(info.short, x + 16, y + 13);
        ctx.fillStyle = this.abilities.energy >= info.cost ? '#e6f1ff' : '#ff4d6d';
        ctx.fillText(`${info.cost}⚡`, x + 4, y + 34);
        const active = activeFor[info.id] || 0;
        if (active > 0 && info.duration) {
          ctx.fillStyle = info.color;
          ctx.fillRect(x, y + 38, 48 * Math.min(1, active / (info.id === 'empShockwave' ? 2 : info.duration)), 2);
        }
      } else {
        ctx.fillText(`${[0, 3, 5, 7, 9, 10][slot]} in a row`, x + 3, y + 28);
      }
    }
    ctx.restore();
  }

  drawAlert(ctx) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, this.alert.timer / 0.4);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f72585';
    ctx.shadowColor = '#f72585';
    ctx.shadowBlur = 20;
    ctx.font = 'bold 44px Orbitron, Segoe UI, sans-serif';
    ctx.fillText(this.alert.text, WORLD_WIDTH / 2, WORLD_HEIGHT / 2);
    ctx.restore();
  }

  drawBanner(ctx) {
    const fade = Math.min(1, this.transitionTimer / 0.5, (BANNER_SECONDS - this.transitionTimer) / 0.3);
    ctx.save();
    ctx.globalAlpha = Math.max(0, fade);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#39f3c4';
    ctx.shadowColor = '#39f3c4';
    ctx.shadowBlur = 20;
    ctx.font = 'bold 54px Orbitron, Segoe UI, sans-serif';
    // Long titles (e.g. "WAVE FAILED — NOT ENOUGH KILLS") shrink to fit.
    const width = ctx.measureText(this.banner.title).width;
    if (width > WORLD_WIDTH - 40) ctx.font = `bold ${Math.floor((54 * (WORLD_WIDTH - 40)) / width)}px Orbitron, Segoe UI, sans-serif`;
    ctx.fillText(this.banner.title, WORLD_WIDTH / 2, WORLD_HEIGHT / 2 - 10);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#e6f1ff';
    ctx.font = '22px Orbitron, Segoe UI, sans-serif';
    ctx.fillText(this.banner.subtitle, WORLD_WIDTH / 2, WORLD_HEIGHT / 2 + 28);
    ctx.restore();
  }
}
