// Which achievements a finished game earns. Pure function, so every rule is
// easy to unit test. Puzzle achievements use quiz_attempts recorded by the
// server, never numbers sent by the browser.
//
//   result - this game's validated result
//   totals - lifetime stats INCLUDING this game (GameRepository.userStats)
//   quiz   - lifetime puzzle totals (QuizAttemptRepository.userTotals)
const RULES = {
  first_blood: ({ quiz }) => quiz.correct >= 1, // First Solve
  alien_hunter: ({ quiz }) => quiz.correct >= 100, // Puzzle Hunter
  wave_survivor: ({ result }) => result.wavesCleared >= 5, // Level Survivor
  boss_slayer: ({ result }) => result.bossDefeated,
  first_victory: ({ result }) => result.outcome === 'victory',
  combo_master: ({ quiz }) => quiz.bestStreak >= 7, // Streak Master
  perfect_quiz: ({ quiz }) => quiz.perfectLevels >= 1, // Perfect Level
  knowledge_master: ({ quiz }) => quiz.correct >= 250,
  hard_victory: ({ result, difficulty }) => result.outcome === 'victory' && difficulty === 'hard',
  legendary_defender: ({ quiz }) => quiz.flawlessHardBoss >= 1,
  storm_caller: ({ quiz }) => quiz.bestStreak >= 10,
};

function earnedAchievements(context) {
  return Object.keys(RULES).filter((id) => RULES[id](context));
}

module.exports = { earnedAchievements, ACHIEVEMENT_IDS: Object.keys(RULES) };
