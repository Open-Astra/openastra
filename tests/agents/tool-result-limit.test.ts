import { describe, expect, it } from "vitest";
import { maxToolResultChars, truncateToolResult } from "../../src/agents/tool-result-limit.js";

describe("tool result limit", () => {
  it("passes an email-sized result through whole", () => {
    const body = "x".repeat(3_000);
    expect(truncateToolResult(body, maxToolResultChars({}))).toEqual({ content: body, truncated: false });
  });

  it("cuts oversized results and says so", () => {
    const { content, truncated } = truncateToolResult("abcdef", 3);
    expect(truncated).toBe(true);
    expect(content).toBe("abc [truncated: 3 of 6 characters shown]");
  });

  it("ignores an invalid override", () => {
    expect(maxToolResultChars({ TOOL_RESULT_MAX_CHARS: "-5" })).toBe(8_000);
    expect(maxToolResultChars({ TOOL_RESULT_MAX_CHARS: "200" })).toBe(200);
  });
});
