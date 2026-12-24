/**
 * Channel continuity: a disconnected or expired account pauses new automatic
 * work without touching existing drafts; a new customer's own first week needs
 * no connection; TikTok through PostOnce is plannable. Real workflow code and
 * real SQL (PGlite). No provider, media or publishing call is possible.
 */
// Counts a full week from today, so it starts at noon; tests/late-evening-plan.test.mjs covers the last hour of the day.
import "./helpers/fixed-clock.mjs?at=2026-12-24T12:00:00Z";
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { pgrest } from "./helpers/pgrest-lite.mjs";
import { SYNTHETIC_CHANNEL_ENV } from "./helpers/channel-connections.mjs";

Object.assign(process.env, SYNTHETIC_CHANNEL_ENV);
const POSTONCE_ENV = {
  POSTONCE_API_KEY: ["po", "live", "synthetic_not_real"].join("_"), POSTONCE_TIKTOK_ADAPTER_ENABLED: "true", POSTONCE_TIKTOK_ROUTING_ENABLED: "true",
  POSTONCE_EXTERNAL_ID_SECRET: "s".repeat(64), POSTONCE_CONNECT_REDIRECT_URL: "https://example.invalid/api/integrations/postonce/callback",
};
const { isPostOnceTikTokAvailable } = await import("../lib/postonce/config.ts");
const { runOwnerWorkflow } = await import("../lib/voom/workflow/service.ts");
const { runCoordinatorForOwner } = await import("../lib/coordinator/service.ts");
const { loadWorkflowSnapshot } = await import("../lib/voom/workflow/read.ts");
const { requirePlanChannelReadiness } = await import("../lib/voom/workflow/channel-readiness.ts");
const { planReplenishOutcome, marketingPlanSnapshot } = await import("../lib/voom/workflow/marketing-plan.ts");
const { firstWeekReady } = await import("../lib/voom/setup.ts");

let db, admin, calls = 0, next = 10;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
before(async () => { ({ db } = await createSupabaseLite()); admin = pgrest(db); });
after(() => db.close());

const planningDeps = {
  performanceContext: async () => null,
  provider: { structured: async (request) => {
    calls += 1;
    const { assignedSocialSlot: slot } = JSON.parse(request.messages[1].content);
    const text = slot.channel === "linkedin";
    return request.parse({
      concept: `Idea ${calls}`, hook: text ? "" : "A clear hook", caption: `A practical update number ${calls}.`, cta: "Visit us", hashtags: [],
      description: text ? "" : "A useful description for the video.",
      script: text || slot.format === "post" ? [] : ["Open", "Explain", "Show a detail", "Close"], visualBrief: text ? "" : "Natural light",
    });
  } },
};
const mediaDeps = new Proxy({}, { get(_t, name) { if (name === "then") return undefined; throw new Error(`paid media must not start (${String(name)})`); } });

async function customer({ mode = "assisted", preferred = ["Instagram"], setupDone = true } = {}) {
  const owner = `aaaaaaaa-0000-4000-8000-0000000001${next++}`;
  await q("insert into auth.users(id) values($1)", [owner]);
  await q(`insert into businesses(owner_user_id,plan,automation_level,preferred_channels,brand_name,main_goal,content_frequency,timezone,onboarding_completed)
    values($1,'max',$2,$3,'B','Grow awareness','daily','UTC',$4)`, [owner, mode, preferred, setupDone]);
  return owner;
}
const connectInstagram = (owner) => q(`insert into instagram_connections(owner_user_id,instagram_user_id,status,username,scopes,token_expires_at)
  values($1::uuid,right($1::uuid::text,12),'connected','synthetic',array['instagram_business_basic','instagram_business_content_publish'],now()+interval '50 days')`, [owner]);
