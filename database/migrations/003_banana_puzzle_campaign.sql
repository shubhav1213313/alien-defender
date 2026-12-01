-- Banana puzzle campaign (2026-12-01)
-- The Banana API puzzles are now the main game: five levels of 10 puzzles
-- and a Mothership boss beaten by solving puzzles. Shooting is only a short
-- bonus round between levels.
--   level - one puzzle level (wave = level number 1-5)
--   boss  - the final Mothership puzzle battle (wave = 5)
-- Older kinds stay in the ENUM so existing rows remain valid.
ALTER TABLE quiz_attempts
  MODIFY COLUMN kind ENUM('wave', 'bonus', 'special', 'level', 'boss') NOT NULL DEFAULT 'level',
  ADD COLUMN best_streak TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER total,
  ADD COLUMN points INT UNSIGNED NOT NULL DEFAULT 0 AFTER best_streak;

-- Puzzle-themed trophies (ids are kept so unlocked trophies stay linked).
UPDATE achievements SET name = 'First Solve', icon = '🍌',
  description = 'Solve your first Banana puzzle.' WHERE id = 'first_blood';
UPDATE achievements SET name = 'Puzzle Hunter', icon = '🧩',
  description = 'Solve 100 Banana puzzles in total.' WHERE id = 'alien_hunter';
UPDATE achievements SET name = 'Level Survivor',
  description = 'Clear all five puzzle levels in a single game.' WHERE id = 'wave_survivor';
UPDATE achievements SET description = 'Break all 10 shield layers of the Mothership.' WHERE id = 'boss_slayer';
UPDATE achievements SET name = 'Streak Master',
  description = 'Answer 7 Banana puzzles correctly in a row.' WHERE id = 'combo_master';
UPDATE achievements SET name = 'Perfect Level',
  description = 'Score 10/10 in a puzzle level.' WHERE id = 'perfect_quiz';
UPDATE achievements SET description = 'Solve 250 Banana puzzles in total.' WHERE id = 'knowledge_master';
UPDATE achievements SET description = 'Defeat the Mothership on Hard without a single wrong answer.'
  WHERE id = 'legendary_defender';
UPDATE achievements SET description = 'Unlock VOID STORM with a streak of 10 correct answers.'
  WHERE id = 'storm_caller';
