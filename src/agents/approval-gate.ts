import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { getPool } from "../config/postgres.js";
import { createLogger } from "../utils/logger.js";
import { getEventBus } from "../events/index.js";

const log = createLogger("approval-gate");

// ── Asking the person ───────────────────────────────────────────────
// Every request can be answered through the approvals API. A surface with
// the person right there (a chat, a terminal) also supplies a prompter.

export interface ApprovalPrompt {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  timeoutMs: number;
}

/**
 * Returns the answer, or, when the answer will arrive later through the
 * approval_requests row, a function to call once the request is settled.
 */
export type ApprovalPrompter = (prompt: ApprovalPrompt) => Promise<boolean | (() => void)>;

const scopedPrompter = new AsyncLocalStorage<ApprovalPrompter>();
let processPrompter: ApprovalPrompter | undefined;

/** Ask through `prompter` for everything `fn` runs, sub-agents included. */
export function withApprovalPrompter<T>(prompter: ApprovalPrompter, fn: () => Promise<T>): Promise<T> {
  return scopedPrompter.run(prompter, fn);
}

/** For single-user processes such as the CLI. */
export function setApprovalPrompter(prompter: ApprovalPrompter | undefined): void {
  processPrompter = prompter;
}

export async function requestApproval(
  toolName: string,
  args: Record<string, unknown>,
  ctx: { uid: string; agentId: string; sessionId: string; workspaceId?: string },
  opts: { timeoutMs?: number } = {},
): Promise<boolean> {
  const id = randomUUID();
  const timeoutMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 30_000;
  const prompter = scopedPrompter.getStore() ?? processPrompter;

  // The CLI has no approvals API, so the terminal is the only place to ask.
  if (process.env.ASTRA_STANDALONE) {
    if (process.env.ASTRA_AUTO_APPROVE === "true") return true;
    if (prompter) return (await prompter({ id, toolName, args, timeoutMs })) === true;
    log.warn(`Denied ${toolName}: nobody to ask. Set ASTRA_AUTO_APPROVE=true to run unattended.`);
    return false;
  }

  const pool = getPool();

  // user_id and action are NOT NULL in the base table (migration 013); uid /
  // tool_name / tool_args were added in 048. Populate both generations so the
  // row is visible to every approvals API. If the request cannot be recorded
  // nobody can approve it, so the tool call is rejected (fail closed).
  try {
    await pool.query(
      `INSERT INTO approval_requests
         (id, workspace_id, session_id, agent_id, user_id, uid, action, tool_name, tool_args, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $6, $7, 'pending', NOW() + ($8::double precision / 1000) * INTERVAL '1 second')`,
      [id, ctx.workspaceId ?? null, ctx.sessionId, ctx.agentId, ctx.uid, toolName, JSON.stringify(args), timeoutMs],
    );
  } catch (err) {
    log.error(`Could not record approval request for tool=${toolName}: ${(err as Error).message}`);
    return false;
  }

  getEventBus().emit("approval.requested" as any, {
    approvalId: id,
    toolName,
    args,
    uid: ctx.uid,
    agentId: ctx.agentId,
    sessionId: ctx.sessionId,
    workspaceId: ctx.workspaceId,
    timestamp: Date.now(),
  });

  log.info(`Approval requested id=${id} tool=${toolName} uid=${ctx.uid}`);

  let settled: (() => void) | undefined;
  try {
    const answer = await prompter?.({ id, toolName, args, timeoutMs });
    if (typeof answer === "boolean") {
      await pool.query(
        `UPDATE approval_requests SET status = $2, resolved_by = $3, resolved_at = NOW()
         WHERE id = $1 AND status = 'pending'`,
        [id, answer ? "approved" : "rejected", ctx.uid],
      );
    } else {
      settled = answer;
    }
  } catch (err) {
    log.warn(`Could not ask in chat for approval id=${id}: ${(err as Error).message}`);
  }

  try {
    return await waitForDecision(id, toolName, timeoutMs);
  } finally {
    settled?.();
  }
}

async function waitForDecision(id: string, toolName: string, timeoutMs: number): Promise<boolean> {
  const pool = getPool();
  // Poll for approval (1 second interval)
  const timeout = Date.now() + timeoutMs;
  while (Date.now() < timeout) {
    await new Promise((r) => setTimeout(r, 1000));
    const result = await pool.query<{ status: string }>(
      `SELECT status FROM approval_requests WHERE id = $1`,
      [id],
    );
    const status = result.rows[0]?.status;
    if (status === "approved") {
      getEventBus().emit("approval.resolved" as any, { approvalId: id, status: "approved", timestamp: Date.now() });
      return true;
    }
    if (status === "rejected" || status === "denied" || status === "expired") {
      getEventBus().emit("approval.resolved" as any, { approvalId: id, status: "rejected", timestamp: Date.now() });
      return false;
    }
  }

  // Timeout — mark as expired
  await pool.query(`UPDATE approval_requests SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [id]);
  log.warn(`Approval request expired id=${id} tool=${toolName}`);
  return false;
}
