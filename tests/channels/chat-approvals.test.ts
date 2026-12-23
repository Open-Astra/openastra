import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rows, query } = vi.hoisted(() => {
  const rows = new Map<string, { user: string; status: string }>();
  const query = vi.fn(async (sql: string, p: unknown[]) => {
    if (sql.includes("INSERT INTO approval_requests")) {
      rows.set(p[0] as string, { user: p[4] as string, status: "pending" });
    } else if (sql.includes("SELECT status")) {
      return { rows: [{ status: rows.get(p[0] as string)?.status }], rowCount: 1 };
    } else if (sql.includes("user_id = $2")) {
      const row = rows.get(p[2] as string);
      if (row?.user !== p[1] || row?.status !== "pending") return { rows: [], rowCount: 0 };
      row.status = p[0] as string;
      return { rows: [], rowCount: 1 };
    } else if (sql.includes("SET status = $2")) {
      rows.get(p[0] as string)!.status = p[1] as string;
    }
    return { rows: [], rowCount: 1 };
  });
  return { rows, query };
});
vi.mock("../../src/config/postgres.js", () => ({ getPool: () => ({ query }) }));

import { requestApproval, setApprovalPrompter, withApprovalPrompter } from "../../src/agents/approval-gate.js";
import { answerChatApproval, chatApprovalPrompter } from "../../src/channels/chat-approvals.js";
import { terminalApprovalPrompter } from "../../src/standalone/approval-prompt.js";
import type { ChannelType } from "../../src/channels/base.js";

const sent: string[] = [];
const run = (args: Record<string, unknown> = { text: "hi" }, channel: ChannelType = "slack") =>
  withApprovalPrompter(
    chatApprovalPrompter({ channel, uid: "u1", chat: "c1", hasAccount: false, send: async (t) => { sent.push(t); } }),
    () => requestApproval("slack_send", args, { uid: "u1", agentId: "a", sessionId: "s" }, { timeoutMs: 5000 }),
  );
const code = (text: string) => /code (\w{4})/.exec(text)![1]!;

beforeEach(() => { vi.useFakeTimers(); sent.length = 0; rows.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); setApprovalPrompter(undefined); });

describe("approving from a chat", () => {
  it("shows the call and runs it on yes", async () => {
    const result = run({ text: "ship it", token: "s3cret" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[0]).toContain("ship it");
    expect(sent[0]).not.toContain("s3cret");
    expect(await answerChatApproval("u1", "c1", "Yes")).toMatch(/running slack_send/);
    expect(await answerChatApproval("u1", "c1", "yes")).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(true);
  });

  it("stops it on no, and on silence", async () => {
    const refused = run();
    await vi.advanceTimersByTimeAsync(0);
    await answerChatApproval("u1", "c1", "no");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await refused).toBe(false);

    const silent = run();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await silent).toBe(false);
  });

  it("ignores other people, other chats and ordinary messages", async () => {
    const result = run();
    await vi.advanceTimersByTimeAsync(0);
    expect(await answerChatApproval("u2", "c1", "yes")).toBeNull();
    expect(await answerChatApproval("u1", "c2", "yes")).toBeNull();
    expect(await answerChatApproval("u1", "c1", "yes, and also check my mail")).toBeNull();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await result).toBe(false);
  });

  it("needs the code when two calls are waiting", async () => {
    const [a, b] = [run({ text: "one" }), run({ text: "two" })];
    await vi.advanceTimersByTimeAsync(0);
    expect(await answerChatApproval("u1", "c1", "yes")).toMatch(/Which one/);
    await answerChatApproval("u1", "c1", `yes ${code(sent[1]!)}`);
    await vi.advanceTimersByTimeAsync(6000);
    expect([await a, await b]).toEqual([false, true]);
  });

  it("refuses at once where nobody could answer safely", async () => {
    const result = run({}, "github");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("approving in the CLI", () => {
  const ask = () => requestApproval("shell_execute", { command: "ls" }, { uid: "u", agentId: "a", sessionId: "s" });
  beforeEach(() => { vi.stubEnv("ASTRA_STANDALONE", "true"); vi.stubEnv("ASTRA_AUTO_APPROVE", ""); });

  it("denies when nobody can be asked, unless opted out", async () => {
    expect(await ask()).toBe(false);
    vi.stubEnv("ASTRA_AUTO_APPROVE", "true");
    expect(await ask()).toBe(true);
  });

  it("asks at the terminal, one question at a time, with Enter meaning no", async () => {
    const replies = ["", "y", "a"];
    const question = vi.fn(async () => replies.shift() ?? "unexpected");
    setApprovalPrompter(terminalApprovalPrompter(question));
    expect(await Promise.all([ask(), ask(), ask(), ask()])).toEqual([false, true, true, true]);
    expect(question).toHaveBeenCalledTimes(3);
  });
});
