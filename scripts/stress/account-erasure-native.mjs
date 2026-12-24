// Account file removal on native PostgreSQL (opt-in, local only, synthetic data):
// many deletions, many workers, rollbacks and crashed workers over separate connections.
//   VOOM_PG_MODULES=/dir-with-embedded-postgres-and-pg node scripts/stress/account-erasure-native.mjs
// Exits 1 on any violation. Not part of `npm test`.
import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startStressApp } from "../../tests/helpers/customer-stress-app.mjs";
import { STORAGE_OBJECTS, objectStorage } from "../../tests/helpers/storage-objects.mjs";

if (!process.env.VOOM_PG_MODULES) { console.error("Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed."); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, "package.json"));
const EmbeddedPostgres = req("embedded-postgres").default ?? req("embedded-postgres");
const { Pool, types } = req("pg");
types.setTypeParser(20, Number); types.setTypeParser(1700, Number);
const REPO = new URL("../../", import.meta.url);
const SCAFFOLD = readFileSync(new URL("tests/helpers/pglite-supabase.mjs", REPO), "utf8").match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const dir = mkdtempSync(path.join(tmpdir(), "voom-erasure-pg-"));
const port = 55472;
const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "local-only", port, persistent: false,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
let failures = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : ` ${detail}`}`); if (!ok) failures++; };

await pg.initialise(); await pg.start();
const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", password: "local-only", database: "postgres", max: 24 });
pool.on("error", () => {});
try {
  await pool.query("create extension if not exists pgcrypto");
  await pool.query(SCAFFOLD);
  for (const file of readdirSync(new URL("supabase/migrations/", REPO)).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(readFileSync(new URL(`supabase/migrations/${file}`, REPO), "utf8").replace(/^\s*create extension[^\n]*$/gim, ""));
  }
  await pool.query(STORAGE_OBJECTS);
  const s = await startStressApp(pool);
  const { eraseDeletedAccountStorage } = await import("../../lib/account/storage-erasure.ts");
  const { app } = await import("../../tests/helpers/customer-stress-app.mjs");
  const count = async (sql, args) => (await s.q(sql, args))[0].n;
  const fill = (id, n) => s.q("insert into storage.objects(bucket_id,name) select (array['mara-media','brand-kit','youtube-uploads','voom-email-assets'])[1+g%4], $1||'/f/'||g||'.bin' from generate_series(1,$2::int) g", [id, n]);
  const left = (id) => count("select count(*)::int n from storage.objects where name like $1||'/%'", [id]);
  const live = [], gone = [];
  for (let i = 0; i < 12; i++) { const o = await s.customer(); await fill(o.id, 250); (i % 2 ? live : gone).push(o.id); }

  // Which run removed each file: a file removed by two runs would mean two workers held one job.
  const seen = new Map(), holders = new Map(); let overlap = 0;
  const store = (run) => objectStorage(async (sql, args) => { const rows = await s.q(sql, args); for (const { name } of rows) seen.set(name, [...(seen.get(name) ?? []), run]); return rows; }, {
    async beforeRemove(_bucket, names) { const id = names[0].split("/")[0]; if (holders.has(id) && holders.get(id) !== run) overlap++; holders.set(id, run); await new Promise((r) => setTimeout(r, 5)); },
  });
  await Promise.all(gone.map((id) => s.q("delete from auth.users where id=$1", [id])));
  check(await count("select count(*)::int n from account_storage_erasures") === gone.length, "A  six simultaneous account deletions record six jobs");
  const runs = await Promise.all(Array.from({ length: 8 }, (_, i) => eraseDeletedAccountStorage({ rpc: app.admin.rpc, storage: store(i) })));
  check(overlap === 0 && [...seen.values()].every((r) => r.length === 1) && runs.reduce((n, r) => n + r.accounts, 0) === gone.length,
    "B  eight workers at once: each job held by one worker, each file removed once", JSON.stringify({ overlap, runs }));
  check((await Promise.all(gone.map(left))).every((n) => n === 0) && (await Promise.all(live.map(left))).every((n) => n === 250), "C  deleted accounts are empty; all 1,500 files of live accounts remain");

  let bad = 0;
  for (let round = 0; round < 20; round++) {
    const o = await s.customer(); await fill(o.id, 20);
    const client = await pool.connect();
    try { await client.query("begin"); await client.query("delete from auth.users where id=$1", [o.id]);
      const during = await eraseDeletedAccountStorage({ rpc: app.admin.rpc, storage: store("early") });
      if (during.accounts !== 0 || await left(o.id) !== 20) bad++;
      await client.query(round % 2 ? "commit" : "rollback");
    } finally { client.release(); }
    await eraseDeletedAccountStorage({ rpc: app.admin.rpc, storage: store("late") });
    if (await left(o.id) !== (round % 2 ? 0 : 20)) bad++;
  }
  check(bad === 0, "D  20 deletions racing a worker: nothing is removed before the deletion commits, nothing at all if it rolls back", String(bad));

  // The worker is killed mid-job: its lease runs out, another takes over, and the first one's late answer is ignored.
  const o = await s.customer(); await fill(o.id, 300); await s.q("delete from auth.users where id=$1", [o.id]);
  const [first] = await s.q("select * from claim_account_storage_erasures(1)");
  check((await s.q("select * from claim_account_storage_erasures(1)")).length === 0, "E1 a held job is not handed out twice");
  await s.q("update account_storage_erasures set claimed_until=now()-interval '1 second' where owner_user_id=$1", [o.id]);
  await eraseDeletedAccountStorage({ rpc: app.admin.rpc, storage: store("second") });
  const stale = (await s.q("select finish_account_storage_erasure($1,$2,0,'storage_refused') r", [o.id, first.claim]))[0].r;
  const refused = await s.q("select * from account_storage_erasure_objects($1,$2)", [o.id, first.claim]).then(() => false, (e) => /claim_lost/.test(e.message));
  check(stale === "claim_lost" && refused && await left(o.id) === 0 && await count("select count(*)::int n from account_storage_erasures where owner_user_id=$1 and status='settling'", [o.id]) === 1, "E2 a crashed worker's job is taken over and its late answer is ignored");
} finally {
  await pool.end().catch(() => {}); await pg.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `${failures} failure(s)` : "all races held");
process.exit(failures ? 1 : 0);
