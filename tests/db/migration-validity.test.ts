import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Static checks for mistakes that stopped a fresh database from migrating.
const dir = join(process.cwd(), "src", "db", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const read = (f: string) => readFileSync(join(dir, f), "utf8").replace(/--.*$/gm, "");

describe("migration validity", () => {
  it("has no expression inside a table-level UNIQUE constraint", () => {
    const bad = files.filter((f) => /^\s*(CONSTRAINT\s+\w+\s+)?UNIQUE\s*\([^;]*?COALESCE\s*\(/im.test(
      read(f).split(";").filter((s) => /CREATE TABLE/i.test(s)).join(";"),
    ));
    expect(bad).toEqual([]);
  });

  it("has no volatile function in an index predicate", () => {
    const bad = files.filter((f) => read(f).split(";").some(
      (s) => /CREATE\s+(UNIQUE\s+)?INDEX/i.test(s) && /WHERE[\s\S]*\b(NOW\s*\(|CURRENT_TIMESTAMP|CURRENT_DATE)/i.test(s),
    ));
    expect(bad).toEqual([]);
  });
});
