// ── Approving tool calls from a chat ────────────────────────────────
// While an agent run started from a chat waits on the approval gate, the
// person who started it can answer right there with "yes" or "no".

import type { ApprovalPrompter } from "../agents/approval-gate.js";
import { getPool } from "../config/postgres.js";
import type { ChannelType } from "./base.js";

// Only channels that authenticate the sender and are a conversation. An email
// From header can be forged, and GitHub, Linear and Twitter replies are public
// or shared, so requests from those are answered through the approvals API.
const CHAT_CHANNELS: ReadonlySet<ChannelType> = new Set<ChannelType>([
  "telegram", "imessage", "whatsapp", "signal", "discord", "slack", "google-chat", "teams", "line", "viber",
]);

const MAX_ARGS_SHOWN = 3000;
const SECRET_FIELD = /token|password|secret|authorization|api[-_]?key|cookie/i;

interface Pending {
  id: string;
  code: string;
  toolName: string;
}

/** Waiting requests by person and chat, so nobody else in a group can answer. */
const pending = new Map<string, Pending[]>();
const keyOf = (uid: string, chat: string): string => JSON.stringify([uid, chat]);

function remove(key: string, id: string): void {
  const rest = (pending.get(key) ?? []).filter((p) => p.id !== id);
  if (rest.length > 0) pending.set(key, rest);
  else pending.delete(key);
}

const duration = (ms: number): string =>
  ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} min`;

function describeArgs(args: Record<string, unknown>): string {
  const text = JSON.stringify(args, (k, v) => (k && SECRET_FIELD.test(k) ? "[hidden]" : v), 2) ?? "{}";
  if (text.length <= MAX_ARGS_SHOWN) return text;
  return `${text.slice(0, MAX_ARGS_SHOWN)}\n[cut off: ${text.length - MAX_ARGS_SHOWN} more characters are not shown here]`;
}

export function chatApprovalPrompter(opts: {
  channel: ChannelType;
  uid: string;
  chat: string;
  /** The sender is mapped to an account, so they can use the approvals API too. */
  hasAccount: boolean;
  send: (text: string) => Promise<void>;
}): ApprovalPrompter {
  return async ({ id, toolName, args, timeoutMs }) => {
    if (!CHAT_CHANNELS.has(opts.channel)) {
      // Without an account nobody could ever answer, so don't hang the run.
      return opts.hasAccount ? () => {} : false;
    }
    const key = keyOf(opts.uid, opts.chat);
    const entry: Pending = { id, code: id.slice(0, 4), toolName };
    pending.set(key, [...(pending.get(key) ?? []), entry]);
    const settle = (): void => remove(key, id);
    try {
      await opts.send(
        `I need your OK to run ${toolName}:\n${describeArgs(args)}\n\n` +
        `Reply "yes" to allow it or "no" to stop it (code ${entry.code}). ` +
        `No answer within ${duration(timeoutMs)} means no.`,
      );
    } catch (err) {
      settle();
      if (!opts.hasAccount) return false;
      throw err;
    }
    return settle;
  };
}

const ANSWER = /^(yes|y|approve|no|n|deny)(?:\s+([0-9a-f]{4}))?[.!]?$/i;

/** The reply to send when `text` answers a waiting request, or null for an ordinary message. */
export async function answerChatApproval(uid: string, chat: string, text: string): Promise<string | null> {
  const key = keyOf(uid, chat);
  const waiting = pending.get(key);
  const match = ANSWER.exec(text.trim());
  if (!waiting || !match) return null;

  const code = match[2]?.toLowerCase();
  const hits = code ? waiting.filter((p) => p.code === code) : waiting;
  if (hits.length !== 1) {
    const list = waiting.map((p) => `${p.code}: ${p.toolName}`).join("\n");
    return `Which one? Reply "yes" or "no" with its code:\n${list}`;
  }

  const [target] = hits as [Pending];
  const approved = /^[ya]/i.test(match[1]!);
  const { rowCount } = await getPool().query(
    `UPDATE approval_requests SET status = $1, resolved_by = $2, resolved_at = NOW()
     WHERE id = $3 AND user_id = $2 AND status = 'pending' AND expires_at > NOW()`,
    [approved ? "approved" : "rejected", uid, target.id],
  );
  remove(key, target.id); // answered: the next "yes" is ordinary chat again
  if (!rowCount) return `That ${target.toolName} request is no longer waiting.`;
  return approved ? `OK, running ${target.toolName}.` : `Stopped ${target.toolName}.`;
}
