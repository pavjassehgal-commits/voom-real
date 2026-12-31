/**
 * A week the customer asked for is finished whatever their plan. Real workflow
 * code and real SQL (PGlite); only the AI provider and the passing of time are
 * simulated. No media, approval or publishing call is possible.
 */
import "./helpers/fixed-clock.mjs?at=2026-12-24T08:00:00Z";
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach, beforeEach } from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { pgrest } from "./helpers/pgrest-lite.mjs";
import { SYNTHETIC_CHANNEL_ENV } from "./helpers/channel-connections.mjs";

Object.assign(process.env, SYNTHETIC_CHANNEL_ENV);
const { AiError } = await import("../lib/ai/types.ts");
const { runOwnerWorkflow } = await import("../lib/voom/workflow/service.ts");
const { finishRequestedPlans, resumeDuePlanSlots } = await import("../lib/voom/workflow/plan-resumption.ts");
const { loadWorkflowSnapshot, loadPlanRequestProgress } = await import("../lib/voom/workflow/read.ts");
const { planReplenishOutcome, marketingPlanSnapshot } = await import("../lib/voom/workflow/marketing-plan.ts");

let db, admin, next, calls, requests, elapsed, script;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
beforeEach(async () => { ({ db } = await createSupabaseLite()); admin = pgrest(db); next = 10; calls = 0; requests = []; elapsed = 0; script = () => "ok"; });
afterEach(() => db.close());

/** Time passes for every stored moment, exactly as it would for a waiting worker. */
async function pass(ms) {
  elapsed += ms;
  const ago = `make_interval(secs=>${ms / 1000})`;
  await q(`update plan_slot_generation_attempts set retry_at=retry_at-${ago},updated_at=updated_at-${ago}`);
  await q(`update plan_slot_generation_leases set leased_until=leased_until-${ago}`);
  await q(`update plan_provider_cooldown set until=until-${ago}`);
}
const limited = (seconds) => new AiError("rate_limited", "busy", seconds, true);
const planningDeps = {
  performanceContext: async () => null,
  provider: { structured: async (request) => {
    calls += 1;
    const slot = JSON.parse(request.messages[1].content).assignedSocialSlot;
    requests.push({ owner: request.usage.ownerId, at: elapsed, slot });
    const answer = await script(calls, request.usage.ownerId);
    if (answer instanceof Error) throw answer;
    return request.parse({ concept: `Idea ${calls}`, hook: "A clear hook", caption: `A practical update number ${calls}.`, cta: "Visit us", hashtags: [],
      description: "A useful description for the video.", script: slot.format === "post" ? [] : ["Open", "Explain", "Show", "Close"], visualBrief: "Natural light" });
  } },
};
const mediaDeps = new Proxy({}, { get(_t, name) { if (name === "then") return undefined; throw new Error(`paid media must not start (${String(name)})`); } });

