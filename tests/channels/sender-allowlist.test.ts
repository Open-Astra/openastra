import { describe, expect, it } from "vitest";
import { allowlistEnvVar, isSenderAllowed } from "../../src/channels/sender-allowlist.js";

describe("channel sender allowlist", () => {
  it("admits nobody when unset or empty", () => {
    expect(isSenderAllowed("slack", "U1", {})).toBe(false);
    expect(isSenderAllowed("slack", "U1", { SLACK_ALLOWED_SENDERS: " , " })).toBe(false);
    expect(isSenderAllowed("slack", "", { SLACK_ALLOWED_SENDERS: "," })).toBe(false);
  });

  it("matches whole ids, per channel", () => {
    const env = { SLACK_ALLOWED_SENDERS: "U1, U22" };
    expect(isSenderAllowed("slack", "U22", env)).toBe(true);
    expect(isSenderAllowed("slack", "U2", env)).toBe(false);
    expect(isSenderAllowed("telegram", "U1", env)).toBe(false);
  });

  it("opens a channel only on an explicit wildcard", () => {
    expect(isSenderAllowed("slack", "anyone", { SLACK_ALLOWED_SENDERS: "*" })).toBe(true);
  });

  it("derives a valid env var name", () => {
    expect(allowlistEnvVar("google-chat")).toBe("GOOGLE_CHAT_ALLOWED_SENDERS");
  });
});
