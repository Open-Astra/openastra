import type { ApprovalPrompter } from "../agents/approval-gate.js";

// ── Approving tool calls at the terminal ────────────────────────────

/** `ask` prints a question and resolves with the line typed in reply. */
export function terminalApprovalPrompter(ask: (question: string) => Promise<string>): ApprovalPrompter {
  const allowedForSession = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve(); // tool calls can run in parallel; questions can't

  return ({ toolName, args }) => {
    const answer = queue.then(async () => {
      if (allowedForSession.has(toolName)) return true;
      // Stringified JSON escapes control characters, so arguments can't redraw the terminal.
      const reply = (await ask(
        `\n  Allow ${toolName}?\n${JSON.stringify(args, null, 2)}\n  [y]es / [N]o / [a]lways for ${toolName} until you quit: `,
      )).trim().toLowerCase();
      if (reply === "a" || reply === "always") allowedForSession.add(toolName);
      return ["y", "yes", "a", "always"].includes(reply);
    });
    queue = answer.catch(() => {});
    return answer;
  };
}
