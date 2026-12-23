import { Router } from "express";
import { z } from "zod";
import { getWhisperChain, getSessionWhisper, recordWhisper } from "../../agents/whisper-chain.js";
import type { WorkspaceAwareRequest } from "../middleware/workspace.js";
import { belongsToWorkspace, requireOwned } from "../middleware/ownership.js";

const RecordWhisperBody = z.object({
  rootSessionId: z.string().uuid(),
  sessionId: z.string().uuid(),
  whisper: z.string().min(1),
  agentId: z.string().min(1),
  parentSessionId: z.string().optional(),
  depth: z.number().int().min(0).optional(),
});

export function createWhisperChainRouter(): Router {
  const router = Router();

  router.get("/:rootSessionId", requireOwned("session", "rootSessionId"), async (req, res) => {
    const { workspaceId } = (req as unknown as WorkspaceAwareRequest).workspace;
    if (!workspaceId) return res.status(400).json({ error: "workspace required" });

    const chain = await getWhisperChain(req.params["rootSessionId"] as string);
    res.json(chain);
  });

  router.get("/session/:sessionId/whisper", requireOwned("session", "sessionId"), async (req, res) => {
    const { workspaceId } = (req as unknown as WorkspaceAwareRequest).workspace;
    if (!workspaceId) return res.status(400).json({ error: "workspace required" });

    const whisper = await getSessionWhisper(req.params["sessionId"] as string);
    res.json({ whisper });
  });

  router.post("/", async (req, res) => {
    const { workspaceId } = (req as unknown as WorkspaceAwareRequest).workspace;
    if (!workspaceId) return res.status(400).json({ error: "workspace required" });

    const parsed = RecordWhisperBody.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const { rootSessionId, sessionId, whisper, agentId, parentSessionId, depth } = parsed.data;
    for (const id of new Set([rootSessionId, sessionId])) {
      if (!(await belongsToWorkspace("session", id, workspaceId))) return res.status(404).json({ error: "Session not found" });
    }
    await recordWhisper(rootSessionId, sessionId, whisper, agentId, parentSessionId, depth ?? 0);
    res.json({ ok: true });
  });

  return router;
}
