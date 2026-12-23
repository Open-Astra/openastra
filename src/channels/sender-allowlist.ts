// ── Channel Sender Allowlist ────────────────────────────────────────
// Gmail, Slack and Notion credentials are process-wide, so whoever can message
// an agent can use the owner's accounts through it. A valid webhook signature
// only proves which platform sent the event, not that the person is allowed.
//
// Per channel: <CHANNEL>_ALLOWED_SENDERS, comma-separated platform user IDs
// (e.g. SLACK_ALLOWED_SENDERS=U012AB3CD). "*" opens the channel to everyone.
// Unset means nobody.

/** Env var that lists allowed senders for a channel ("google-chat" → GOOGLE_CHAT_…). */
export function allowlistEnvVar(channel: string): string {
  return `${channel.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_ALLOWED_SENDERS`;
}

export function isSenderAllowed(
  channel: string,
  senderId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const allowed = (env[allowlistEnvVar(channel)] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.includes("*") || allowed.includes(senderId);
}
