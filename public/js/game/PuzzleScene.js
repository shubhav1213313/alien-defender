import { WORLD_WIDTH } from './constants.js';
import { EARTH } from './EarthRenderer.js';
import { Boss } from './Boss.js';

// The story strip shown NEXT TO the Banana puzzle (the right part of the
// canvas; the puzzle panel covers the left part). It never decides anything:
// the server says whether an answer was right, and this scene only shows it.
//   level - a fleet of aliens (5 in level 1, 10 later) descends towards Earth. Every correct
//           answer fires Earth's cannon and destroys one alien; every wrong
//           answer (or timeout) lets the fleet move one step closer and hit
//           Earth's shield. Three steps and the fleet reaches Earth.
//   boss  - the Mothership with 10 shield layers. Every correct answer
//           breaks one layer; every wrong answer is a strike on Earth.
export const SCENE = Object.freeze({
  left: Math.round(WORLD_WIDTH * 0.625), // where the puzzle panel ends
  width: WORLD_WIDTH - Math.round(WORLD_WIDTH * 0.625),
  fleetTop: 150,
  stepHeight: 95, // how far the fleet moves per wrong answer
});

// One alien per puzzle. Mirrors `puzzles` in src/services/arenaRules.js
// (the server's rules decide the game; a test keeps the two in step).
export const FLEET_SIZE_BY_LEVEL = Object.freeze({ 1: 5, 2: 10, 3: 10, 4: 10, 5: 10 });
export function fleetSize(level) {
  return FLEET_SIZE_BY_LEVEL[level] || 10;
}
export const BOSS_LAYERS = 10;
const LASER_SECONDS = 0.35;
const CANNON = Object.freeze({ x: SCENE.left + SCENE.width / 2, y: EARTH.horizonY - 6 });

// Which aliens make up each level's fleet (the same types as the bonus round).
export const FLEET_TYPES = Object.freeze({
  1: ['scout'],
  2: ['scout', 'zigzag'],
  3: ['armored', 'scout'],
  4: ['sniper', 'kamikaze'],
  5: ['armored', 'sniper', 'kamikaze', 'zigzag', 'scout'],
});

export class PuzzleScene {
  // createEnemy(type, x, y) builds an alien for drawing only (never updated
  // by the combat engine); particles is the engine's ParticleSystem.
  constructor({ createEnemy, particles }) {
    this.createEnemy = createEnemy;
    this.particles = particles;
    this.clear();
  }

  clear() {
    this.kind = null;
    this.fleet = [];
    this.boss = null;
    this.layers = 0;
    this.fleetSize = 0;
    this.steps = 0; // wrong answers so far (the fleet's distance travelled)
    this.offsetY = 0; // animated towards steps * stepHeight
    this.lasers = [];
    this.time = 0;
  }

  get active() {
    return this.kind !== null;
  }

  get aliensLeft() {
    return this.fleet.filter((a) => a.alive).length;
  }

