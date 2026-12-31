/**
 * "New idea from MARA" on real SQL (PGlite) and the real service. Only the AI
 * provider is simulated. No media, approval or publishing call is possible.
 */
import "./helpers/fixed-clock.mjs?at=2026-12-31T14:00:00Z";
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { afterEach, beforeEach } from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { pgrest } from "./helpers/pgrest-lite.mjs";

registerHooks({ resolve(s, c, next) { const doubles = {
  "@/lib/voom/server-data": "export async function getCurrentUser(){return globalThis.__user?{id:globalThis.__user}:null}",
  "@/utils/supabase/admin": "export function createAdminClient(){return globalThis.__db}",
}; return doubles[s] ? { url: "data:text/javascript," + encodeURIComponent(doubles[s]), shortCircuit: true } : next(s, c); } });
const { AiError } = await import("../lib/ai/types.ts");
const { regeneratePlanIdea } = await import("../lib/voom/workflow/new-idea.ts");
const route = await import("../app/api/plan/items/[id]/new-idea/route.ts");

const OWNER = "aaaaaaaa-0000-4000-8000-000000000101", OTHER = "aaaaaaaa-0000-4000-8000-000000000102";
let db, admin, plan, conversation, calls, answer, sent;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const video = (format) => ["reel", "video", "short"].includes(format);
const provider = { structured: async (request) => {
  calls += 1; const payload = JSON.parse(request.messages[1].content); sent.push(payload);
  const reply = await answer(payload, calls);
  if (reply instanceof Error) throw reply;
  const format = payload.assignedSocialSlot.format;
  return request.parse({ concept: "Nine cats, one sofa", hook: video(format) ? "Who gets the sofa?" : "", caption: "Our cats have opinions about seating.", cta: "Come and sit", hashtags: ["#CatCafe", "#ChristmasFood"],
    description: payload.assignedSocialSlot.channel === "youtube" ? "A gentle look at who really owns the sofa." : "", script: video(format) ? ["A sofa, empty", "One cat claims it", "Then eight more", "A guest finds a corner"] : [], visualBrief: "Soft lamplight on a crowded sofa.", ...reply });
} };
const go = (id, version = 1, deps = {}) => regeneratePlanIdea(admin, OWNER, id, version, { provider, ...deps });
const SLOTS = {
  tiktok: ["2027-01-01T15:15:00Z", "tiktok_video", "tiktok_video", "tiktok", "video"],
  reel: ["2027-01-02T15:30:00Z", "instagram_reel", "reel", "instagram", "reel"],
  post: ["2027-01-06T14:30:00Z", "instagram_post", "instagram_post", "instagram", "post"],
  short: ["2027-01-05T15:30:00Z", "youtube_short", "youtube_short", "youtube", "short"],
};
async function draft(name, extra = {}) {
  const [at, key, kind, channel, format] = SLOTS[name];
  const meta = { concept: "Christmas Food", hook: "Old hook", cta: "Old", hashtags: ["ChristmasFood"], script: ["A cat sniffs gingerbread"], productionGuidance: "Festive jingle", ideaBasis: { kind: "verified_trend", topic: "Christmas food" },
    tiktokPrivacy: "SELF_ONLY", futureSetting: "keep", autopilotAwaitingMedia: { contentVersion: 1 }, planWordsReview: { version: 1, fingerprint: "x" }, ...extra };
  const [row] = await q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,source_plan_id,source_plan_item_key,social_channel,social_format,media_brief,content_meta)
    values($1,$2,$3,'Label','Christmas Food','Holiday treats for you. #ChristmasFood',$4,$5,$6,$7,$8,'Gingerbread',$9) returning id`, [OWNER, conversation, kind, at, plan, `${at.slice(0, 10)}|${key}`, channel, format, JSON.stringify(meta)]);
  return row.id;
}
const row = async (id) => (await q("select * from mara_drafts where id=$1", [id]))[0];
const everything = async () => JSON.stringify(await q("select * from mara_drafts order by id"));
async function assertWordsOnly() {
  for (const table of ["mara_media_generations", "mara_pending_actions", "content_calendar_items", "instagram_publish_queue", "tiktok_publish_queue", "youtube_publish_queue", "linkedin_publish_queue", "postonce_tiktok_publish_queue", "post_draft_assets", "creative_studio_productions"])
    assert.equal((await q(`select count(*)::int n from ${table} where owner_user_id=$1`, [OWNER]))[0].n, 0, table);
  assert.equal((await q("select count(*)::int n from mara_drafts where status='approved' or approved_content_version is not null"))[0].n, 0);
}
let ledger;
const credits = async () => JSON.stringify(await q("select * from voom_credit_ledger order by 1"));
beforeEach(async () => {
  ({ db } = await createSupabaseLite()); admin = pgrest(db); globalThis.__db = admin; calls = 0; sent = []; answer = () => ({});
  for (const owner of [OWNER, OTHER]) {
    await q("insert into auth.users(id) values($1)", [owner]);
    await q("insert into businesses(owner_user_id,plan,automation_level,brand_name,main_goal,timezone) values($1,'free','assisted','Cat','More visits','Asia/Dubai')", [owner]);
  }
  conversation = (await q("insert into mara_conversations(owner_user_id) values($1) returning id", [OWNER]))[0].id;
  plan = (await q(`insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until)
    select $1,id,'g','s','daily','2026-12-31','2027-01-06' from businesses where owner_user_id=$1 returning id`, [OWNER]))[0].id;
  ledger = await credits();
});
afterEach(() => db.close());

for (const name of Object.keys(SLOTS)) test(`${name}: a whole new idea in exactly the same slot, the old one kept in the Library`, async () => {
  const id = await draft(name), before = await row(id);
  const result = await go(id), after = await row(id);
  for (const key of ["id", "kind", "channel", "social_channel", "social_format", "source_plan_id", "source_plan_item_key", "conversation_id"]) assert.deepEqual(after[key], before[key], key);
  assert.equal(after.proposed_publish_at.toISOString(), before.proposed_publish_at.toISOString());
  assert.equal(result.version, 2); assert.equal(after.content_version, 2); assert.equal(after.status, "draft");
  assert.equal(after.title, "Nine cats, one sofa"); assert.match(after.content, /opinions about seating/);
  assert.doesNotMatch(JSON.stringify([after.title, after.content, after.content_meta, after.media_brief]), /Christmas|gingerbread|Festive|Old/i, "nothing of the old idea is left behind");
  if (name !== "post") assert.deepEqual(after.content_meta.script, ["A sofa, empty", "One cat claims it", "Then eight more", "A guest finds a corner"]);
  assert.match(name === "post" || name === "reel" ? after.media_brief : after.content_meta.productionGuidance, /crowded sofa/);
  assert.equal(after.content_meta.tiktokPrivacy, "SELF_ONLY"); assert.equal(after.content_meta.futureSetting, "keep");
  assert.equal(after.content_meta.autopilotAwaitingMedia, undefined, "Autopilot gets no standing permission to approve it");
  assert.equal(after.content_meta.planWordsReview, undefined, "the owner reviews the new words");
  const [copy, ...more] = await q("select * from mara_drafts where owner_user_id=$1 and id<>$2", [OWNER, id]);
  assert.equal(more.length, 0); assert.equal(copy.status, "rejected"); assert.equal(copy.source_plan_id, null); assert.equal(copy.content, before.content);
  assert.deepEqual(copy.content_meta.script, before.content_meta.script); assert.deepEqual(copy.content_meta.replacedInPlan, { draftId: id, version: 1 });
  assert.equal(calls, 1); assert.equal(sent[0].scheduledFor.localDate ?? sent[0].scheduledFor.date, SLOTS[name][0].slice(0, 10)); assert.ok(sent[0].seasonalCalendar);
  await assertWordsOnly(); assert.equal(await credits(), ledger);
});

test("two presses at once, and a late repeat of the first: MARA is asked once and one post exists", async () => {
  const id = await draft("tiktok"); let open; const gate = new Promise((done) => { open = done; }); answer = async () => { await gate; return {}; };
  const both = [go(id), go(id), go(id)].map((one) => one.then(() => "ok", (reason) => reason.message));
  await new Promise((done) => setTimeout(done, 300)); open();
  const outcomes = await Promise.all(both);
  assert.equal(outcomes.filter((one) => one === "ok").length, 1); assert.equal(outcomes.filter((one) => /already working/.test(one)).length, 2);
  await assert.rejects(go(id), /changed/); assert.equal(calls, 1);
  assert.equal((await q("select count(*)::int n from mara_drafts"))[0].n, 2, "the post and its earlier idea");
});

test("a failed, busy, lost or unusable answer changes nothing and can be tried again", async () => {
  const id = await draft("tiktok"), before = await everything();
  for (const [reply, message] of [[() => new AiError("rate_limited", "busy", 60, true), /busy/], [() => new TypeError("fetch failed"), /could not finish/], [() => ({ script: ["Too thin"] }), /could not finish/], [() => ({ caption: "" }), /could not finish/]]) {
    answer = reply; await assert.rejects(go(id), message); assert.equal(await everything(), before);
  }
  answer = () => ({}); assert.equal((await go(id)).version, 2);
});

test("words that do not suit the day are corrected once, then refused; the original stays", async () => {
  const id = await draft("post"); // Wednesday evening
  answer = (_p, n) => (n === 1 ? { caption: "Sundays are for soft paws." } : {});
  await go(id); assert.equal(calls, 2); assert.ok(sent[1].timingCorrection); assert.doesNotMatch((await row(id)).content, /Sunday|Christmas/);
  const other = await draft("reel"), before = await row(other);
  answer = () => ({ caption: "Celebrate Boxing Day with us today." }); calls = 0;
  await assert.rejects(go(other), /not changed/); assert.equal(calls, 2); assert.deepEqual(await row(other), before);
});

test("an edit made while MARA is writing wins, and no stray copy is left", async () => {
  const id = await draft("reel");
  answer = async () => { await q("update mara_drafts set content='My own words' where id=$1", [id]); return {}; };
  await assert.rejects(go(id), /changed/); assert.equal((await row(id)).content, "My own words");
  assert.equal((await q("select count(*)::int n from mara_drafts"))[0].n, 1);
});

test("anything already approved, queued, made, awaited or in a campaign is refused before MARA is asked", async () => {
  const cases = {
    approved: ["reel", (id) => q("update mara_drafts set status='approved' where id=$1", [id])],
    rejected: ["reel", (id) => q("update mara_drafts set status='rejected' where id=$1", [id])],
    "past its time": ["reel", (id) => q("update mara_drafts set proposed_publish_at='2026-12-31T13:00:00Z' where id=$1", [id])],
    "a picture": ["post", (id) => q("insert into post_draft_assets(owner_user_id,draft_id,storage_path,mime_type,origin,display_name,byte_size,status) values($1,$2,$3,'image/png','uploaded_asset','x.png',10,'uploaded')", [OWNER, id, `${OWNER}/x.png`])],
    "a video being made": ["reel", (id) => q("insert into mara_media_generations(owner_user_id,conversation_id,draft_id,media_type,status,prompt,aspect_ratio,idempotency_key) values($1,$2,$3,'video','generating','x','9:16',gen_random_uuid())", [OWNER, conversation, id])],
    "a video whose outcome is unknown": ["reel", (id) => q("insert into mara_media_generations(owner_user_id,conversation_id,draft_id,media_type,status,error_code,prompt,aspect_ratio,idempotency_key) values($1,$2,$3,'video','failed','submission_uncertain','x','9:16',gen_random_uuid())", [OWNER, conversation, id])],
    "an open decision": ["reel", (id) => q("insert into mara_pending_actions(owner_user_id,conversation_id,tool_name,summary,sanitized_arguments,new_value,idempotency_key,status) values($1,$2,'choose_reel_production','x',jsonb_build_object('draftId',$3::text),'{}',gen_random_uuid(),'pending')", [OWNER, conversation, id])],
    "a review still finishing": ["reel", (id) => q("update mara_drafts set content_meta=content_meta||'{\"planWeeklyBatches\":{\"b\":{\"state\":\"started\"}}}' where id=$1", [id])],
  };
  for (const [name, [slot, prepare]] of Object.entries(cases)) {
    await q("delete from mara_pending_actions"); await q("delete from mara_media_generations"); await q("delete from post_draft_assets"); await q("delete from mara_drafts");
    const id = await draft(slot); await prepare(id); const before = await everything();
    await assert.rejects(go(id, (await row(id)).content_version), undefined, name); assert.equal(await everything(), before, name);
  }
  await q("delete from mara_drafts"); const id = await draft("reel");
  for (const table of ["post_draft_assets", "mara_media_generations", "creative_studio_productions", "voom_campaign_actions", "mara_pending_actions", "instagram_publish_queue", "tiktok_publish_queue"]) {
    await assert.rejects(regeneratePlanIdea(pgrest(db, { failTables: new Set([table]) }), OWNER, id, 1, { provider }), /safely/, table);
  }
  for (const [table, columns, values] of [["creative_studio_productions", "post_id", "id"], ["voom_campaign_actions", "draft_id", "id"], ["instagram_publish_queue", "draft_id", "id"]]) {
    const found = { ...admin, from: (name) => name === table ? { select: () => { const chain = new Proxy({}, { get: (_t, key) => key === "then" ? (done) => done({ data: [{ id, status: "scheduled" }], error: null }) : () => chain }); return chain; } } : admin.from(name) };
    await assert.rejects(regeneratePlanIdea(found, OWNER, id, 1, { provider }), /campaign|on its way|already has/, `${table} ${columns} ${values}`);
  }
  assert.equal(calls, 0);
});

test("the route: signed in, same account, valid request, own post", async () => {
  const id = await draft("reel"), post = (user, headers, body, target = id) => { globalThis.__user = user; return route.POST(new Request("http://local/x", { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id: target }) }); };
  assert.equal((await post(null, {}, {})).status, 401);
  assert.equal((await post(OWNER, {}, { version: 1 })).status, 409);
  assert.equal((await post(OWNER, { "X-VOOM-Owner": OWNER }, { version: 1, approve: true })).status, 400);
  assert.equal((await post(OWNER, { "X-VOOM-Owner": OWNER }, { version: 1 }, "nope")).status, 404);
  assert.equal((await post(OTHER, { "X-VOOM-Owner": OTHER }, { version: 1 })).status, 404);
  assert.equal((await post(OWNER, { "X-VOOM-Owner": OWNER }, { version: 9 })).status, 409);
  assert.equal(calls, 0);
});
