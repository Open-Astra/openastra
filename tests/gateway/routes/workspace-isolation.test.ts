import express, { type RequestHandler, type Router } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every row in this database belongs to someone else's workspace: scoped
// queries match nothing, and unscoped ones return the other tenant's row.
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../../src/config/postgres.js", () => ({ getPool: () => ({ query }) }));

import { createAgentDebuggerRouter } from "../../../src/gateway/routes/agent-debugger.js";
import { createAgentMessagesRouter } from "../../../src/gateway/routes/agent-messages.js";
import { createEphemeralMemoryRouter } from "../../../src/gateway/routes/ephemeral-memory.js";
import { createLiaisonsRouter } from "../../../src/gateway/routes/liaisons.js";
import { createOnboardingProtocolRouter } from "../../../src/gateway/routes/onboarding-protocol.js";
import { createPeerLearningRouter } from "../../../src/gateway/routes/peer-learning.js";
import { createReplayRouter } from "../../../src/gateway/routes/replay.js";
import { createTeamOptimizerRouter } from "../../../src/gateway/routes/team-optimizer.js";
import { createWhisperChainRouter } from "../../../src/gateway/routes/whisper-chain.js";

const ID = "11111111-1111-4111-8111-111111111111";
const theirs = {
  id: ID, workspace_id: "theirs", workspaceId: "theirs", debug_session_id: ID, steps: [], status: "in_progress",
  recommended_agents: [], reasoning: [], whisper: "secret", key: "k", value: "secret",
};

let server: Server | undefined;
beforeEach(() => {
  query.mockReset().mockImplementation(async (sql: string) =>
    /workspace_id = \$|user_id = \$/.test(sql) ? { rows: [], rowCount: 0 } : { rows: [theirs], rowCount: 1 });
});
afterEach(() => { server?.close(); });

const cases: Array<[string, () => Router, string, string, unknown?]> = [
  ["liaison", createLiaisonsRouter, "GET", `/liaisons/${ID}`],
  ["liaison handoffs", createLiaisonsRouter, "GET", `/liaisons/${ID}/handoffs`],
  ["liaison handoff write", createLiaisonsRouter, "POST", `/liaisons/${ID}/handoffs`, { fromTeam: "a", toTeam: "b", summary: "c" }],
  ["onboarding", createOnboardingProtocolRouter, "GET", `/agent-onboarding/${ID}`],
  ["onboarding step", createOnboardingProtocolRouter, "POST", `/agent-onboarding/${ID}/steps/x/complete`],
  ["team recommendation", createTeamOptimizerRouter, "GET", `/team-optimizer/history/${ID}`],
  ["peer learning", createPeerLearningRouter, "POST", `/peer-learning/${ID}/apply`],
  ["agent message", createAgentMessagesRouter, "POST", `/${ID}/read`],
  ["debug snapshots", createAgentDebuggerRouter, "GET", `/${ID}/snapshots`],
  ["debug snapshot", createAgentDebuggerRouter, "GET", `/snapshots/${ID}`],
  ["replay runs", createReplayRouter, "GET", `/${ID}/replays`],
  ["whisper chain", createWhisperChainRouter, "GET", `/${ID}`],
  ["whisper", createWhisperChainRouter, "GET", `/session/${ID}/whisper`],
  ["whisper write", createWhisperChainRouter, "POST", "/", { rootSessionId: ID, sessionId: ID, whisper: "x", agentId: "a" }],
  ["session memory", createEphemeralMemoryRouter, "GET", `/sessions/${ID}/ephemeral`],
  ["session memory write", createEphemeralMemoryRouter, "PUT", `/sessions/${ID}/ephemeral/k`, { value: 1 }],
];

describe("another workspace's records", () => {
  it.each(cases)("%s is not found", async (_name, router, method, path, body) => {
    const app = express();
    const auth: RequestHandler = (req, _res, next) => {
      Object.assign(req, { uid: "me", workspace: { workspaceId: "mine", role: "owner" } });
      next();
    };
    app.use(express.json(), auth, router());
    server = await new Promise<Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("secret");
  });
});
