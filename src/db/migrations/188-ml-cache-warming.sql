-- Migration 188: ML-driven cache warming patterns
-- cache_access_patterns is created in 149 with the columns that
-- src/cache/ml-cache-warmer.ts reads and writes; this adds the recency index.

CREATE INDEX IF NOT EXISTS idx_cache_patterns_last_access
  ON cache_access_patterns(agent_id, last_accessed_at DESC);
