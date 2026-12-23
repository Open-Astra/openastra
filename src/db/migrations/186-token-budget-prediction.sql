-- Migration 186: Token budget prediction and estimation
-- token_estimates itself is created in 149 with the columns that
-- src/inference/token-budget-predictor.ts reads and writes.

ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS estimated_token_rate numeric(5,2) DEFAULT 0.00;