  setup(kind, level) {
    this.clear();
    this.kind = kind;
    if (kind === 'boss') {
      this.boss = new Boss({ x: SCENE.left + SCENE.width / 2, y: SCENE.fleetTop });
      this.boss.entering = false;
      this.layers = BOSS_LAYERS;
      return;
    }
    const types = FLEET_TYPES[level] || FLEET_TYPES[1];
    const columns = 5;
    const gapX = SCENE.width / (columns + 1);
    this.fleetSize = fleetSize(level);
    for (let i = 0; i < this.fleetSize; i += 1) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      const alien = this.createEnemy(types[i % types.length], SCENE.left + gapX * (col + 1), SCENE.fleetTop + row * 46);
      alien.homeY = alien.y;
      this.fleet.push(alien);
    }
  }

  // Called once per answered puzzle with the server's verdict.
  onAnswer(correct) {
    if (!this.active) return;
    if (correct) this.fireCannon();
    else this.strikeEarth();
  }

  fireCannon() {
    if (this.kind === 'boss') {
      this.layers = Math.max(0, this.layers - 1);
      this.boss.hitFlash = 0.25;
      this.lasers.push({ x1: CANNON.x, y1: CANNON.y, x2: this.boss.x, y2: this.boss.y + 30, life: LASER_SECONDS, color: '#39f3c4' });
      this.particles.burst(this.boss.x, this.boss.y + 20, { color: '#7bdff2', count: 30, speed: 260 });
      return;
    }
    const target = this.fleet.find((a) => a.alive);
    if (!target) return;
    target.alive = false;
    this.lasers.push({ x1: CANNON.x, y1: CANNON.y, x2: target.x, y2: target.y, life: LASER_SECONDS, color: '#39f3c4' });
    this.particles.burst(target.x, target.y, { color: target.color, count: 26, speed: 240 });
  }

  strikeEarth() {
    this.steps += 1;
    const from = this.kind === 'boss' ? this.boss : this.fleet.find((a) => a.alive) || { x: CANNON.x, y: SCENE.fleetTop };
    const y = from.y + (this.kind === 'boss' ? 30 : 0);
    this.lasers.push({ x1: from.x, y1: y, x2: from.x, y2: EARTH.horizonY - 10, life: LASER_SECONDS * 1.5, color: '#ff4d6d' });
    this.particles.burst(from.x, EARTH.horizonY - 10, { color: '#ff4d6d', count: 30, speed: 220 });
  }

  update(dt) {
    if (!this.active) return;
    this.time += dt;
    for (const laser of this.lasers) laser.life -= dt;
    this.lasers = this.lasers.filter((l) => l.life > 0);
    // The fleet glides down a step after each wrong answer.
    const target = this.kind === 'boss' ? 0 : Math.min(3, this.steps) * SCENE.stepHeight;
    this.offsetY += (target - this.offsetY) * Math.min(1, dt * 4);
    for (const [i, alien] of this.fleet.entries()) {
      alien.y = alien.homeY + this.offsetY + Math.sin(this.time * 2 + i) * 4;
      alien.hitFlash = Math.max(0, alien.hitFlash - dt);
    }
    if (this.boss) {
      this.boss.age += dt;
      this.boss.hitFlash = Math.max(0, this.boss.hitFlash - dt);
      this.boss.x = SCENE.left + SCENE.width / 2 + Math.sin(this.time * 0.8) * 30;
    }
  }

  draw(ctx) {
    if (!this.active) return;
    ctx.save();
    // A faint divider where the puzzle panel ends.
    ctx.fillStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.fillRect(SCENE.left, 0, 2, EARTH.horizonY);
    this.drawCannon(ctx);
    if (this.boss) this.drawBoss(ctx);
    for (const alien of this.fleet) if (alien.alive) alien.draw(ctx);
    for (const laser of this.lasers) {
      ctx.globalAlpha = Math.min(1, laser.life / 0.15);
      ctx.strokeStyle = laser.color;
      ctx.shadowColor = laser.color;
      ctx.shadowBlur = 18;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(laser.x1, laser.y1);
      ctx.lineTo(laser.x2, laser.y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawCannon(ctx) {
    ctx.save();
    ctx.translate(CANNON.x, CANNON.y);
    ctx.fillStyle = '#1b2a4a';
    ctx.strokeStyle = '#39f3c4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 22, Math.PI, 0);
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(-5, -38, 10, 22);
    ctx.strokeRect(-5, -38, 10, 22);
    ctx.restore();
  }

  drawBoss(ctx) {
    const { boss } = this;
    boss.draw(ctx);
    // One glowing ring per remaining shield layer.
    ctx.save();
    for (let i = 0; i < this.layers; i += 1) {
      ctx.strokeStyle = `rgba(123, 223, 242, ${0.25 + 0.05 * i})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(boss.x, boss.y + 5, 118 + i * 4, 48 + i * 3, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}
