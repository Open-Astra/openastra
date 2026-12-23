import { Router } from "express";
import { z } from "zod";
import { negotiateBestAgent, getAgentCapabilities } from "../../agents/capability-negotiator.js";
import { listAgentsForWorkspace } from "../../agents/config-store.js";
import { getAllAgentConfigs } from "../../config/agents.js";
import type { WorkspaceAwareRequest } from "../middleware/workspace.js";

const MatchBody = z.object({
  requiredTools: z.array(z.string()).default([]),
  requiredSkills: z.array(z.string()).default([]),
});

const visibleAgents = (req: unknown) =>
  listAgentsForWorkspace(getAllAgentConfigs().values(), (req as WorkspaceAwareRequest).workspace?.workspaceId);

export function createCapabilityMatchRouter(): Router {
  const router = Router();

  // POST /agents/match — find best agent for required tools/skills
  router.post("/agents/match", async (req, res) => {
    const body = MatchBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues });
      return;
    }
    const result = negotiateBestAgent(await visibleAgents(req), body.data.requiredTools, body.data.requiredSkills);
    if (!result || result.missingTools.length > 0 || result.missingSkills.length > 0) {
      res.status(404).json({
        error: "No agent fully satisfies the required tools/skills",
        bestPartialMatch: result ?? null,
      });
      return;
    }
    res.json(result);
  });

  // GET /agents/capabilities: the caller's agents with their capabilities
  router.get("/agents/capabilities", async (req, res) => {
    res.json({ agents: (await visibleAgents(req)).map(getAgentCapabilities) });
  });

  // GET /agents/:agentId/capabilities: tools and skills of one agent
  router.get("/agents/:agentId/capabilities", async (req, res) => {
    const config = (await visibleAgents(req)).find((a) => a.id === req.params.agentId);
    if (!config) { res.status(404).json({ error: "Agent not found" }); return; }
    res.json(getAgentCapabilities(config));
  });

  return router;
}
