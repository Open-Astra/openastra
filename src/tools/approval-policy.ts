import { normalizeToolName } from "./policy.js";
import { createLogger } from "../utils/logger.js";

// ── Tool Approval Policy ────────────────────────────────────────────
// Decides which tools must pass the human approval gate before running.
//
// Sources, in order of precedence:
//   1. setToolApprovalPolicy()            — programmatic (gateway startup, tests)
//   2. TOOL_APPROVAL_REQUIRED env var     — comma-separated tool names
//   3. astra.yml `approval.requireApproval` / `approval.timeoutMs`
//   4. DEFAULT_REQUIRE_APPROVAL below
//
// On top of that list, anything that sends or changes data in an outside
// service asks first (OUTBOUND below), whatever the list says. Opt out per
// tool with `approval.autoApprove`, or entirely with `approval.outbound: allow`
// (env: TOOL_APPROVAL_OUTBOUND=allow).
//
// Names are matched with hyphens/underscores treated as equivalent.
// `autoApprove` entries win over both, and may end in `*` (`mcp:github:*`).

const log = createLogger("approval-policy");

// High-risk tools that gate by default when nothing is configured.
export const DEFAULT_REQUIRE_APPROVAL = [
  "shell_execute",
  "code_execute",
  "agent_spawn",
  "file_write",
  "file-write",
  "patch-apply",
  "sql-query",
  "database_query",
  "git_ops",
  "run_tests",
];

// Abstract actions used in astra.yml that expand to several concrete tools.
const ACTION_ALIASES: Record<string, string[]> = {
  git_ops: ["git_commit", "git_push", "git_checkout"],
  external_api: ["http_request", "send_webhook", "graphql_query"],
  file_write: ["file_write", "patch_apply", "memory_export", "markdown_to_pdf"],
  send_message: ["email_send", "send_email", "gmail_reply", "push_notify"],
  swarm_execute: ["swarm_execute", "code_review_swarm"],
  shell_execute: ["shell_execute", "code_execute"],
};

type Args = Record<string, unknown>;

const always = (): boolean => true;
const unlessReading = (field: string, ...reads: string[]) => (args: Args): boolean =>
  !reads.includes(String(args[field]));
const unlessGet = (method: unknown): boolean =>
  !["GET", "HEAD", "OPTIONS"].includes(String(method ?? "GET").toUpperCase());

// Tools that act on an outside service. Multi-operation tools list their
// reads, so an operation added later asks until someone marks it safe.
export const OUTBOUND: Record<string, (args: Args) => boolean> = {
  slack_send: always,
  discord_send: always,
  sms_send: always,
  email_send: always,
  send_email: always,
  gmail_reply: always,
  push_notify: always,
  notify_send: always,
  notify_broadcast: always,
  send_webhook: always,
  calendar_create: always,
  jira_create_issue: always,
  post_pr_comment: always,
  sanity_publish: always,
  git_push: always,
  notion_integration: unlessReading(
    "operation", "search", "get_page", "get_page_content", "get_database", "query_database",
  ),
  github_ops: unlessReading(
    "operation", "list_repos", "get_repo", "list_issues", "list_prs", "get_pr", "search_code",
    "list_checks", "list_branches",
  ),
  jira_integration: unlessReading("operation", "list_issues", "get_issue", "search_jql"),
  linear_integration: unlessReading(
    "operation", "list_issues", "get_issue", "search_issues", "list_projects", "list_teams",
  ),
  http_request: (a) => unlessGet(a.method),
  api_request: (a) => unlessGet(a.method),
  api_batch: (a) =>
    !Array.isArray(a.requests) || a.requests.some((r) => unlessGet((r as Args | null)?.method)),
  graphql_query: (a) => /\bmutation\b/.test(String(a.query)),
};

export interface ToolApprovalPolicy {
  required: Set<string>;   // normalised tool names
  autoApprove: string[];   // normalised, may end in "*"
  outbound: "ask" | "allow";
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 300_000;

let policy: ToolApprovalPolicy | null = null;
let loading: Promise<ToolApprovalPolicy> | null = null;

function expand(names: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const raw of names) {
    const n = normalizeToolName(String(raw));
    if (!n) continue;
    out.add(n);
    for (const alias of ACTION_ALIASES[n] ?? []) out.add(normalizeToolName(alias));
  }
  return out;
}

export function setToolApprovalPolicy(input: {
  requireApproval?: string[];
  autoApprove?: string[];
  outbound?: string;
  timeoutMs?: number;
}): ToolApprovalPolicy {
  policy = {
    required: expand(input.requireApproval ?? DEFAULT_REQUIRE_APPROVAL),
    autoApprove: (input.autoApprove ?? []).map(normalizeToolName),
    // Anything but an explicit "allow" (a typo, say) keeps the gate on.
    outbound: (process.env.TOOL_APPROVAL_OUTBOUND || input.outbound) === "allow" ? "allow" : "ask",
    timeoutMs: typeof input.timeoutMs === "number" && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS,
  };
  return policy;
}

export function resetToolApprovalPolicy(): void {
  policy = null;
  loading = null;
}

async function load(): Promise<ToolApprovalPolicy> {
  const envList = process.env.TOOL_APPROVAL_REQUIRED;
  if (envList !== undefined) {
    return setToolApprovalPolicy({
      requireApproval: envList.split(",").map((s) => s.trim()).filter(Boolean),
      timeoutMs: Number(process.env.TOOL_APPROVAL_TIMEOUT_MS) || undefined,
    });
  }
  try {
    const { loadAstraConfig } = await import("../config/yaml-loader.js");
    const cfg = (await loadAstraConfig()) as unknown as {
      approval?: { requireApproval?: unknown; autoApprove?: unknown; outbound?: unknown; timeoutMs?: unknown };
    } | null;
    const a = cfg?.approval;
    if (a) {
      return setToolApprovalPolicy({
        requireApproval: Array.isArray(a.requireApproval) ? a.requireApproval.map(String) : undefined,
        outbound: a.outbound === undefined ? undefined : String(a.outbound),
        autoApprove: Array.isArray(a.autoApprove) ? a.autoApprove.map(String) : [],
        timeoutMs: typeof a.timeoutMs === "number" ? a.timeoutMs : undefined,
      });
    }
  } catch (err) {
    // Config unreadable — fall through to the secure default set.
    log.warn(`Could not load approval policy from astra.yml: ${(err as Error).message}`);
  }
  return setToolApprovalPolicy({});
}

export async function getToolApprovalPolicy(): Promise<ToolApprovalPolicy> {
  if (policy) return policy;
  if (!loading) loading = load();
  return loading;
}

/** True when this call must be approved by a human before it executes. `rawArgs` is the call's JSON. */
export async function toolRequiresApproval(
  tool: { name: string; requiresApproval?: boolean; outbound?: boolean },
  rawArgs: string,
): Promise<boolean> {
  if (tool.requiresApproval === true) return true;
  const p = await getToolApprovalPolicy();
  const name = normalizeToolName(tool.name);
  if (p.autoApprove.some((a) => (a.endsWith("*") ? name.startsWith(a.slice(0, -1)) : a === name))) return false;
  if (p.required.has(name)) return true;
  if (p.outbound === "allow") return false;
  if (tool.outbound) return true;
  const rule = Object.hasOwn(OUTBOUND, name) ? OUTBOUND[name] : undefined;
  if (!rule) return false;
  try {
    return rule((JSON.parse(rawArgs) ?? {}) as Args);
  } catch {
    return true; // unreadable arguments: ask
  }
}
