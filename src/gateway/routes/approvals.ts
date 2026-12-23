import { Router, type Request, type RequestHandler, type Response } from "express";
import type { WorkspaceAwareRequest } from "../middleware/workspace.js";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import { requireRole } from "../middleware/rbac.js";
import { getPool } from "../../config/postgres.js";

// A run outside any workspace belongs to the person who started it, so they
// approve it themselves. Inside a workspace it takes an editor.
const editorOnly = requireRole("editor");
const reviewerRole: RequestHandler = (req, res, next) => {
  if ((req as WorkspaceAwareRequest).workspace?.workspaceId) return editorOnly(req, res, next);
  next();
};

const SCOPE = "(workspace_id = $3::uuid OR ($3::uuid IS NULL AND workspace_id IS NULL AND user_id = $1))";

export function createApprovalsRouter(): Router {
  const router = Router();

  // GET /approvals — list approval requests for workspace
  router.get("/", async (req: Request, res: Response) => {
    const workspace = (req as WorkspaceAwareRequest).workspace;
    const workspaceId = workspace?.workspaceId;
    const status = req.query["status"] as string | undefined;
    const validStatuses = ["pending", "approved", "rejected", "expired"];
    if (status && !validStatuses.includes(status)) {
      res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(", ")}` });
      return;
    }

    try {
      // Without a workspace: only the caller's own personal requests.
      const conditions = workspaceId ? ["workspace_id = $1"] : ["workspace_id IS NULL AND user_id = $1"];
      const values: unknown[] = [workspaceId ?? (req as unknown as AuthenticatedRequest).uid];
      let paramIdx = 2;

      if (status) {
        conditions.push(`status = $${paramIdx++}`);
        values.push(status);
      }

      const { rows } = await getPool().query(
        `SELECT id, workspace_id, session_id, agent_id, uid, tool_name, tool_args, status,
                expires_at, resolved_by AS reviewed_by, resolved_at AS reviewed_at, created_at
         FROM approval_requests
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC
         LIMIT 100`,
        values,
      );

      res.json({ approvals: rows });
    } catch (err) {
      console.error("[approvals] List:", err);
      res.status(500).json({ error: "Failed to list approval requests" });
    }
  });

  // POST /approvals/:id/approve
  router.post("/:id/approve", reviewerRole, async (req: Request, res: Response) => {
    const workspace = (req as WorkspaceAwareRequest).workspace;
    const workspaceId = workspace?.workspaceId;
    const uid = (req as unknown as AuthenticatedRequest).uid as string | undefined;
    if (!uid) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    try {
      const { rowCount } = await getPool().query(
        `UPDATE approval_requests
         SET status = 'approved', resolved_by = $1, resolved_at = NOW()
         WHERE id = $2 AND ${SCOPE} AND status = 'pending'`,
        [uid, req.params["id"], workspaceId ?? null],
      );

      if ((rowCount ?? 0) === 0) {
        res.status(404).json({ error: "Approval request not found or not pending" });
        return;
      }

      res.json({ message: "Approval granted" });
    } catch (err) {
      console.error("[approvals] Approve:", err);
      res.status(500).json({ error: "Failed to approve request" });
    }
  });

  // POST /approvals/:id/reject
  router.post("/:id/reject", reviewerRole, async (req: Request, res: Response) => {
    const workspace = (req as WorkspaceAwareRequest).workspace;
    const workspaceId = workspace?.workspaceId;
    const uid = (req as unknown as AuthenticatedRequest).uid as string | undefined;
    if (!uid) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    try {
      const { rowCount } = await getPool().query(
        `UPDATE approval_requests
         SET status = 'rejected', resolved_by = $1, resolved_at = NOW()
         WHERE id = $2 AND ${SCOPE} AND status = 'pending'`,
        [uid, req.params["id"], workspaceId ?? null],
      );

      if ((rowCount ?? 0) === 0) {
        res.status(404).json({ error: "Approval request not found or not pending" });
        return;
      }

      res.json({ message: "Approval rejected" });
    } catch (err) {
      console.error("[approvals] Reject:", err);
      res.status(500).json({ error: "Failed to reject request" });
    }
  });

  return router;
}
