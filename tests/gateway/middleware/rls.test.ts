import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("../../../src/config/postgres.js", () => ({ getPool: () => ({ connect }) }));

import * as rls from "../../../src/gateway/middleware/rls.js";

const middleware = Object.values(rls).find(
  (v): v is () => (req: unknown, res: unknown, next: () => void) => Promise<void> =>
    typeof v === "function" && v.length === 0,
)!;

describe("rls middleware cleanup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("releases the client once when finish and close both fire", async () => {
    const client = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
    connect.mockResolvedValue(client);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);

    const res = new EventEmitter();
    const next = vi.fn();
    await middleware()({ uid: "u1", workspace: { workspaceId: null } }, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();

    res.emit("finish");
    res.emit("close");
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);

    expect(client.release).toHaveBeenCalledOnce();
    expect(unhandled).not.toHaveBeenCalled();
  });
});
