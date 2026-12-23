import { z } from "zod";
import type { SkillDefinition } from "../../types.js";
import type { PluginContext } from "../../../plugins/types.js";
import { safeFetch } from "../../helpers/http.js";

// ── Notion Integration Skill ──────────────────────────────────────
// Interact with Notion: search, get/create pages, get/query databases.
// Requires NOTION_API_KEY (integration token).

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

const NotionParams = z.object({
  operation: z
    .enum([
      "search",
      "get_page",
      "get_page_content",
      "create_page",
      "update_page",
      "append_content",
      "update_block",
      "get_database",
      "query_database",
    ])
    .describe("Notion operation to perform"),
  query: z
    .string()
    .optional()
    .describe("Search query. Required for search."),
  pageId: z
    .string()
    .optional()
    .describe("Page ID. Required for get_page, get_page_content, update_page, append_content (or a block ID to append under). Used as the parent for create_page when databaseId is omitted."),
  databaseId: z
    .string()
    .optional()
    .describe("Database ID. Required for get_database and query_database. Parent for create_page when creating a database row (e.g. a task)."),
  blockId: z
    .string()
    .optional()
    .describe("Block ID (from get_page_content). Required for update_block."),
  properties: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Page properties in Notion API format. Required for create_page in a database; used by update_page. Call get_database first to learn property names and types."),
  title: z
    .string()
    .optional()
    .describe("Title for create_page when creating a sub-page under pageId (database rows set their title via properties)."),
  content: z
    .string()
    .optional()
    .describe("Body text for create_page / append_content, or new text for update_block. Lines starting with '# ', '## ', '### ', '- ', '1. ', '- [ ] ' or '- [x] ' become headings, bullets, numbered items, and to-dos."),
  checked: z
    .boolean()
    .optional()
    .describe("For update_block on a to-do block: mark checked/unchecked."),
  archived: z
    .boolean()
    .optional()
    .describe("For update_page: true moves the page to trash."),
  filter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Database query filter. Optional for query_database."),
  sorts: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("Database query sorts, e.g. [{ property: 'Due', direction: 'ascending' }]. Optional for query_database."),
});

async function notionFetch(
  path: string,
  token: string,
  options: { method?: string; body?: string } = {},
) {
  const response = await safeFetch(`${NOTION_API}${path}`, {
    method: options.method ?? "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body,
    ssrfProtection: false,
  });

  if (!response.ok) {
    const text = await response.text();
    return { error: `Notion API ${response.status}: ${text}` };
  }

  return (await response.json()) as Record<string, unknown>;
}

type RichText = { type: "text"; text: { content: string } };

// Notion caps each rich-text segment at 2000 chars.
function toRichText(text: string): RichText[] {
  const chunks: RichText[] = [];
  for (let i = 0; i < text.length; i += 2000) {
    chunks.push({ type: "text", text: { content: text.slice(i, i + 2000) } });
  }
  return chunks.length > 0 ? chunks : [{ type: "text", text: { content: "" } }];
}

function textToBlocks(content: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  for (const raw of content.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    let match: RegExpMatchArray | null;
    if ((match = line.match(/^(#{1,3}) (.*)$/))) {
      const type = `heading_${match[1].length}`;
      blocks.push({ object: "block", type, [type]: { rich_text: toRichText(match[2]) } });
    } else if ((match = line.match(/^\s*[-*] \[( |x|X)\] (.*)$/))) {
      blocks.push({ object: "block", type: "to_do", to_do: { rich_text: toRichText(match[2]), checked: match[1] !== " " } });
    } else if ((match = line.match(/^\s*[-*] (.*)$/))) {
      blocks.push({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: toRichText(match[1]) } });
    } else if ((match = line.match(/^\s*\d+[.)] (.*)$/))) {
      blocks.push({ object: "block", type: "numbered_list_item", numbered_list_item: { rich_text: toRichText(match[1]) } });
    } else {
      blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: toRichText(line) } });
    }
  }
  return blocks;
}

type NotionBlock = { id: string; type: string; has_children?: boolean; [key: string]: unknown };

function blockText(block: NotionBlock): string {
  const data = block[block.type] as { rich_text?: Array<{ plain_text?: string }>; checked?: boolean; title?: string } | undefined;
  const text = data?.rich_text?.map((t) => t.plain_text ?? "").join("") ?? data?.title ?? "";
  if (block.type === "to_do") return `[${data?.checked ? "x" : " "}] ${text}`;
  return text;
}

async function appendBlocks(parentId: string, token: string, blocks: Record<string, unknown>[]) {
  // Notion accepts at most 100 children per request.
  let appended = 0;
  for (let i = 0; i < blocks.length; i += 100) {
    const result = await notionFetch(`/blocks/${parentId}/children`, token, {
      method: "PATCH",
      body: JSON.stringify({ children: blocks.slice(i, i + 100) }),
    });
    if (result && typeof result === "object" && "error" in result) return result;
    appended += Math.min(100, blocks.length - i);
  }
  return { success: true, parentId, blocksAppended: appended };
}

