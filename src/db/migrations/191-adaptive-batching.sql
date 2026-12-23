-- Migration 191: Adaptive batch sizing metrics
-- batch_metrics is created in 149 with the columns that
-- src/inference/adaptive-batcher.ts reads and writes; this adds the size index.

CREATE INDEX IF NOT EXISTS idx_batch_metrics_agent_size ON batch_metrics(agent_id, batch_size);
