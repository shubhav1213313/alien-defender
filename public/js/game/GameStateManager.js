// State pattern (finite state machine) for the overall game flow.
// Each state lists which states it may move to, so illegal jumps such as
// MENU -> VICTORY are rejected instead of silently corrupting the game.
//
//   MENU -> banner (LEVEL 1) -> PUZZLE (10 Banana puzzles) -> banner
//        -> PLAYING (30 s bonus shooter round) -> banner (LEVEL 2) -> ...
//        -> PUZZLE (Mothership boss) -> VICTORY or GAME_OVER
export const GameState = Object.freeze({
  MENU: 'menu',
  PUZZLE: 'puzzle', // the main game: solving Banana puzzles
  PLAYING: 'playing', // the short bonus shooter round between levels
  PAUSED: 'paused',
  WAVE_TRANSITION: 'waveTransition', // banner between stages
  GAME_OVER: 'gameOver',
  VICTORY: 'victory',
});

const { MENU, PUZZLE, PLAYING, PAUSED, WAVE_TRANSITION, GAME_OVER, VICTORY } = GameState;

const TRANSITIONS = {
  [MENU]: [WAVE_TRANSITION],
  [WAVE_TRANSITION]: [PUZZLE, PLAYING, PAUSED, MENU],
  // puzzle -> bonus-round banner, boss banner, game over (no lives left) or victory
  [PUZZLE]: [WAVE_TRANSITION, GAME_OVER, VICTORY, MENU],
  [PLAYING]: [PAUSED, WAVE_TRANSITION, MENU],
  [PAUSED]: [PLAYING, WAVE_TRANSITION, MENU], // resumes whichever state was paused
  [GAME_OVER]: [WAVE_TRANSITION, MENU],
  [VICTORY]: [WAVE_TRANSITION, MENU],
};

export class GameStateManager {
  constructor(bus) {
    this.bus = bus;
    this.state = MENU;
    this.previous = null;
  }

  is(state) {
    return this.state === state;
  }

  canTransition(to) {
    return (TRANSITIONS[this.state] || []).includes(to);
  }

  // Moves to a new state and announces it on the event bus.
  transition(to) {
    if (!this.canTransition(to)) {
      throw new Error(`Invalid game state transition: ${this.state} -> ${to}`);
    }
    const from = this.state;
    this.previous = from;
    this.state = to;
    if (this.bus) this.bus.emit('state:change', { from, to });
    return true;
  }

  // Safe variant for UI handlers: returns false instead of throwing.
  tryTransition(to) {
    return this.canTransition(to) ? this.transition(to) : false;
  }

  // Should the combat simulation (movement, enemies, bullets) advance?
  get isSimulating() {
    return this.state === PLAYING || this.state === WAVE_TRANSITION;
  }
}
