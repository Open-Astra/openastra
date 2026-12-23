import { Router } from "express";
import { getTool, executeTool } from "../../tools/registry.js";
import { createStreamingContext } from "../../tools/streaming-result.js";
import type { ToolContext } from "../../tools/types.js";
import { platformAdmin } from "../middleware/platform-admin.js";
import { isToolPermitted, playgroundEnabled } from "./tool-playground.js";
import type { AuthenticatedRequest } from "../middleware/auth.js";
import type { WorkspaceAwareRequest } from "../middleware/workspace.js";
import { randomUUID } from "node:crypto";

export function createToolStreamRouter(): Router {
  const router = Router();

  // POST /tools/:toolName/stream — SSE endpoint for streaming tool execution.
  // Tools run with the operator's credentials and no agent in the loop, so this
  // is the tool playground with streaming, behind the same gate.
  router.post("/tools/:toolName/stream", playgroundEnabled(), platformAdmin(), async (req, res) => {
    const { toolName } = req.params as { toolName: string };
    if (!isToolPermitted(toolName)) {
      res.status(403).json({ error: `Tool "${toolName}" is not enabled for the playground` });
      return;
    }
    const tool = getTool(toolName);
    if (!tool) {
      res.status(404).json({ error: `Tool not found: ${toolName}` });
      return;
    }

    // Validate params
    const parsed = tool.parameters.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues });
      return;
    }

    const uid = (req as unknown as AuthenticatedRequest).uid;
    const workspaceId = (req as unknown as WorkspaceAwareRequest).workspace.workspaceId;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const baseCtx: ToolContext = {
      uid,
      sessionId: randomUUID(),
      agentId: "api",
      workspaceId: workspaceId ?? undefined,
    };

    const ctx = createStreamingContext(baseCtx, (event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    try {
      const result = await executeTool(
        { id: randomUUID(), name: toolName, arguments: JSON.stringify(parsed.data) },
        ctx,
        new Set([toolName]),
      );
      const outcome = result.error ? { error: result.error } : { result: result.content };
      res.write(`data: ${JSON.stringify({ done: true, ...outcome })}\n\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.write(`data: ${JSON.stringify({ done: true, error: msg })}\n\n`);
    } finally {
      res.end();
    }
  });

  return router;
}
