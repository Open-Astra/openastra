import { getPool } from "../config/postgres.js";
import { createLogger } from "../utils/logger.js";
import { runMemoryDeduplication } from "./dedup.js";

const log = createLogger("memory-portable");

export interface MemoryBundle {
  workspaceId: string;
  exportedAt: string;
  dailyMemory: unknown[];
  graphEntities: unknown[];
  graphRelations: unknown[];
}

export interface ImportResult {
  imported: number;
  skipped: number;
  errors: string[];
}

// The knowledge graph is personal and carries no workspace, so only the
// exporting user's own graph is included, never other members'.
export async function exportWorkspaceMemory(workspaceId: string, uid: string): Promise<MemoryBundle> {
  const pool = getPool();

  const [daily, entities, relations] = await Promise.all([
    pool.query(
      `SELECT id, user_id, workspace_id, date, entries, updated_at, namespace, access_count, last_accessed_at
       FROM daily_memory WHERE workspace_id::text = $1`,
      [workspaceId],
    ),
    pool.query(
      `SELECT id, uid, type, name, description, properties, confidence, reinforcement_score, access_count, last_accessed_at, created_at, namespace
       FROM graph_entities WHERE uid = $1`,
      [uid],
    ),
    pool.query(
      `SELECT gr.id, gr.uid, gr.source_id, gr.target_id, gr.type, gr.weight, gr.metadata, gr.created_at
       FROM graph_edges gr
       WHERE gr.uid = $1`,
      [uid],
    ),
  ]);

  return {
    workspaceId,
    exportedAt: new Date().toISOString(),
    dailyMemory: daily.rows,
    graphEntities: entities.rows,
    graphRelations: relations.rows,
  };
}

export async function importMemoryBundle(workspaceId: string, bundle: MemoryBundle): Promise<ImportResult> {
  const pool = getPool();
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  const { rows: memberRows } = await pool.query<{ user_id: string }>(
    "SELECT user_id FROM workspace_members WHERE workspace_id = $1",
    [workspaceId],
  );
  const members = new Set(memberRows.map((m) => m.user_id));

  for (const row of bundle.dailyMemory) {
    const r = row as Record<string, unknown>;
    if (typeof r.user_id !== "string" || !members.has(r.user_id)) {
      skipped++;
      errors.push(`daily_memory ${String(r.id)}: user is not a member of this workspace`);
      continue;
    }
    try {
      await pool.query(
        `INSERT INTO daily_memory (id, user_id, workspace_id, date, entries, updated_at)
         VALUES ($1, $2, $3::uuid, $4::date, $5::jsonb, $6)
         ON CONFLICT (id) DO NOTHING`,
        [
          r.id,
          r.user_id,
          workspaceId,
          r.date,
          typeof r.entries === "string" ? r.entries : JSON.stringify(r.entries ?? []),
          r.updated_at ?? new Date().toISOString(),
        ],
      );
      imported++;
    } catch (err) {
      skipped++;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`daily_memory ${String(r.id)}: ${msg}`);
      log.dim(`Skipped daily_memory row ${String(r.id)}: ${msg}`);
    }
  }

  // Fire-and-forget deduplication after import to consolidate near-duplicate entries
  if (imported > 0) {
    const importedUids = new Set<string>();
    for (const row of bundle.dailyMemory) {
      const r = row as Record<string, unknown>;
      if (typeof r.user_id === "string" && members.has(r.user_id)) importedUids.add(r.user_id);
    }
    for (const uid of importedUids) {
      runMemoryDeduplication(uid).catch(() => {});
    }
  }

  return { imported, skipped, errors };
}
