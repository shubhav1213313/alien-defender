import { apiRequest } from '../api/apiClient.js';
import { ABILITIES } from '../game/AbilityDefinitions.js';
import { el } from './dom.js';

// The Banana puzzle screen - the MAIN screen of the game.
//   level - 5 (level 1) or 10 live Banana API puzzles; Earth's shield has 3 lives
//   boss  - the Mothership: 10 correct answers break its 10 shield layers
// Flow: level intro -> puzzle (image, 0-9 buttons, timer, hint) -> instant
// feedback -> next puzzle ... -> level result (stars, points, abilities).
// The server holds the answers, times every puzzle and calculates the
// points; this screen only shows what the server says. Each verdict is
// passed to the engine, whose story strip beside the puzzle shows Earth's
// cannon firing (correct) or the alien fleet striking Earth (wrong).
export const FEEDBACK_MS = { correct: 1300, wrong: 2600 };
const ACHIEVEMENT_NAMES = { legendary_defender: 'Legendary Defender' };

const hearts = (left, total) => `${'♥'.repeat(Math.max(0, left))}${'♡'.repeat(Math.max(0, total - left))}`;
const stars = (n) => `${'★'.repeat(n)}${'☆'.repeat(3 - n)}`;

export function describeReward(reward) {
  const items = [];
  if (reward.puzzlePoints) items.push(`+${reward.puzzlePoints.toLocaleString()} puzzle points`);
  if (reward.clearBonus) items.push(`+${reward.clearBonus.toLocaleString()} ${reward.kind === 'boss' ? 'Mothership' : 'level clear'} bonus`);
  for (const a of reward.abilities || []) items.push(`${ABILITIES[a.id].name} ready for the bonus rounds (key ${a.slot})`);
  if (reward.energy) items.push(`+${reward.energy} Knowledge Energy`);
  for (const id of reward.achievements || []) items.push(`Achievement: ${ACHIEVEMENT_NAMES[id] || id}`);
  return items.length ? items : ['No points this time'];
}

export class PuzzleScreen {
  // getGameSessionId: the saved game's id for logged-in players (the server
  // records results against it). getDifficulty: the current game difficulty.
  constructor({ engine, root, api = apiRequest, getGameSessionId = () => null, getDifficulty = () => 'normal', keyTarget = document,
    feedbackMs = FEEDBACK_MS }) {
    this.engine = engine;
    this.root = root;
    this.api = api;
    this.getGameSessionId = getGameSessionId;
    this.getDifficulty = getDifficulty;
    this.feedbackMs = feedbackMs;
    this.title = root.querySelector('[data-arena="title"]');
    this.subtitle = root.querySelector('[data-arena="subtitle"]');
    this.body = root.querySelector('[data-arena="body"]');
    const quit = root.querySelector('[data-arena="quit"]');
    if (quit) quit.addEventListener('click', () => this.quit());
    this.timer = null;
    this.advanceTimer = null;
    this.answerable = false;
    this.session = 0; // bumps on every open/quit so late responses are ignored
    engine.bus.on('arena:open', (info) => this.open(info));
    engine.bus.on('state:change', ({ to }) => { if (to === 'menu') this.reset(); });
    // Number keys 0-9 answer the puzzle on screen; H asks for a hint.
    keyTarget.addEventListener('keydown', (e) => {
      if (this.root.hidden) return;
      const trivia = this.question && this.question.type === 'trivia';
      if (this.answerable && (trivia ? /^[1-4]$/ : /^[0-9]$/).test(e.key)) {
        e.preventDefault();
        this.submit(Number(e.key));
      } else if (this.answerable && (e.key === 'h' || e.key === 'H') && this.hintButton && !this.hintButton.disabled) {
        this.hintButton.click();
      }
    });
  }

  // ---- Intro ----------------------------------------------------------------

  async open({ kind = 'level', wave }) {
    this.reset();
    const session = this.session;
    Object.assign(this, { kind, wave, arena: null, reward: null, busy: false, status: null });
    this.title.textContent = kind === 'boss' ? 'THE MOTHERSHIP' : `LEVEL ${wave}`;
    this.subtitle.textContent = kind === 'boss'
      ? 'Final battle: every correct answer breaks one of its 10 shield layers.'
      : 'Solve the Banana puzzles to power Earth\'s defence cannon.';
    this.showLoading('Loading the level…');
    try {
      const rules = await this.api(`/api/challenges/rules?kind=${kind}&wave=${wave}&difficulty=${this.getDifficulty()}`);
      if (session !== this.session) return;
      this.rules = rules;
      this.title.textContent = kind === 'boss' ? 'THE MOTHERSHIP' : `LEVEL ${wave} · ${rules.name.toUpperCase()}`;
      this.renderIntro();
    } catch (err) {
      if (session === this.session) this.showError(err.message, () => this.open({ kind, wave }));
    }
  }

