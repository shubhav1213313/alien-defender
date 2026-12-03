-- Shorter first level (2026-12-03)
-- Level 1 is now 5 puzzles (5 aliens) on every difficulty; destroy at
-- least 3 to pass. Levels 2-5 stay at 10 puzzles. The Perfect Level trophy
-- therefore means "every puzzle of a level correct" (5/5 or 10/10).
UPDATE achievements SET description = 'Answer every puzzle of a level correctly (5/5 in level 1, 10/10 later).'
  WHERE id = 'perfect_quiz';
