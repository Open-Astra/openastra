import { z } from "zod";
import { google, type gmail_v1 } from "googleapis";
import type { PluginContext } from "../../../plugins/types.js";

// ── Gmail inbox tools ───────────────────────────────────────────────
// Read-only access to the user's own Gmail / Google Workspace inbox via
// OAuth2 user credentials (not a service account).
// Requires GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN.
// Get the refresh token once with: npm run gmail:auth

const SearchParams = z.object({
  query: z
    .string()
    .default("in:inbox is:unread")
    .describe("Gmail search syntax, e.g. 'is:unread newer_than:2d', 'from:alice@x.com', 'subject:invoice'"),
  limit: z.number().int().min(1).max(25).default(10).describe("Max messages to return"),
});

const ReadThreadParams = z.object({
  threadId: z.string().describe("Thread ID from gmail_search"),
});

const MAX_BODY_CHARS = 4000;

let cachedClient: gmail_v1.Gmail | null = null;

function getClient(): gmail_v1.Gmail {
  if (cachedClient) return cachedClient;
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("Gmail not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN (run `npm run gmail:auth`).");
  }
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  cachedClient = google.gmail({ version: "v1", auth });
  return cachedClient;
}

function header(msg: gmail_v1.Schema$Message, name: string): string {
  return msg.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? "";
}

function decode(data: string): string {
  return Buffer.from(data, "base64url").toString("utf-8");
}

// Walks nested multipart payloads; prefers text/plain, falls back to stripped HTML.
function extractBody(part: gmail_v1.Schema$MessagePart | undefined): string {
  if (!part) return "";
  const find = (p: gmail_v1.Schema$MessagePart, mime: string): string | undefined => {
    if (p.mimeType === mime && p.body?.data) return decode(p.body.data);
    for (const child of p.parts ?? []) {
      const found = find(child, mime);
      if (found) return found;
    }
    return undefined;
  };
  const plain = find(part, "text/plain");
  if (plain) return plain.trim();
  const html = find(part, "text/html");
  if (!html) return "";
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function registerInboxTools(ctx: PluginContext): void {
  ctx.registerTool({
    name: "gmail_search",
    description: "Search the user's Gmail using Gmail query syntax. Returns sender, subject, date, snippet, and thread ID for each message.",
    parameters: SearchParams,

    async execute(params) {
      try {
        const gmail = getClient();
        const list = await gmail.users.messages.list({ userId: "me", q: params.query, maxResults: params.limit });
        const ids = (list.data.messages ?? []).map((m) => m.id!).filter(Boolean);

        const messages = await Promise.all(
          ids.map(async (id) => {
            const { data } = await gmail.users.messages.get({
              userId: "me",
              id,
              format: "metadata",
              metadataHeaders: ["From", "Subject", "Date"],
            });
            return {
              id,
              threadId: data.threadId,
              from: header(data, "from"),
              subject: header(data, "subject"),
              date: header(data, "date"),
              snippet: data.snippet,
              unread: data.labelIds?.includes("UNREAD") ?? false,
            };
          }),
        );

        return { query: params.query, count: messages.length, messages };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
  });

  ctx.registerTool({
    name: "gmail_read_thread",
    description: "Read every message in a Gmail thread (from, to, date, body). Does not mark anything as read.",
    parameters: ReadThreadParams,

    async execute(params) {
      try {
        const gmail = getClient();
        const { data } = await gmail.users.threads.get({ userId: "me", id: params.threadId, format: "full" });
        const messages = (data.messages ?? []).map((m) => ({
          id: m.id,
          from: header(m, "from"),
          to: header(m, "to"),
          cc: header(m, "cc") || undefined,
          date: header(m, "date"),
          subject: header(m, "subject"),
          body: extractBody(m.payload).slice(0, MAX_BODY_CHARS),
        }));
        return { threadId: params.threadId, count: messages.length, messages };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}