const businessId = async (owner) => (await q("select id from businesses where owner_user_id=$1", [owner]))[0].id;
const run = (owner, options = {}) => runOwnerWorkflow(admin, { ownerId: owner, stage: "planning_only", trigger: "scheduled", planningDeps, mediaDeps, ...options });
const drafts = (owner) => q("select id,social_channel,content,status,content_version,source_plan_id,source_plan_item_key,proposed_publish_at from mara_drafts where owner_user_id=$1 order by id", [owner]);
const shown = async (owner) => (await loadWorkflowSnapshot(admin, owner)).items.map((item) => item.draftId).sort();
const sideEffects = async (owner) => {
  const counts = {};
  for (const table of ["mara_media_generations", "mara_pending_actions", "instagram_publish_queue", "tiktok_publish_queue", "youtube_publish_queue", "linkedin_publish_queue", "postonce_tiktok_publish_queue", "voom_credit_ledger"]) {
    counts[table] = (await q(`select count(*)::int n from ${table} where owner_user_id=$1${table === "voom_credit_ledger" ? " and status<>'granted'" : ""}`, [owner]))[0].n;
  }
  return Object.values(counts).reduce((a, b) => a + b, 0);
};

for (const [name, breakIt] of Object.entries({
  "expired token": "update instagram_connections set token_expires_at=now()-interval '1 hour' where owner_user_id=$1",
  "status expired": "update instagram_connections set status='expired' where owner_user_id=$1",
  "publishing permission removed": "update instagram_connections set scopes=array['instagram_business_basic'] where owner_user_id=$1",
  "connection row deleted": "delete from instagram_connections where owner_user_id=$1",
})) for (const mode of ["assisted", "autopilot"]) {
  test(`${mode}: ${name} keeps every draft, pauses new work and resumes after reconnection`, async () => {
    const owner = await customer({ mode });
    await connectInstagram(owner);
    assert.equal((await run(owner, { trigger: "replenish" })).created, 7);
    const original = await drafts(owner);
    const plan = await q("select id,selected_channels from marketing_plans where owner_user_id=$1", [owner]);
    // One open date proves pausing and resuming, not just idempotent reuse.
    const removed = original[3];
    await q("delete from mara_drafts where id=$1", [removed.id]);
    await q("delete from plan_slot_generation_attempts where owner_user_id=$1 and slot_key=$2", [owner, removed.source_plan_item_key]);
    const kept = original.filter((draft) => draft.id !== removed.id);

    await q(breakIt, [owner]);
    const before = calls;
    for (const options of [{}, { stage: undefined }, { trigger: "replenish" }]) {
      const paused = await run(owner, options);
      assert.equal(paused.blockedReason, "no_connected_social_channels");
      assert.equal(paused.created, 0);
    }
    assert.equal(calls, before, "no generation for a paused channel");
    assert.deepEqual(await drafts(owner), kept, "drafts, text, dates and plan links are untouched");
    assert.deepEqual(await shown(owner), kept.map((draft) => draft.id).sort());
    assert.deepEqual(await q("select id,selected_channels from marketing_plans where owner_user_id=$1", [owner]), plan, "same plan, same chosen channels");
    assert.equal(await sideEffects(owner), 0);

    await q("delete from instagram_connections where owner_user_id=$1", [owner]);
    await connectInstagram(owner);
    const resumed = await run(owner);
    assert.equal(resumed.created, 1, "only the open date is filled");
    const now = await drafts(owner);
    assert.deepEqual(now.filter((draft) => kept.some((old) => old.id === draft.id)), kept);
    assert.equal(now.length, 7);
    assert.equal(new Set(now.map((draft) => draft.source_plan_item_key.slice(0, 10))).size, 7, "one post per date");
    assert.equal((await run(owner)).created, 0);
  });
}