async function customer({ plan = "free", mode = "assisted", frequency = "daily" } = {}) {
  const owner = `aaaaaaaa-0000-4000-8000-0000000001${next++}`;
  await q("insert into auth.users(id) values($1)", [owner]);
  // Raw ledger row absent: like Cat, this Free account has no automatic planning.
  await q(`insert into businesses(owner_user_id,plan,automation_level,preferred_channels,brand_name,main_goal,content_frequency,timezone,onboarding_completed)
    values($1,$2,$3,array['Instagram'],'B','Grow awareness',$4,'UTC',true)`, [owner, plan, mode, frequency]);
  await q("delete from voom_credit_ledger where owner_user_id=$1", [owner]);
  await q(`insert into instagram_connections(owner_user_id,instagram_user_id,status,username,scopes,token_expires_at)
    values($1::uuid,right($1::uuid::text,12),'connected','synthetic',array['instagram_business_basic','instagram_business_content_publish'],now()+interval '50 days')`, [owner]);
  return owner;
}
const run = (_admin, input) => runOwnerWorkflow(admin, { ...input, planningDeps, mediaDeps });
const press = (ownerId, extra = {}) => run(admin, { ownerId, trigger: "replenish", stage: "planning_only", ...extra });
const worker = (budgetMs) => finishRequestedPlans(admin, { run, sleep: pass, clock: () => elapsed, budgetMs });
const posts = (owner) => q("select id,status,content,source_plan_item_key k,approved_content_version av from mara_drafts where owner_user_id=$1 order by source_plan_item_key", [owner]);
const states = async (owner) => Object.fromEntries((await q("select slot_key,state from plan_slot_generation_attempts where owner_user_id=$1", [owner])).map((row) => [row.slot_key, row.state]));
async function assertTextOnly(owner) {
  for (const table of ["mara_media_generations", "mara_pending_actions", "content_calendar_items", "instagram_publish_queue", "tiktok_publish_queue", "youtube_publish_queue", "linkedin_publish_queue", "postonce_tiktok_publish_queue", "voom_credit_ledger"]) {
    assert.equal((await q(`select count(*)::int n from ${table} where owner_user_id=$1`, [owner]))[0].n, 0, table);
  }
  assert.ok((await posts(owner)).every((post) => post.status === "draft" && post.av === null), "nothing is approved");
}
const assertOnePerDate = async (owner, count) => {
  const dates = (await posts(owner)).map((post) => post.k.slice(0, 10));
  assert.equal(dates.length, count); assert.equal(new Set(dates).size, count, "one post per date");
};

test("a Free account's week finishes by itself after the speed limit, keeping the first post and the customer informed", async () => {
  const owner = await customer();
  // Two answers a minute, like the real limit.
  const recent = [];
  script = () => { while (recent.length && recent[0] <= elapsed - 60_000) recent.shift(); if (recent.length >= 2) return limited(Math.ceil((recent[0] + 60_000 - elapsed) / 1000)); recent.push(elapsed); return "ok"; };
  const first = await press(owner);
  assert.equal(first.created, 2); assert.equal(first.mode, "manual", "no automatic planning on this account");
  const kept = await posts(owner);
  const snapshot = marketingPlanSnapshot(await loadWorkflowSnapshot(admin, owner));
  assert.deepEqual(snapshot.planning, { remaining: 5, retry: 0, unconfirmed: 0 });
  const outcome = planReplenishOutcome(first, snapshot);
  assert.equal(outcome.state, "in_progress"); assert.equal(outcome.remaining, 5); assert.equal(outcome.added, 2);

  const before = await q("select plan,automation_level,allow_automatic_paid_media,updated_at from businesses where owner_user_id=$1", [owner]);
  const done = await worker(280_000);
  assert.equal(done.added, 5); assert.equal(done.failed, 0);
  await assertOnePerDate(owner, 7); await assertTextOnly(owner);
  const now = await posts(owner);
  for (const post of kept) assert.deepEqual(now.find((row) => row.id === post.id), post, "earlier posts are untouched");
  assert.equal((await loadWorkflowSnapshot(admin, owner)).planning, undefined, "nothing is left waiting");
  assert.deepEqual(await q("select plan,automation_level,allow_automatic_paid_media,updated_at from businesses where owner_user_id=$1", [owner]), before);
  const total = calls;
  assert.deepEqual(await worker(280_000), { added: 0, dropped: 0, failed: 0 });
  assert.equal((await press(owner)).created, 0); assert.equal(calls, total, "a finished week costs nothing more");
  assert.ok(calls - 7 <= 7, `${calls - 7} free refusals for 7 paid answers`);
});

test("finishing a requested week never becomes standing automatic planning", async () => {
  for (const mode of ["assisted", "manual", "I decide everything"]) {
    const owner = await customer({ mode });
    calls = 0; script = (n) => n === 3 ? limited(20) : "ok";
    await press(owner); await worker(200_000);
    await assertOnePerDate(owner, 7);
    await q("update mara_drafts set status='rejected' where owner_user_id=$1", [owner]);
    const spent = calls;
    assert.equal((await run(admin, { ownerId: owner, trigger: "scheduled" })).created, 0, `${mode}: scheduled planning stays off`);
    await worker(200_000); assert.equal(calls, spent, `${mode}: nothing new is started`);
  }
  // A caller cannot widen it into media or approvals either, even on a full plan.
  const max = await customer({ plan: "max", mode: "autopilot" });
  calls = 0; script = (n) => n === 2 ? limited(20) : "ok";
  await press(max);
  await finishRequestedPlans(admin, { run: (_a, input) => run(admin, { ...input, stage: "full", trigger: "scheduled" }), sleep: pass, clock: () => elapsed, budgetMs: 200_000 });
  await assertOnePerDate(max, 7); await assertTextOnly(max);
});

