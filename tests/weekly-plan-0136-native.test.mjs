/**
 * Requested weeks on NATIVE PostgreSQL 17.6, with eight connections that
 * genuinely race. Opt-in: VOOM_PG17_PREFIX (docs/testing.md). A throwaway
 * cluster on a Unix socket; no network, hosted database or real data.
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
  bin = join(PREFIX, "node_modules/@embedded-postgres", platform, "native/bin"); dir = mkdtempSync(join(tmpdir(), "pg17-0136-"));
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "supabase_admin", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-p 54336 -k ${dir} -c listen_addresses=''`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  const connect = async () => { const client = new Client({ host: dir, port: 54336, user: "supabase_admin", database: "postgres" }); await client.connect(); return client; };
  root = await connect(); await root.query(SCAFFOLD);
  for (const file of readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort()) if (file.endsWith(".sql")) await root.query(migrationSql(file));
  for (let i = 0; i < 8; i += 1) workers.push(await connect());
});
test.after(async () => {
  if (skip) return;
  for (const client of [...workers, root]) await client?.end().catch(() => {});
  try { execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" }); } finally { rmSync(dir, { recursive: true, force: true }); }
});
const one = async (client, sql, args) => Object.values((await client.query(sql, args)).rows[0] ?? {})[0];

test("eight racing workers, four customers, random refusals: every date asked and answered once, no deadlock", { skip, timeout: 60_000 }, async () => {
  const customers = await Promise.all(Array.from({ length: 4 }, async () => {
    const owner = randomUUID();
    await root.query("insert into auth.users(id) values($1)", [owner]);
    const business = await one(root, "insert into businesses(owner_user_id,plan,automation_level,timezone) values($1,'free','manual','UTC') returning id", [owner]);
    const conversation = await one(root, "insert into mara_conversations(owner_user_id) values($1) returning id", [owner]);
    const plan = await one(root, "insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until) values($1,$2,'g','s','daily',current_date,current_date+6) returning id", [owner, business]);
    const slots = (await root.query("select to_char(now() at time zone 'UTC'+make_interval(days=>n),'YYYY-MM-DD')||'|instagram_post' k from generate_series(0,6) n")).rows.map((row) => row.k);
    return { owner, plan, conversation, slots };
  }));
  const save = (client, c) => client.query("select save_requested_plan_slots($1,$2,$3)", [c.owner, c.plan, c.slots]);
  await Promise.all(customers.map((c, n) => save(workers[n], c)));
  await root.query("update plan_slot_generation_attempts set updated_at=now()-interval '5 minutes'");
  const answered = [], refused = []; let finished = false;
  const work = async (client, seed) => {
    let turn = seed;
    while (!finished) {
      turn += 1;
      if (turn % 11 === 0) await save(client, customers[turn % 4]); // the customer presses Replenish again
      const due = (await client.query("select * from next_requested_plan_slots(50) where wait_ms<=0")).rows;
      if (!due.length) { await new Promise((done) => setTimeout(done, 5)); continue; }
      const row = due[turn % due.length], c = customers.find((item) => item.owner === row.owner_user_id), base = [row.owner_user_id, row.plan_id, row.slot_key];
      const lease = (await client.query("select * from claim_plan_slot_generation($1,$2,$3,60)", base)).rows[0];
      if (!lease) continue;
      const held = [...base, lease.lease_id, lease.fence];
      if (!await one(client, "select 1 from mara_drafts where owner_user_id=$1 and source_plan_id=$2 and source_plan_item_key=$3", base)) {
        const begun = await one(client, "select begin_plan_slot_attempt($1,$2,$3,$4,$5,'planning_only')", held);
        if (begun.state === "generate" && (turn + answered.length) % 5 === 0 && refused.length < 12) {
          refused.push(row.slot_key); assert.equal(await one(client, "select finish_plan_slot_attempt($1,$2,$3,$4,$5,'retry_wait',null,1)", held), true);
          // Time passes for everyone's wait.
          await root.query("update plan_slot_generation_attempts set retry_at=now()-interval '1 second' where state='retry_wait'"); await root.query("update plan_provider_cooldown set until=now()-interval '1 second'");
        } else if (begun.state === "generate") {
          answered.push(`${row.owner_user_id} ${row.slot_key}`);
          assert.equal(await one(client, "select finish_plan_slot_attempt($1,$2,$3,$4,$5,'ready','{\"concept\":\"x\"}')", held), true);
          await client.query("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,source_plan_id,source_plan_item_key) values($1,$4,'instagram_post','instagram','t','c',$2,$3)", [...base, c.conversation]);
          assert.equal(await one(client, "select mark_plan_slot_persisted($1,$2,$3,$4,$5)", held), true);
        }
      }
      await client.query("select release_plan_slot_generation($1,$2,$3,$4)", held.slice(0, 4));
    }
  };
  const watch = (async () => { for (const end = Date.now() + 40_000; Date.now() < end;) { if (answered.length >= 28 && await one(root, "select count(*)::int from mara_drafts") >= 28) break; await new Promise((done) => setTimeout(done, 20)); } finished = true; })();
  await Promise.all([...workers.map((client, n) => work(client, n * 7 + 1)), watch]);
  assert.ok(refused.length > 0, "refusals really happened");
  assert.equal(answered.length, 28); assert.equal(new Set(answered).size, 28, "no date was paid for twice");
  for (const c of customers) {
    assert.equal(await one(root, "select count(distinct source_plan_item_key)::int from mara_drafts where owner_user_id=$1 and status='draft'", [c.owner]), 7);
    assert.deepEqual(await one(root, "select plan_request_progress($1)", [c.owner]), { remaining: 0, retry: 0, unconfirmed: 0, paused: false });
  }
});