  renderIntro() {
    const { rules } = this;
    const isBoss = rules.kind === 'boss';
    const start = el('button', { class: 'btn primary', type: 'button', onclick: () => this.start() },
      isBoss ? 'Face the Mothership' : 'Start the level');
    const hintRule = rules.hints === 0
      ? 'No hints in this stage.'
      : `${rules.hints} hint${rules.hints > 1 ? 's' : ''} for the whole level (key H)${rules.hintPenalty ? ` - each costs ${rules.hintPenalty} points` : ''}.`;
    this.body.replaceChildren(
      el('p', { class: 'reward-preview' }, rules.preview),
      el('ol', { class: 'arena-instructions' },
        el('li', {}, 'Each picture is a real Banana puzzle from the live Banana API: find the number hidden behind the banana.'),
        el('li', {}, 'Answer with the 0-9 buttons or your keyboard. One answer per puzzle.'),
        el('li', {}, `You have ${rules.timeLimitSeconds} seconds per puzzle - faster answers score more. ${hintRule}`),
        isBoss
          ? el('li', {}, `Break all ${rules.targetCorrect} shield layers before Earth loses its ${rules.lives} lives.`)
          : el('li', {}, `${rules.questions} aliens, one per puzzle. Destroy at least ${rules.passCorrect} of them (answer ${rules.passCorrect} of ${rules.questions} correctly) to pass - every wrong answer costs Earth one of its ${rules.lives} lives.`),
        el('li', {}, 'Correct answers in a row multiply your points: x2 from 3 in a row, x3 from 5 in a row.')),
      isBoss ? null : el('p', { class: 'arena-abilities' },
        `Answer streaks unlock abilities for the bonus rounds: ${rules.streakAbilities.map((a) => `${a.streak} in a row = ${a.name}`).join(' · ')}`),
      el('p', { class: 'arena-note' }, rules.note),
      start,
    );
    start.focus();
  }

  async start() {
    if (this.busy) return;
    this.busy = true;
    const session = this.session;
    this.showLoading('Opening the level…');
    try {
      const body = { kind: this.kind, wave: this.wave, difficulty: this.getDifficulty() };
      const gameSessionId = this.getGameSessionId();
      if (gameSessionId) body.gameSessionId = gameSessionId;
      const arena = await this.api('/api/challenges', { method: 'POST', body });
      if (session !== this.session) return;
      this.arena = arena;
      this.busy = false;
      await this.loadQuestion();
    } catch (err) {
      this.busy = false;
      if (session === this.session) this.showError(err.message, () => this.start());
    }
  }

  // ---- Puzzles ---------------------------------------------------------------

  async loadQuestion() {
    const session = this.session;
    this.clearAdvance();
    this.showLoading('Fetching a puzzle from the Banana API…');
    try {
      const question = await this.api(`/api/challenges/${this.arena.arenaId}/question`);
      if (session !== this.session) return;
      this.question = question;
      this.renderQuestion();
    } catch (err) {
      if (session !== this.session) return;
      // 409 = the level is already over (e.g. answered in another tab).
      if (err.status === 409) this.claim();
      else this.showError(err.message, () => this.loadQuestion());
    }
  }

  statusBar(q) {
    const isBoss = this.kind === 'boss';
    const progress = isBoss
      ? `SHIELD LAYERS ${q.targetCorrect - q.correct}/${q.targetCorrect}`
      : `PUZZLE ${q.questionNumber} OF ${q.maxQuestions}`;
    const multiplier = q.streak >= 5 ? 3 : q.streak >= 3 ? 2 : 1;
    return el('div', { class: 'arena-progress' },
      el('strong', {}, progress),
      el('span', { class: 'lives', title: "Earth's shield" }, `Earth ${hearts(q.livesLeft, this.arena.lives)}`),
      el('span', { class: 'streak' }, `Streak ${q.streak}${multiplier > 1 ? ` (x${multiplier})` : ''}`),
      el('span', { class: 'points' }, `${q.points.toLocaleString()} pts`),
      q.type === 'trivia'
        ? el('span', { class: 'badge backup', title: 'The Banana API is unavailable, so a backup question is used' },
          `Backup: Open Trivia DB${q.latencyMs ? ` · ${q.latencyMs} ms` : ''}`)
        : el('span', { class: 'badge live' }, `Live Banana API · ${q.latencyMs} ms`));
  }