test("the speed limit is shared: every customer waits for it, waits grow, and customers take turns", async () => {
  const owners = [await customer(), await customer(), await customer()];
  // The limit is hit first; then each press while waiting must not contact the provider at all.
  script = () => limited(17);
  await press(owners[0]); assert.equal(calls, 1);
  await press(owners[1]); await press(owners[2]);
  assert.equal(calls, 1, "a known limit is not tested again by other customers");
  // Refused three more times: each wait is at least the provider's and grows.
  let refusals = 3; script = () => refusals-- > 0 ? limited(1) : "ok";
  const started = requests.length;
  await worker(1_000_000);
  const at = requests.slice(started).map((entry) => entry.at);
  const waits = [at[1] - at[0], at[2] - at[1], at[3] - at[2]];
  assert.ok(waits[0] < waits[1] && waits[1] < waits[2] && waits[0] >= 15_000, `waits ${waits}`);
  const order = requests.slice(started + 3).map((entry) => entry.owner);
  assert.equal(new Set(order.slice(0, 3)).size, 3, "one post each before anyone gets a second");
  for (const owner of owners) { await assertOnePerDate(owner, 7); await assertTextOnly(owner); }
});

test("two workers and a customer pressing again at the same time still make one post per date", async () => {
  const owners = [await customer(), await customer()];
  script = (n) => n <= 1 ? limited(10) : new Promise((resolve) => setTimeout(() => resolve("ok"), 5));
  for (const owner of owners) await press(owner);
  await pass(200_000);
  const lease = { slotLeaseWait: { pollMs: 5, maxWaitMs: 400 } };
  const paced = (_a, input) => run(admin, { ...input, ...lease });
  const nap = async () => { await new Promise((resolve) => setTimeout(resolve, 5)); };
  const start = Date.now();
  const again = () => finishRequestedPlans(admin, { run: paced, sleep: nap, clock: () => Date.now() - start, budgetMs: 8_000 });
  const before = calls;
  await Promise.all([again(), again(), press(owners[0], lease), press(owners[1], lease)]);
  for (const owner of owners) { await assertOnePerDate(owner, 7); await assertTextOnly(owner); }
  assert.equal(calls - before, 14, "one paid request per post");
});

