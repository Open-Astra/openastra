-- 204: one billing_usage row per user/month even without a workspace.
-- UNIQUE(user_id, month, workspace_id) treats NULL workspaces as distinct, and
-- does not match the ON CONFLICT expression in src/billing/tracker.ts, so every
-- usage write failed and token budgets never saw any usage.

CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_usage_user_month_ws
  ON billing_usage (user_id, month, COALESCE(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid));