const notionIntegrationSkill: SkillDefinition = {
  name: "notion_integration",
  version: "1.0.0",

  manifest: {
    id: "notion_integration",
    name: "Notion Integration",
    description:
      "Interact with Notion: search workspace, read/create/update pages and page content, get/query databases.",
    category: "execute",
    tools: ["notion_integration"],
    configFields: [
      {
        name: "apiKey",
        type: "string",
        required: true,
        description: "Notion integration API key",
        envVar: "NOTION_API_KEY",
      },
    ],
    version: "1.0.0",
  },

  init(ctx: PluginContext) {
    ctx.registerTool({
      name: "notion_integration",
      description:
        "Perform Notion operations: search, get_page, get_page_content, create_page, update_page, append_content, update_block, get_database, query_database.",
      parameters: NotionParams,

      async execute(params) {
        const token = process.env.NOTION_API_KEY;
        if (!token) {
          return { error: "NOTION_API_KEY environment variable is not set." };
        }

        const { operation } = params;

        switch (operation) {
          case "search": {
            return notionFetch("/search", token, {
              method: "POST",
              body: JSON.stringify({
                query: params.query ?? "",
                page_size: 20,
              }),
            });
          }

          case "get_page": {
            if (!params.pageId)
              return { error: "pageId is required for get_page." };
            return notionFetch(`/pages/${params.pageId}`, token);
          }

          case "get_page_content": {
            if (!params.pageId)
              return { error: "pageId is required for get_page_content." };
            const lines: Array<{ id: string; type: string; text: string; hasChildren: boolean }> = [];
            let cursor: string | undefined;
            do {
              const qs = `?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`;
              const page = await notionFetch(`/blocks/${params.pageId}/children${qs}`, token);
              if ("error" in page) return page;
              const { results, has_more, next_cursor } = page as { results: NotionBlock[]; has_more: boolean; next_cursor: string | null };
              for (const b of results) {
                lines.push({ id: b.id, type: b.type, text: blockText(b), hasChildren: !!b.has_children });
              }
              cursor = has_more && next_cursor ? next_cursor : undefined;
            } while (cursor && lines.length < 500);
            return { pageId: params.pageId, count: lines.length, blocks: lines };
          }

          case "create_page": {
            if (!params.databaseId && !params.pageId)
              return {
                error: "databaseId (for a database row) or pageId (for a sub-page) is required as the parent for create_page.",
              };
            if (params.databaseId && !params.properties)
              return { error: "properties are required for create_page in a database." };
            const children = params.content ? textToBlocks(params.content) : [];
            const page = await notionFetch("/pages", token, {
              method: "POST",
              body: JSON.stringify({
                parent: params.databaseId
                  ? { database_id: params.databaseId }
                  : { page_id: params.pageId },
                properties: params.properties ?? {
                  title: { title: toRichText(params.title ?? "Untitled") },
                },
                children: children.slice(0, 100),
              }),
            });
            if ("error" in page || children.length <= 100) return page;
            const rest = await appendBlocks((page as { id: string }).id, token, children.slice(100));
            return "error" in rest ? rest : page;
          }

          case "update_page": {
            if (!params.pageId)
              return { error: "pageId is required for update_page." };
            if (!params.properties && params.archived === undefined)
              return { error: "properties or archived is required for update_page." };
            return notionFetch(`/pages/${params.pageId}`, token, {
              method: "PATCH",
              body: JSON.stringify({
                ...(params.properties ? { properties: params.properties } : {}),
                ...(params.archived !== undefined ? { archived: params.archived } : {}),
              }),
            });
          }

          case "append_content": {
            if (!params.pageId)
              return { error: "pageId is required for append_content." };
            if (!params.content)
              return { error: "content is required for append_content." };
            return appendBlocks(params.pageId, token, textToBlocks(params.content));
          }

          case "update_block": {
            if (!params.blockId)
              return { error: "blockId is required for update_block." };
            if (params.content === undefined && params.checked === undefined)
              return { error: "content or checked is required for update_block." };
            const block = await notionFetch(`/blocks/${params.blockId}`, token);
            if ("error" in block) return block;
            const { type } = block as NotionBlock;
            const patch: Record<string, unknown> = {};
            if (params.content !== undefined) patch.rich_text = toRichText(params.content);
            if (params.checked !== undefined) {
              if (type !== "to_do") return { error: `checked only applies to to_do blocks (this is ${type}).` };
              patch.checked = params.checked;
            }
            return notionFetch(`/blocks/${params.blockId}`, token, {
              method: "PATCH",
              body: JSON.stringify({ [type]: patch }),
            });
          }

          case "get_database": {
            if (!params.databaseId)
              return { error: "databaseId is required for get_database." };
            return notionFetch(`/databases/${params.databaseId}`, token);
          }

          case "query_database": {
            if (!params.databaseId)
              return { error: "databaseId is required for query_database." };
            return notionFetch(
              `/databases/${params.databaseId}/query`,
              token,
              {
                method: "POST",
                body: JSON.stringify({
                  filter: params.filter,
                  sorts: params.sorts,
                  page_size: 50,
                }),
              },
            );
          }

          default:
            return { error: `Unknown operation: ${operation}` };
        }
      },
    });
  },

  getPromptContext() {
    return {
      skillId: "notion_integration",
      instructions:
        "You can interact with Notion using the `notion_integration` tool. Read: search (workspace-wide), get_page (properties), get_page_content (body blocks with IDs), get_database (schema — call this before writing so you use the exact property names/types), query_database (filter + sorts). Write: create_page (database row via databaseId + properties, or sub-page via pageId; optional `content` body), update_page (change properties such as Status/Due/Assignee, or archived), append_content (add text/bullets/to-dos to a page), update_block (edit a block's text or tick a to-do). The integration only sees pages explicitly shared with it in Notion.",
    };
  },
};

export default notionIntegrationSkill;