  // The answer choices: 0-9 for a Banana puzzle, options 1-4 for a backup
  // Open Trivia DB question.
  answerButtons(q) {
    if (q.type === 'trivia') {
      return q.options.map((option, i) => el('button', {
        class: 'trivia-option', type: 'button', 'data-digit': i + 1, 'aria-label': `Answer ${i + 1}: ${option}`,
        onclick: () => this.submit(i + 1),
      }, el('strong', {}, `${i + 1}`), ` ${option}`));
    }
    return Array.from({ length: 10 }, (_, digit) => el('button', {
      class: 'digit', type: 'button', 'data-digit': digit, 'aria-label': `Answer ${digit}`,
      onclick: () => this.submit(digit),
    }, String(digit)));
  }

  renderQuestion() {
    const q = this.question;
    const isTrivia = q.type === 'trivia';
    const buttons = this.answerButtons(q);
    const hintText = el('p', { class: 'arena-hint', 'aria-live': 'polite' });
    this.hintButton = q.hintAvailable
      ? el('button', { class: 'btn small', type: 'button', onclick: () => this.useHint(this.hintButton, hintText) },
        `Hint (${q.hintsLeft} left${this.rules && this.rules.hintPenalty ? `, -${this.rules.hintPenalty} pts` : ''})`)
      : null;
    this.timerBar = el('div', { class: 'arena-timer-fill' });
    this.timerText = el('span', { class: 'arena-timer-text' });

    this.body.replaceChildren(
      this.statusBar(q),
      el('div', { class: 'arena-timer' }, this.timerBar, this.timerText),
      ...(isTrivia
        ? [
          el('p', { class: 'arena-note' }, 'The Banana API is unavailable right now, so this is a backup maths question.'),
          el('p', { class: 'trivia-question' }, q.question),
          el('div', { class: 'trivia-options', role: 'group', 'aria-label': 'Answer options 1 to 4' }, buttons),
          el('p', { class: 'trivia-credit' }, `${q.attribution.text} - `,
            el('a', { href: q.attribution.url, target: '_blank', rel: 'noopener noreferrer' }, 'opentdb.com')),
        ]
        : [
          el('img', { class: 'arena-puzzle', src: q.image, alt: 'Banana mathematics puzzle: find the number hidden behind the banana' }),
          el('p', { class: 'arena-ask' }, 'What number is hidden behind the banana?'),
          el('div', { class: 'digit-pad', role: 'group', 'aria-label': 'Answer buttons 0 to 9' }, buttons),
        ]),
      this.hintButton,
      hintText,
    );
    this.answerable = true;
    buttons[0].focus();
    this.startTimer(q.secondsRemaining, q.timeLimitSeconds);
  }