test("a crash loses nothing: untouched dates resume, a paid answer is reused, a lost answer is never paid for twice", async () => {
  const owner = await customer();
  const day = (n) => new Date(Date.parse("2026-12-24T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
  // The process dies during the second date, after the provider was contacted.
  let die; const dead = new Promise((_resolve, reject) => { die = reject; });
  script = (n) => n === 2 ? dead : "ok";
  const crashed = press(owner).catch(() => null);
  while (calls < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const during = await states(owner);
  assert.equal(Object.values(during).filter((state) => state === "queued").length, 5, "the rest of the week was saved before the crash");
  assert.deepEqual(await worker(10_000), { added: 0, dropped: 0, failed: 0 }, "a live worker is left alone");
  await pass(660_000); script = () => "ok"; // its lease runs out
  const result = await worker(280_000);
  assert.equal(result.added, 5); await assertOnePerDate(owner, 6); await assertTextOnly(owner);
  assert.equal(calls, 7, "every date was asked for once");
  assert.deepEqual((await loadWorkflowSnapshot(admin, owner)).planning, { remaining: 0, retry: 0, unconfirmed: 1 });
  // The first worker wakes up late: it is fenced out and cannot add a second post.
  die(new AiError("unavailable", "late", undefined, true, "transport")); await crashed;
  await assertOnePerDate(owner, 6);

  // Paid answer stored, crash before the post was saved.
  const other = await customer();
  script = (n) => n === 8 ? "ok" : limited(30);
  const broken = pgrest(db); const from = broken.from;
  broken.from = (table) => { const chain = from(table); if (table === "mara_drafts") chain.upsert = () => { throw new Error("connection lost"); }; return chain; };
  await runOwnerWorkflow(broken, { ownerId: other, trigger: "replenish", stage: "planning_only", planningDeps, mediaDeps });
  assert.equal((await posts(other)).length, 0);
  const paid = Object.entries(await states(other)).filter(([, state]) => state === "ready").map(([key]) => key);
  assert.equal(paid.length, 1); assert.equal(paid[0].slice(0, 10), day(0));
  const spent = calls; script = () => "ok";
  await pass(60_000); await worker(200_000);
  await assertOnePerDate(other, 7);
  assert.equal(calls - spent, 6, "the stored answer is used without another request");
});

test("provider failures end truthfully: bad answers stop after three, a lost answer waits for a person, setup faults cost nothing", async () => {
  const owner = await customer({ frequency: "weekly" });
  script = () => new AiError("malformed_response", "bad", undefined, false, "structured_schema_validation");
  await press(owner); await worker(1_000_000);
  assert.equal(calls, 3, "three attempts at most");
  assert.deepEqual(await loadPlanRequestProgress(admin, owner), { remaining: 0, retry: 1, unconfirmed: 0 });
  // The customer asks again, explicitly.
  await admin.rpc("retry_exhausted_plan_slots", { p_owner: owner }); script = () => "ok";
  await press(owner); await assertOnePerDate(owner, 1);

  const lost = await customer({ frequency: "weekly" });
  calls = 0; script = () => new AiError("unavailable", "lost", undefined, true, "transport");
  await press(lost); await worker(1_000_000);
  assert.equal(calls, 1, "a lost answer is never asked for again by itself");
  assert.deepEqual(await loadPlanRequestProgress(admin, lost), { remaining: 0, retry: 0, unconfirmed: 1 });
  const failed = planReplenishOutcome(await press(lost), await loadWorkflowSnapshot(admin, lost));
  assert.equal(failed.state, "failed"); assert.equal(calls, 1);

  const unset = await customer({ frequency: "weekly" });
  let tries = 0;
  await press(unset, { targetDates: [] });
  const key = `${new Date(Date.now()).toISOString().slice(0, 10)}|instagram_post`;
  const planId = (await q("select id from marketing_plans where owner_user_id=$1", [unset]))[0].id;
  await admin.rpc("save_requested_plan_slots", { p_owner: unset, p_plan: planId, p_slots: [key] });
  await pass(180_000);
  const idle = await finishRequestedPlans(admin, { run: async () => { tries += 1; throw new Error("not_configured"); }, sleep: pass, clock: () => elapsed, budgetMs: 200_000 });
  assert.equal(tries, 1, "a fault that repeats is not hammered"); assert.equal(idle.failed, 1);
});

test("an outage costs one date, not the week: planning waits longer each time and then finishes", async () => {
  const owner = await customer(), second = await customer();
  script = () => new AiError("unavailable", "down", undefined, true, "transport");
  const pressed = await press(owner);
  assert.equal(calls, 1, "one lost answer stops the run");
  assert.equal(planReplenishOutcome(pressed, await loadWorkflowSnapshot(admin, owner)).state, "in_progress");
  assert.deepEqual(await loadPlanRequestProgress(admin, owner), { remaining: 6, retry: 0, unconfirmed: 1 });
  await press(second); assert.equal(calls, 1, "nobody else is sent into the same outage");
  assert.deepEqual(await loadPlanRequestProgress(admin, second), { remaining: 7, retry: 0, unconfirmed: 0 });
  // Twenty more minutes without the provider, with the five-minute job running.
  for (let n = 0; n < 4; n += 1) await worker(300_000);
  assert.ok(calls <= 4, `only ${calls} dates were risked`);
  const lost = calls; script = () => "ok";
  await worker(1_500_000);
  assert.equal((await posts(owner)).length + (await posts(second)).length, 14 - lost);
  assert.equal(calls, 14, "every date was asked for exactly once");
  for (const id of [owner, second]) assert.equal((await loadPlanRequestProgress(admin, id)).remaining, 0);
});

test("a paused account still gets the week it asked for and nothing else; a changed mind and a removed channel are respected", async () => {
  const owner = await customer();
  script = (n) => n > 2 ? limited(20) : "ok";
  await press(owner);
  await q("update businesses set automation_paused_at=now() where owner_user_id=$1", [owner]);
  const pausedAt = await q("select automation_paused_at from businesses where owner_user_id=$1", [owner]);
  script = () => "ok"; assert.equal((await worker(200_000)).added, 5);
  await assertOnePerDate(owner, 7); await assertTextOnly(owner);
  assert.deepEqual(await q("select automation_paused_at from businesses where owner_user_id=$1", [owner]), pausedAt, "still paused");
  await assert.rejects(run(admin, { ownerId: owner, trigger: "scheduled" }), /automation_paused/, "automation itself stays off");

  // Pressing while already paused works the same way.
  const changed = await customer();
  await q("update businesses set automation_paused_at=now() where owner_user_id=$1", [changed]);
  calls = 0; script = (n) => n > 2 ? limited(20) : "ok";
  await press(changed); await pass(120_000); script = () => "ok"; const spent = calls;
  // Fewer posts a week: dates that were waiting for the old rhythm are dropped.
  await press(changed, { cadence: "weekly" }); await worker(200_000);
  assert.equal(calls, spent); assert.equal((await posts(changed)).length, 2);
  assert.equal(await loadPlanRequestProgress(admin, changed).then((p) => p.remaining), 0);

  const other = await customer();
  calls = 0; script = (n) => n > 1 ? limited(20) : "ok";
  await press(other);
  await q("update businesses set automation_plan_channel_opt_outs=array['instagram'],preferred_channels='{}' where owner_user_id=$1", [other]);
  script = () => "ok"; const paid = calls;
  const result = await worker(200_000);
  assert.equal(calls, paid, "no words are bought for a channel the customer removed"); assert.equal(result.dropped, 6);
});

test("the older recovery ignores requested weeks, browsers cannot reach any of it, and 0136 can be undone", async () => {
  const owner = await customer({ plan: "max", mode: "autopilot" });
  script = (n) => n > 1 ? limited(5) : "ok";
  await press(owner); await pass(60_000);
  let old = 0; await resumeDuePlanSlots(admin, { run: async () => { old += 1; return { failures: [] }; } });
  assert.equal(old, 0);
  for (const fn of ["save_requested_plan_slots(uuid,uuid,text[])", "requested_plan_slot_state()", "waiting_requested_plan_slots(uuid,uuid)", "next_requested_plan_slots(integer)", "plan_request_progress(uuid)", "postpone_requested_plan_slot(uuid,uuid,text,integer)", "drop_requested_plan_slot(uuid,uuid,text)"]) {
    for (const role of ["anon", "authenticated"]) assert.equal((await q("select has_function_privilege($1,'public.'||$2,'execute') ok", [role, fn]))[0].ok, false, `${role} ${fn}`);
  }
  assert.equal((await q("select has_table_privilege('authenticated','plan_provider_cooldown','select') ok"))[0].ok, false);
  const count = (await posts(owner)).length;
  await db.exec(readFileSync(new URL("../supabase/rollbacks/0136_weekly_plan_requests.sql", import.meta.url), "utf8"));
  assert.equal((await posts(owner)).length, count);
  assert.equal((await q("select count(*)::int n from information_schema.columns where table_name='plan_slot_generation_attempts' and column_name='requested_at'"))[0].n, 0);
  await db.exec(readFileSync(new URL("../supabase/migrations/0136_weekly_plan_requests.sql", import.meta.url), "utf8"));
});
