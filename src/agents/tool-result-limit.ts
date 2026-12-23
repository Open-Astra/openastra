// ── Tool Result Limit ──────────────────────────────────────────────
// How much of one tool result the model sees. The rest is kept in the
// tool_outputs table. 500 characters used to be the cut, which is less than a
// single email: inbox, Notion and search results arrived unusable.

const DEFAULT_MAX_CHARS = 8_000; // about 2k tokens

export function maxToolResultChars(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.TOOL_RESULT_MAX_CHARS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_CHARS;
}

export function truncateToolResult(content: string, max = maxToolResultChars()): { content: string; truncated: boolean } {
  if (content.length <= max) return { content, truncated: false };
  return {
    content: `${content.slice(0, max)} [truncated: ${max} of ${content.length} characters shown]`,
    truncated: true,
  };
}