test("with another channel still connected, paused drafts keep their dates, get no approval card, and are never duplicated", async () => {
  const owner = await customer({ preferred: ["Instagram", "LinkedIn"] });
  await connectInstagram(owner);
  await q(`insert into linkedin_connections(owner_user_id,business_id,display_name,scopes,status,token_expires_at)
    values($1,$2,'Synthetic',array['w_member_social'],'connected',now()+interval '50 days')`, [owner, await businessId(owner)]);
  await run(owner, { trigger: "replenish" });
  const original = await drafts(owner);
  assert.deepEqual([...new Set(original.map((draft) => draft.social_channel))].sort(), ["instagram", "linkedin"]);
  const removed = original.find((draft) => draft.social_channel === "instagram");
  await q("delete from mara_drafts where id=$1", [removed.id]);
  await q("update instagram_connections set status='expired' where owner_user_id=$1", [owner]);

  const state = await runCoordinatorForOwner(admin, owner, await businessId(owner), { trigger: "ui_read" });
  assert.deepEqual(state.evaluation.gaps.map((gap) => gap.date), [removed.source_plan_item_key.slice(0, 10)], "a paused draft still covers its date");
  // A full Assisted run would normally open approval cards for Instagram drafts.
  await run(owner, { stage: undefined });
  const now = await drafts(owner);
  for (const old of original.filter((draft) => draft.id !== removed.id)) assert.deepEqual(now.find((draft) => draft.id === old.id), old);
  assert.equal(now.length, 7);
  assert.equal(now.find((draft) => !original.some((old) => old.id === draft.id)).social_channel, "linkedin", "the open date goes to the connected channel");
  assert.equal(await sideEffects(owner), 0);

  await q("update instagram_connections set status='connected' where owner_user_id=$1", [owner]);
  const resumed = await run(owner, { stage: undefined });
  assert.equal(resumed.created, 0);
  assert.equal(resumed.awaitingApproval, now.filter((draft) => draft.social_channel === "instagram").length, "approval resumes for the kept drafts");
});

test("an explicit opt-out still removes only that channel's unapproved drafts, connected or not", async () => {
  for (const connected of [true, false]) {
    const owner = await customer();
    await connectInstagram(owner);
    await run(owner, { trigger: "replenish" });
    const approved = (await drafts(owner))[0];
    await q("update mara_drafts set status='approved' where id=$1", [approved.id]);
    if (!connected) await q("update instagram_connections set status='expired' where owner_user_id=$1", [owner]);
    await q("update businesses set preferred_channels=array['YouTube'] where owner_user_id=$1", [owner]);
    await run(owner);
    const now = await drafts(owner);
    assert.equal(now.length, 7, "nothing is deleted");
    assert.deepEqual(now.filter((draft) => draft.source_plan_id).map((draft) => draft.id), [approved.id]);
  }
});

test("a new customer's own first week needs no connection; nothing else gets that exception", async () => {
  const owner = await customer({ preferred: ["Instagram", "TikTok"], setupDone: false });
  // Scheduled automation, a full-stage run and the coordinator stay connected-only.
  const start = calls;
  assert.equal((await run(owner)).blockedReason, "no_connected_social_channels");
  assert.equal((await run(owner, { trigger: "replenish", stage: "full" })).blockedReason, "no_connected_social_channels");
  await runCoordinatorForOwner(admin, owner, await businessId(owner), { trigger: "cron" });
  assert.equal(calls, start);
  assert.equal((await drafts(owner)).length, 0);

  const result = await run(owner, { trigger: "replenish" });
  assert.equal(result.created, 7);
  const snapshot = marketingPlanSnapshot(await loadWorkflowSnapshot(admin, owner));
  assert.equal(firstWeekReady({ snapshot, outcome: planReplenishOutcome(result, snapshot) }), true, "setup can finish");
  const made = await drafts(owner);
  assert.deepEqual([...new Set(made.map((draft) => draft.social_channel))].sort(), ["instagram", "tiktok"]);
  assert.ok(made.every((draft) => draft.status === "draft"));
  assert.equal(await sideEffects(owner), 0, "drafts only: no media, credits, approvals or queue rows");
  assert.equal((await run(owner, { trigger: "replenish" })).created, 0, "a retry reuses the saved week");

  await q("update businesses set onboarding_completed=true where owner_user_id=$1", [owner]);
  await q("delete from mara_drafts where id=$1", [made[2].id]);
  const later = calls;
  for (const trigger of ["scheduled", "replenish"]) assert.equal((await run(owner, { trigger })).blockedReason, "no_connected_social_channels");
  assert.equal(calls, later);
  assert.equal((await shown(owner)).length, 6, "the first week stays visible after setup");
});

