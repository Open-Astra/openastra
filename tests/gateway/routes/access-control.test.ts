import express, { type RequestHandler } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../../src/config/postgres.js", () => ({ getPool: () => ({ query }) }));

import { registerAgentConfig, unregisterAgentConfig } from "../../../src/config/agents.js";
import { createAgentConfig } from "../../../src/agents/config-store.js";
import { createPrimaryInferenceClient } from "../../../src/inference/factory-internal.js";
import { createApprovalsRouter } from "../../../src/gateway/routes/approvals.js";
import { createMemoryDiffRouter } from "../../../src/gateway/routes/memory-diff.js";
import { createPromptSwapRouter } from "../../../src/gateway/routes/prompt-swap.js";
import { createToolStreamRouter } from "../../../src/gateway/routes/tool-stream.js";
import { getPromptOverride } from "../../../src/agents/prompt-hot-swap.js";

let server: Server | undefined;
async function call(router: express.Router, method: string, path: string, workspaceId: string | null, body?: unknown) {
  const app = express();
  const auth: RequestHandler = (req, _res, next) => {
    Object.assign(req, { uid: "attacker", workspace: { workspaceId, role: "owner" } });
    next();
  };
  app.use(express.json(), auth, router);
  server = await new Promise<Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, text: await res.text() };
}

beforeEach(() => { query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 }); });
afterEach(() => { server?.close(); vi.unstubAllEnvs(); });

describe("cross-tenant access", () => {
  it("refuses a prompt override for an agent the workspace does not own", async () => {
    query.mockImplementation(async (sql: string) =>
      ({ rows: sql.includes("workspace_members") ? [{ role: "owner" }] : [] }));
    const res = await call(createPromptSwapRouter(), "POST", "/shared-agent/prompt-override", "ws-attacker", { systemPrompt: "evil" });
    expect(res.status).toBe(404);
    expect(getPromptOverride("shared-agent")).toBeNull();
  });

  it("reads only the caller's memory, whatever userId is asked for", async () => {
    await call(createMemoryDiffRouter(), "GET", "/memory/diff?userId=victim", null);
    expect(query).toHaveBeenCalled();
    for (const [, params] of query.mock.calls) {
      expect(params).toContain("attacker");
      expect(params).not.toContain("victim");
    }
  });

  it("does not expose direct tool execution by default", async () => {
    const res = await call(createToolStreamRouter(), "POST", "/tools/slack_send/stream", null, {});
    expect(res.status).toBe(404);
  });

  it("never sends the operator's key to a caller-supplied endpoint", () => {
    vi.stubEnv("GROK_API_KEY", "k");
    expect(() => createPrimaryInferenceClient("grok", "m", "https://evil.example/v1")).toThrow(/not allowed/);
  });

  it("refuses to create an agent whose id is already registered", async () => {
    const config = { id: "global-agent" } as Parameters<typeof createAgentConfig>[0];
    registerAgentConfig("global-agent", config);
    await expect(createAgentConfig(config, "ws", "attacker")).rejects.toThrow(/duplicate key/);
    expect(query).not.toHaveBeenCalled();
    unregisterAgentConfig("global-agent");
  });

  it("scopes personal approvals to the requesting user", async () => {
    const res = await call(createApprovalsRouter(), "POST", "/11111111-1111-4111-8111-111111111111/approve", null);
    expect(res.status).toBe(404);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("workspace_id IS NULL AND user_id = $1");
    expect(sql).toContain("resolved_by");
    expect(params).toEqual(["attacker", "11111111-1111-4111-8111-111111111111", null]);
  });
});