  startTimer(secondsRemaining, total) {
    this.stopTimer();
    const deadline = Date.now() + secondsRemaining * 1000;
    const tick = () => {
      const left = Math.max(0, (deadline - Date.now()) / 1000);
      this.timerBar.style.width = `${(left / total) * 100}%`;
      this.timerBar.classList.toggle('low', left < 5);
      this.timerText.textContent = `${Math.ceil(left)}s`;
      if (left <= 0) this.submit(null); // time's up: counts as a wrong answer
    };
    tick();
    this.timer = setInterval(tick, 200);
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async useHint(button, output) {
    button.disabled = true;
    try {
      const { hint, hintsLeft, penalty } = await this.api(`/api/challenges/${this.arena.arenaId}/hint`, { method: 'POST' });
      output.textContent = `Hint: ${hint}${penalty ? ` (-${penalty} points)` : ''} · ${hintsLeft} left`;
    } catch (err) {
      output.textContent = err.message;
    }
  }

  // One submission per puzzle: `busy` blocks double clicks and key spam,
  // and the server rejects duplicates as well.
  async submit(answer) {
    if (this.busy || !this.answerable) return;
    const session = this.session;
    this.busy = true;
    this.answerable = false;
    this.stopTimer();
    this.body.querySelectorAll('button').forEach((n) => { n.disabled = true; });
    try {
      const result = await this.api(`/api/challenges/${this.arena.arenaId}/answer`, {
        method: 'POST', body: { questionIndex: this.question.questionIndex, answer },
      });
      if (session !== this.session) return;
      this.busy = false;
      this.engine.onPuzzleAnswer(result); // cannon fires / fleet strikes Earth
      this.renderFeedback(result);
    } catch (err) {
      this.busy = false;
      if (session !== this.session) return;
      if (err.status === 409) this.loadQuestion();
      else this.showError(err.message, () => { this.answerable = true; this.submit(answer); });
    }
  }

  // Short feedback, then the game moves on by itself (or on a click).
  renderFeedback(result) {
    const next = () => (result.completed ? this.claim() : this.loadQuestion());
    let heading;
    let detail;
    if (result.correct) {
      heading = el('h3', { class: 'feedback correct' }, `✔ Correct! +${result.pointsEarned.toLocaleString()} points`);
      detail = el('p', {}, this.kind === 'boss' ? 'A shield layer of the Mothership breaks!' : 'Earth\'s cannon destroys an alien ship!');
    } else {
      heading = el('h3', { class: 'feedback wrong' }, result.timedOut ? '⏱ Time ran out' : '✖ Not quite');
      const q = this.question;
      const answer = q && q.type === 'trivia' ? `option ${result.correctAnswer} (${q.options[result.correctAnswer - 1]})` : result.correctAnswer;
      detail = el('p', {}, `The answer was ${answer}. The aliens strike Earth's shield: ${hearts(result.livesLeft, result.livesLeft + result.wrongCount)}`);
    }
    const button = el('button', { class: 'btn primary', type: 'button', onclick: () => { this.clearAdvance(); next(); } },
      result.completed ? 'See the result' : 'Next puzzle');
    this.body.replaceChildren(
      heading,
      detail,
      result.streak >= 2 ? el('p', { class: 'streak' }, `🔥 ${result.streak} in a row`) : null,
      button,
    );
    button.focus();
    this.clearAdvance();
    this.advanceTimer = setTimeout(() => { this.advanceTimer = null; next(); }, result.correct ? this.feedbackMs.correct : this.feedbackMs.wrong);
  }

  clearAdvance() {
    if (this.advanceTimer) clearTimeout(this.advanceTimer);
    this.advanceTimer = null;
  }

  // ---- Result ----------------------------------------------------------------

  async claim() {
    if (this.busy) return;
    const session = this.session;
    this.busy = true;
    this.clearAdvance();
    this.showLoading('Checking your answers…');
    try {
      const reward = await this.api(`/api/challenges/${this.arena.arenaId}/claim`, { method: 'POST' });
      if (session !== this.session) return;
      this.reward = reward;
      this.engine.applyArenaRewards(this.arena.arenaId, reward);
      this.busy = false;
      this.renderResults();
    } catch (err) {
      this.busy = false;
      if (session === this.session) this.showError(err.message, () => this.claim());
    }
  }

  renderResults() {
    const { reward } = this;
    const isBoss = reward.kind === 'boss';
    let verdict;
    if (reward.passed) {
      verdict = isBoss
        ? el('p', { class: 'unlock' }, '🛸 MOTHERSHIP DESTROYED - EARTH IS SAFE!')
        : el('p', { class: 'unlock' }, `LEVEL ${reward.wave} CLEARED ${stars(reward.stars)}`);
    } else {
      verdict = el('p', { class: 'feedback wrong' }, "EARTH'S SHIELD HAS FALLEN");
    }
    let label;
    if (!reward.passed) label = 'See final score';
    else if (isBoss) label = 'Claim victory';
    else label = 'Start the bonus round';

    this.title.textContent = isBoss ? 'THE MOTHERSHIP' : `LEVEL ${reward.wave} · ${reward.name.toUpperCase()}`;
    const button = el('button', { class: 'btn primary', type: 'button', onclick: () => this.close() }, label);
    this.body.replaceChildren(
      verdict,
      el('p', { class: 'arena-score' }, `${reward.correct} / ${reward.total}`),
      el('p', { class: 'arena-note' }, `Best streak: ${reward.bestStreak} · Earth lives left: ${hearts(reward.livesLeft, reward.livesLeft + reward.wrong)}`),
      el('ul', { class: 'rewards earned' }, describeReward(reward).map((t) => el('li', {}, t))),
      reward.passed && !isBoss ? el('p', { class: 'arena-note' }, 'Bonus round: 30 seconds of shooting. More stars = faster fire. It cannot cost you the game.') : null,
      button,
    );
    button.focus();
  }

  close() {
    this.reset();
    this.engine.finishArena();
  }

  quit() {
    this.reset();
    this.engine.quitToMenu();
  }

  // Stops timers and ignores any request still on its way.
  reset() {
    this.session += 1;
    this.stopTimer();
    this.clearAdvance();
    this.answerable = false;
    this.busy = false;
    this.hintButton = null;
  }

  // ---- Shared views ------------------------------------------------------------

  showLoading(message) {
    this.answerable = false;
    this.body.replaceChildren(el('div', { class: 'arena-loading' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), message));
  }

  // The puzzles ARE the game, so there is no "continue without" here: the
  // player can retry, or quit to the menu (the game is saved as abandoned).
  showError(message, retry) {
    this.stopTimer();
    this.clearAdvance();
    this.answerable = false;
    this.body.replaceChildren(
      el('p', { class: 'feedback wrong' }, message),
      el('div', { class: 'arena-actions' },
        el('button', { class: 'btn primary', type: 'button', onclick: retry }, 'Retry'),
        el('button', { class: 'btn', type: 'button', onclick: () => this.quit() }, 'Quit to menu')),
    );
  }
}
