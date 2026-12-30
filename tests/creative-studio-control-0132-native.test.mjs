/**
 * Studio spending and the stop switch on NATIVE PostgreSQL 17.6, with eight
 * connections that genuinely race. Opt-in: VOOM_PG17_PREFIX (docs/testing.md).
 * A throwaway cluster on a Unix socket; no network, hosted database or real data.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SCAFFOLD, migrationSql } from "./helpers/pglite-supabase.mjs";

const PREFIX = process.env.VOOM_PG17_PREFIX, skip = !PREFIX && "set VOOM_PG17_PREFIX to run native PostgreSQL 17 validation";
let bin, dir, root; const workers = [];
test.before(async () => {
  if (skip) return;
  const { Client } = createRequire(join(PREFIX, "package.json"))("pg"), platform = readdirSync(join(PREFIX, "node_modules/@embedded-postgres"))[0];
  bin = join(PREFIX, "node_modules/@embedded-postgres", platform, "native/bin"); dir = mkdtempSync(join(tmpdir(), "pg17-0132-"));
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "supabase_admin", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-p 54332 -k ${dir} -c listen_addresses=''`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  const connect = async () => { const client = new Client({ host: dir, port: 54332, user: "supabase_admin", database: "postgres" }); await client.connect(); return client; };
  root = await connect(); await root.query(SCAFFOLD);
  for (const file of readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort()) if (file.endsWith(".sql")) await root.query(migrationSql(file));
  await root.query("update creative_studio_switch set stopped=false,reason='test'");
  for (let i = 0; i < 8; i += 1) workers.push(await connect());
});
test.after(async () => {
  if (skip) return;
  for (const client of [...workers, root]) await client?.end().catch(() => {});
  try { execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" }); } finally { rmSync(dir, { recursive: true, force: true }); }
});

const one = async (sql, args) => (await root.query(sql, args)).rows[0];
const budget = async (cap) => { await root.query("update creative_lab_budgets set closed_at=now() where closed_at is null"); return (await one("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values($1,'{cafe}','test owner',now()+interval '1 day') returning id", [cap])).id; };
const film = async () => (await one("insert into creative_studio_productions(created_by,brief_key,mode,wish) values($1,'cafe','paid','{}') returning id", [randomUUID()])).id;
const hold = (client, id, usd = 0.3) => client.query("select creative_studio_hold_spend($1,'look',$2) h", [id, usd]).then((result) => result.rows[0].h);
const settle = (client, id, holds, usd) => client.query("update creative_studio_productions set requests=requests||$2::jsonb where id=$1", [id, JSON.stringify(holds.map((item) => ({ step: "look", hold: item, usd, costBasis: "stated_by_provider" })))]);
const counted = async (id) => Number((await one("select reserved_usd r from creative_lab_budgets where id=$1", [id])).r);

test("eight workers asking at once never set more aside than the limit, and room given back is used once", { skip }, async () => {
  const cap = 2, id = await budget(cap), films = await Promise.all(workers.map(film)), held = films.map(() => []);
  const ask = () => Promise.all(workers.flatMap((client, n) => [0, 1, 2].map(() => hold(client, films[n]).then((got) => { if (got) held[n].push(got); return got; }))));
  assert.equal((await ask()).filter(Boolean).length, 6, "6 x 0.30 fit into 2.00"); assert.equal(await counted(id), 1.8);
  // Every settled request is reported by several workers at once, while others ask for the room.
  const first = held.map((list) => [...list]); await Promise.all(workers.flatMap((client, n) => films.flatMap((item, k) => (first[k].length ? [settle(client, item, first[k], 0.05), hold(client, films[n]).then((got) => { if (got) held[n].push(got); })] : []))));
  const rows = (await root.query("select state,reserved_usd::float r,actual_usd::float a from creative_studio_spend where budget_id=$1", [id])).rows, truth = rows.reduce((sum, row) => sum + (row.state === "settled" ? row.a : row.r), 0);
  assert.equal(rows.filter((row) => row.state === "settled").length, 6, "each once"); assert.ok(rows.length > 6, "the room was used"); assert.ok(Math.abs(await counted(id) - truth) < 1e-6, `counted ${await counted(id)}, really ${truth}`); assert.ok(truth <= cap);
  const perFilm = Number((await one("select sum(reserved_usd) r from creative_studio_productions where id = any($1)", [films])).r); assert.ok(Math.abs(perFilm - truth) < 1e-6, "the films agree with the budget");
});

test("once stop is pressed, no request that was on its way gets money", { skip }, async () => {
  await budget(50); const films = await Promise.all(workers.map(film)); let stopped = false; const late = [];
  const running = workers.slice(1).map(async (client, n) => { for (const end = Date.now() + 10_000; Date.now() < end;) { const after = stopped; try { const got = await hold(client, films[n], 0.001); if (got && after) late.push(got); } catch (reason) { assert.match(reason.message, /creative_studio_stopped/); return "stopped"; } } return "finished"; });
  await new Promise((done) => setTimeout(done, 15)); const pressed = Date.now(); await workers[0].query("update creative_studio_switch set stopped=true"); stopped = true; assert.ok(Date.now() - pressed < 2000, "stop never has to wait for a gap in the requests");
  const ends = await Promise.all(running), before = (await one("select count(*)::int n from creative_studio_spend")).n; assert.deepEqual(late, []); assert.ok(ends.includes("stopped"), "the race was real");
  await assert.rejects(hold(root, films[0]), /creative_studio_stopped/); assert.equal((await one("select count(*)::int n from creative_studio_spend")).n, before); await root.query("update creative_studio_switch set stopped=false"); assert.ok(await hold(root, films[0]));
});
