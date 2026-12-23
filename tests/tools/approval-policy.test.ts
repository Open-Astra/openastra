import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_REQUIRE_APPROVAL, OUTBOUND, resetToolApprovalPolicy, setToolApprovalPolicy, toolRequiresApproval,
} from "../../src/tools/approval-policy.js";
import { normalizeToolName } from "../../src/tools/policy.js";

const asks = (name: string, args: unknown = {}, tool = {}) => toolRequiresApproval({ name, ...tool }, JSON.stringify(args));

beforeEach(() => { setToolApprovalPolicy({ requireApproval: ["shell_execute"] }); });
afterEach(() => { resetToolApprovalPolicy(); vi.unstubAllEnvs(); });

describe("outbound approval", () => {
  it("asks before sending even when the configured list does not name the tool", async () => {
    expect(await asks("slack_send")).toBe(true);
    expect(await asks("gmail-reply")).toBe(true);
    expect(await asks("slack_read_channel")).toBe(false);
  });

  it("tells reads from writes in multi-operation tools", async () => {
    expect(await asks("notion_integration", { operation: "query_database" })).toBe(false);
    expect(await asks("notion_integration", { operation: "update_page" })).toBe(true);
    expect(await asks("github_ops", { operation: "merge_pr" })).toBe(true);
    expect(await asks("http_request", { url: "https://x.test" })).toBe(false);
    expect(await asks("http_request", { method: "POST" })).toBe(true);
    expect(await asks("graphql-query", { query: "mutation { a }" })).toBe(true);
    expect(await asks("api_batch", { requests: [{ method: "GET" }, { method: "DELETE" }] })).toBe(true);
  });

  it("asks for unknown operations and unreadable arguments", async () => {
    expect(await asks("notion_integration", { operation: "brand_new" })).toBe(true);
    expect(await toolRequiresApproval({ name: "github_ops" }, "{nope")).toBe(true);
  });

  it("asks for MCP tools that are not marked read-only", async () => {
    expect(await asks("mcp:crm:update", {}, { outbound: true })).toBe(true);
    expect(await asks("mcp:crm:list", {}, { outbound: false })).toBe(false);
  });

  it("can be turned off per tool or entirely, but not by a typo", async () => {
    setToolApprovalPolicy({ requireApproval: ["shell_execute"], autoApprove: ["slack-send", "mcp:crm:*"] });
    expect(await asks("slack_send")).toBe(false);
    expect(await asks("mcp:crm:update", {}, { outbound: true })).toBe(false);
    expect(await asks("discord_send")).toBe(true);
    setToolApprovalPolicy({ requireApproval: ["shell_execute"], outbound: "allow" });
    expect(await asks("slack_send")).toBe(false);
    expect(await asks("shell_execute")).toBe(true);
    setToolApprovalPolicy({ outbound: "alow" });
    expect(await asks("slack_send")).toBe(true);
  });

  it("gates git through the git_ops entry", async () => {
    setToolApprovalPolicy({ requireApproval: ["git_ops"], outbound: "allow" });
    expect(await asks("git_commit")).toBe(true);
    expect(await asks("git_push")).toBe(true);
  });
});

describe("tool names", () => {
  const skills = "src/skills/definitions";
  const files = [
    ...readdirSync("src/tools").map((f) => join("src/tools", f)),
    ...readdirSync(skills).map((d) => join(skills, d, "index.ts")),
  ].filter((f) => f.endsWith(".ts"));
  const names = new Set(files.flatMap((f) => [
    ...readFileSync(f, "utf8").matchAll(/registerTool(?:<[^>]*>)?\(\{\s*name:\s*"([^"]+)"/g),
  ].map((m) => normalizeToolName(m[1]!))));

  it("in the policy all exist, so no entry silently gates nothing", () => {
    const listed = [...Object.keys(OUTBOUND), ...DEFAULT_REQUIRE_APPROVAL.map(normalizeToolName)];
    expect(listed.filter((n) => n !== "git_ops" && !names.has(n))).toEqual([]);
  });

  it("that sound like sending are all classified", () => {
    const sending = [...names].filter((n) => /(^|_)(send|post|publish|push|reply|broadcast|tweet)(_|$)/.test(n));
    expect(sending.length).toBeGreaterThan(8);
    expect(sending.filter((n) => !(n in OUTBOUND))).toEqual([]);
  });
});