test("the first-week exception respects opt-outs, pause and an unreadable connection", async () => {
  const optedOut = await customer({ preferred: ["Instagram", "TikTok"], setupDone: false });
  await q("update businesses set automation_plan_channel_opt_outs=array['tiktok'] where owner_user_id=$1", [optedOut]);
  await run(optedOut, { trigger: "replenish" });
  assert.deepEqual([...new Set((await drafts(optedOut)).map((draft) => draft.social_channel))], ["instagram"]);

  const paused = await customer({ setupDone: false });
  await q("update businesses set automation_paused_at=now() where owner_user_id=$1", [paused]);
  assert.equal((await run(paused, { trigger: "replenish" })).blockedReason, "no_connected_social_channels");

  const outage = await customer({ setupDone: false });
  await assert.rejects(runOwnerWorkflow(pgrest(db, { failTables: new Set(["instagram_connections"]) }), { ownerId: outage, stage: "planning_only", trigger: "replenish", planningDeps }), /plan_channel_readiness_unavailable/);
});

test("TikTok through PostOnce is plannable only while connected and released, and stays unapproved and unqueued", async (t) => {
  const previous = Object.fromEntries(Object.keys(POSTONCE_ENV).map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const owner = await customer({ preferred: ["TikTok"] }), stranger = await customer({ preferred: ["TikTok"] });
  const id = await businessId(owner);
  const tiktok = async (who = owner, client = admin) => (await requirePlanChannelReadiness(client, who)).find((entry) => entry.channel === "tiktok").connected;
  await q(`insert into postonce_tiktok_connections(owner_user_id,business_id,external_user_id,postonce_account_id,status,verified_at)
    values($1,$2,$3,'acct','connected',now())`, [owner, id, `voom-b-${"a".repeat(32)}`]);
  assert.equal(await tiktok(), false, "PostOnce is off in this deployment");
  Object.assign(process.env, POSTONCE_ENV);
  assert.equal(isPostOnceTikTokAvailable(), true);
  assert.equal(await tiktok(), false, "no release");
  await q("insert into postonce_tiktok_business_releases(business_id,owner_user_id,daily_send_limit,released_by) values($1,$2,1,'probe')", [id, owner]);
  assert.equal(await tiktok(), true);
  assert.equal(await tiktok(stranger), false, "another business gains nothing");

  assert.equal((await run(owner, { stage: undefined })).created, 7);
  const made = await drafts(owner);
  assert.ok(made.every((draft) => draft.social_channel === "tiktok" && draft.status === "draft"));
  assert.equal(await sideEffects(owner), 0);

  await assert.rejects(tiktok(owner, pgrest(db, { failTables: new Set(["postonce_tiktok_connections"]) })), /plan_channel_readiness_unavailable/);
  for (const [off, on] of [
    ["update postonce_tiktok_connections set status='reconnect_required' where owner_user_id=$1", "update postonce_tiktok_connections set status='connected' where owner_user_id=$1"],
    ["update postonce_tiktok_business_releases set revoked_at=now(),revoked_reason='probe' where owner_user_id=$1", "update postonce_tiktok_business_releases set revoked_at=null,revoked_reason=null where owner_user_id=$1"],
  ]) {
    await q(off, [owner]);
    assert.equal(await tiktok(), false);
    assert.equal((await run(owner)).blockedReason, "no_connected_social_channels");
    assert.deepEqual(await drafts(owner), made);
    await q(on, [owner]);
    assert.equal(await tiktok(), true);
  }
});

test("both recovery audit tables are append-only for the server role; release functions still write them", async () => {
  for (const table of ["plan_slot_release_audit", "video_plan_reconciliation_audit"]) {
    const allowed = async (role, privilege) => (await q("select has_table_privilege($1,$2,$3) ok", [role, `public.${table}`, privilege]))[0].ok;
    for (const privilege of ["SELECT", "INSERT"]) assert.equal(await allowed("service_role", privilege), true, `${table} ${privilege}`);
    for (const privilege of ["UPDATE", "DELETE", "TRUNCATE", "TRIGGER", "REFERENCES"]) assert.equal(await allowed("service_role", privilege), false, `${table} ${privilege}`);
    for (const role of ["anon", "authenticated"]) for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) assert.equal(await allowed(role, privilege), false, `${role} ${table} ${privilege}`);
  }
});
