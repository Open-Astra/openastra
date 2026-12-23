-- Migration 190: Query schema normalization for deduplication
-- query_schemas is created in 149 with the columns that
-- src/cache/schema-dedup.ts reads and writes; this adds the age index.

CREATE INDEX IF NOT EXISTS idx_query_schemas_created ON query_schemas(created_at DESC);
