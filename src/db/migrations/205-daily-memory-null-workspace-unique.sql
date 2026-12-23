-- 205: one daily_memory row per user/day outside a workspace too.
-- NULL workspace ids counted as distinct, so ON CONFLICT never matched for
-- personal memory and every write added a row. Merge those rows, then make the
-- constraint treat NULLs as equal (Postgres 15+).

WITH ranked AS (
  SELECT id, user_id, date,
         ROW_NUMBER() OVER (PARTITION BY user_id, date ORDER BY updated_at, id) AS rn
  FROM daily_memory
  WHERE workspace_id IS NULL
), merged AS (
  SELECT r.user_id, r.date, jsonb_agg(e.entry ORDER BY r.rn, e.ord) AS entries,
         bool_or(d.pinned) AS pinned
  FROM ranked r
  JOIN daily_memory d ON d.id = r.id
  CROSS JOIN LATERAL jsonb_array_elements(d.entries) WITH ORDINALITY AS e(entry, ord)
  GROUP BY r.user_id, r.date
  HAVING COUNT(DISTINCT r.id) > 1
)
UPDATE daily_memory d
SET entries = m.entries, pinned = m.pinned
FROM ranked r
JOIN merged m ON m.user_id = r.user_id AND m.date = r.date
WHERE d.id = r.id AND r.rn = 1;

DELETE FROM daily_memory d
USING (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id, date ORDER BY updated_at, id) AS rn
  FROM daily_memory
  WHERE workspace_id IS NULL
) r
WHERE d.id = r.id AND r.rn > 1;

ALTER TABLE daily_memory
  DROP CONSTRAINT IF EXISTS daily_memory_user_id_workspace_id_date_key;
ALTER TABLE daily_memory
  ADD CONSTRAINT daily_memory_user_id_workspace_id_date_key
  UNIQUE NULLS NOT DISTINCT (user_id, workspace_id, date);
