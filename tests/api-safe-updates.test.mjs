import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

/**
 * Hosted Supabase loads "safeupdate" for every API request: an UPDATE or DELETE without WHERE fails, also inside a function.
 * SQL run directly, as in tests and by hand, does not have it, so only reading the functions shows the problem beforehand.
 */
const strip = (sql) => sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/'(?:[^']|'')*'/g, "''");
const unsafe = (sql) => [...strip(sql).matchAll(/\b(?:update\s+(?:only\s+)?[a-z_"]+(?:\.[a-z_"]+)?(?:\s+(?:as\s+)?[a-z_]+)?\s+set|delete\s+from)\b[^;]*/gi)].map(([found]) => found).filter((found) => !/\bwhere\b/i.test(found) && !/\bdo\s+update\s+set\b/i.test(found));

test("no database function changes a table without WHERE, because the API refuses that", async () => {
  assert.equal(unsafe("begin update public.a set b = 'x; y where'; end").length, 1); assert.equal(unsafe("delete from public.a;").length, 1);
  assert.equal(unsafe("update public.a x set b = 'one; two' where x.id = 1; delete from a where true;").length, 0);
  const lite = await createSupabaseLite();
  const { rows } = await lite.db.query("select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang where n.nspname = 'public' and l.lanname in ('plpgsql', 'sql')");
  assert.ok(rows.length > 100);
  assert.deepEqual(rows.flatMap((row) => unsafe(row.prosrc).map((found) => `${row.proname}: ${found.slice(0, 90)}`)), []);
  // The check finds the fault it was written for.
  await lite.db.exec(readFileSync(new URL("../supabase/rollbacks/0135_creative_studio_switch_where.sql", import.meta.url), "utf8"));
  const before = await lite.db.query("select prosrc from pg_proc where proname = 'creative_studio_set_switch'"); assert.equal(unsafe(before.rows[0].prosrc).length, 1);
  await lite.db.close?.();
});
