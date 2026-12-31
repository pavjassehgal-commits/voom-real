// Films for posts that already exist: every kind of post, and the older engine beside them.
// Real migrations and the real credit ledger, with stand-in AI.
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test, { after, beforeEach } from "node:test";
import { pgrest } from "./helpers/pgrest-lite.mjs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { importApp } from "./helpers/rendered-surface.mjs";

const customer = await importApp("lib/creative/studio/customer.ts"), views = await importApp("lib/creative/studio/customer-views.ts"), clips = await importApp("lib/creative/studio/own-clips.ts"), material = await importApp("lib/creative/studio/material.ts");
const runner = await importApp("lib/creative/studio/runner.ts"), language = await importApp("lib/creative/studio/language.ts"), { writeMp4 } = await importApp("lib/creative/studio/mp4.ts"), { SAMPLES } = await importApp("lib/creative/studio/samples.ts"), { creditCostForFilm } = await importApp("lib/billing/credits.ts");
const { RECORDED } = await importApp("lib/creative/studio/recorded.ts"), { simulatedDirector } = await importApp("lib/creative/studio/simulate.ts"), { AREAS } = await importApp("lib/creative/studio/final.ts");
const { undrawable } = language, sharp = (await import("sharp")).default;
const photo = new Uint8Array(await sharp({ create: { width: 864, height: 1152, channels: 3, background: "#f2f2f2" } }).composite([{ input: { create: { width: 300, height: 900, channels: 3, background: "#e06a1b" } }, left: 280, top: 120 }]).jpeg().toBuffer());

const opening = new Uint8Array(await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#ddd" } }).jpeg().toBuffer());
const { db } = await createSupabaseLite(); after(() => db.close());
const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "bbbbbbbb-0000-4000-8000-000000000002", ASSET = "11111111-0000-4000-8000-000000000001", q = async (text, values) => (await db.query(text, values)).rows;
const stored = new Map(), key = (bucket, path) => `${bucket}:${path}`;
const storage = { from: (bucket) => ({
  upload: async (path, bytes, { upsert } = {}) => { if (!upsert && stored.has(key(bucket, path))) return { data: null, error: { message: "exists" } }; stored.set(key(bucket, path), new Uint8Array(bytes)); return { data: {}, error: null }; },
  download: async (path) => (stored.has(key(bucket, path)) ? { data: new Blob([stored.get(key(bucket, path))]), error: null } : { data: null, error: { message: "missing" } }),
  remove: async (paths) => { for (const path of paths) stored.delete(key(bucket, path)); return { data: [], error: null }; },
  createSignedUrl: async (path) => ({ data: { signedUrl: `https://files.invalid/${path}` }, error: null }), createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: `https://files.invalid/${path}`, error: null })), error: null }),
  createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://files.invalid/put/${path}`, path }, error: null }),
}) };
const admin = { ...pgrest(db), storage }, ENV = { VOOM_CREATIVE_LAB_ENABLED: "true", VOOM_STUDIO_CUSTOMERS_ENABLED: "true", NEXT_PUBLIC_SUPABASE_URL: "https://staging.invalid" }; let clock = Date.now();
/** A film file of the right length with nothing in it. */
const movie = (seconds, { width = 720, height = 1280 } = {}) => writeMp4({ width, height, fps: 30, avcC: Uint8Array.from([1, 100, 0, 40, 255, 225, 0, 0, 1, 0, 0]), video: Array.from({ length: Math.round(seconds * 30) }, (_, n) => ({ data: Uint8Array.from([0, 0, 0, 1, 9]), key: n % 60 === 0, ticks: 1000 })) });
const drawer = (over = {}) => { const calls = []; return { calls, makesAac: async () => true, small: async (clip) => { calls.push("small"); return clip.subarray(0, clip.length); },
  hear: async (files) => { calls.push("hear"); return Object.fromEntries(Object.keys(files).map((id) => [id, { heard: [{ start: 0.2, end: 2 }], width: 720, height: 1280, seconds: 8 }])); },
  render: async (production, files, size) => { calls.push(size); if (over.fail) throw new Error("browser_crashed"); if (over.blocked && size === "review") return { ok: false, blocked: over.blocked }; const seconds = language.duration(production); return { ok: true, film: movie(seconds), sound: over.sound ?? "aac", notes: [], seconds }; } }; };
const deps = (owner = A, over = {}) => ({ admin, env: ENV, now: () => clock, owner, renderer: drawer(), director: () => { throw new Error("nothing paid may be asked"); }, makers: () => { throw new Error("nothing paid may be asked"); }, allowance: async () => { throw new Error("nothing paid may be asked"); }, ...over });
const NO = { register: "any", people: "any", note: "" }, wanted = (over = {}) => ({ wish: NO, product: true, photos: [ASSET], clips: [], ...over }), soon = () => clock + 60_000;
const ledger = async (id) => (await q("select status,credits from voom_credit_ledger where generation_id=$1", [id]))[0] ?? null, film = async (id) => (await q("select * from creative_studio_productions where id=$1", [id]))[0];
const planned = async (d = deps(), input = wanted()) => { const id = await customer.startFilm(d, input); assert.equal(await customer.workOnFilm(d, id, soon()), "customer"); return id; };
const approve = async (d, id) => customer.approveFilm(d, { id, credits: customer.priceOf(await runner.readProduction(admin, id, d.owner)) });

const allow = (id, active = true) => q("insert into creative_studio_access(owner_user_id,active,reason) values($1,$2,'test') on conflict (owner_user_id) do update set active=$2", [id, active]), stop = (stopped) => q("update creative_studio_switch set stopped=$1", [stopped]);
beforeEach(async () => {
  stored.clear(); clock = Date.now(); for (const sample of Object.values(SAMPLES)) for (const name of Object.values(sample.files.clips)) stored.set(key("creative-lab", `samples/${name}`), movie(8));
  await db.exec("delete from auth.users; update creative_studio_switch set stopped=false,reason='test'");
  for (const [id, name] of [[A, "tumble"], [B, "Other"]]) {
    await q("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.invalid`]);
    await q("insert into businesses(owner_user_id,brand_name,brand_description,industry,plan,automation_level) values($1,$2,'One bottle.','Homeware','max','assisted') on conflict (owner_user_id) do update set plan='max',brand_name=excluded.brand_name,brand_description=excluded.brand_description,industry=excluded.industry", [id, name]);
    await allow(id);
    const path = `${id}/product/${ASSET}.jpg`; stored.set(key("brand-kit", path), photo);
    await q("insert into brand_kits(owner_user_id,version,source,brief,answers,assets) values($1,1,'brand_hub','It does not leak.',$2,$3)", [id, JSON.stringify({ offerings: ["The bottle"], avoid: { rules: ["No mountains"], words: ["hydration"] }, facts_confirmed: ["Steel body"] }), JSON.stringify([{ id: ASSET, kind: "product", path, mimeType: "image/jpeg", byteSize: photo.length, description: "The bottle", chips: [], look: "", describedBy: "owner" }])]);
  }
});

const engine = await importApp("lib/creative/studio/engine.ts"), posts = await importApp("lib/creative/studio/post.ts"), director = await importApp("lib/creative/studio/director.ts"), service = await importApp("lib/mara/video-service.ts"), media = await importApp("lib/voom/workflow/media.ts"), native = await importApp("lib/social/video-generation.ts"), plan = await importApp("lib/voom/workflow/rolling-plan.ts");
const CONVERSATION = "44444444-0000-4000-8000-000000000001", CAMPAIGN = "55555555-0000-4000-8000-000000000001", GOES_OUT = "2099-01-05T09:00:00.000Z", NATIVE = { tiktok_video: ["tiktok", "video"], youtube_short: ["youtube", "short"] };
let count = 0; const newId = () => `66666666-0000-4000-8000-${String(++count).padStart(12, "0")}`;
/** A planned post the way Voom keeps one. */
async function planned_(kind = "reel", { owner = A, meta = {}, asset, content = "Steel. Cold for a day.", title = "The bag test" } = {}) {
  const id = newId(), [social, format] = NATIVE[kind] ?? [null, null];
  await q("insert into mara_conversations(id,owner_user_id,title) values($1,$2,'t') on conflict do nothing", [owner === A ? CONVERSATION : CONVERSATION.replace("4444-0", "4445-0"), owner]);
  await q("insert into mara_drafts(id,owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,status,social_channel,social_format,content_meta) values($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11)", [id, owner, owner === A ? CONVERSATION : CONVERSATION.replace("4444-0", "4445-0"), kind, social ?? "instagram", title, content, GOES_OUT, social, format, JSON.stringify({ concept: "Turn a full bag upside down", script: ["Bag upside down", "Nothing leaks"], cta: "See the bottle", ...meta })]);
  if (asset) await attach(id, asset, owner); return id;
}
const attach = (id, name, owner = A) => q("insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'mine.mp4','video/mp4',1000,'uploaded_asset','uploaded') on conflict(owner_user_id,draft_id) do update set storage_path=excluded.storage_path", [owner, id, `${owner}/posts/${name}-${id}.mp4`]);
const draft = async (id) => (await q("select * from mara_drafts where id=$1", [id]))[0], asset = async (id) => (await q("select storage_path from post_draft_assets where draft_id=$1", [id]))[0]?.storage_path ?? null;
const planFor = async (post, d = deps()) => { const id = await customer.startFilm(d, { post }); assert.equal(await customer.workOnFilm(d, id, soon()), "customer"); return id; };
const finish = async (id, d = deps()) => { assert.equal(await customer.workOnFilm(d, id, soon()), "over"); const row = await film(id); assert.equal(row.stage, "ready", row.error_code); return row; };
const only = async (table, where = "true") => Number((await q(`select count(*)::int n from ${table} where ${where}`))[0].n);
const FLAGS = { VOOM_CREATIVE_LAB_ENABLED: "true", VOOM_STUDIO_CUSTOMERS_ENABLED: "true" }; const flags = (on) => { for (const [name, value] of Object.entries(FLAGS)) if (on) process.env[name] = value; else delete process.env[name]; process.env.NEXT_PUBLIC_SUPABASE_URL = "https://staging.invalid"; };
after(() => flags(false));

test("a film goes into its planned post and everything decided about that post stays", async () => {
  const post = await planned_("reel", { asset: "old" });
  await q("insert into voom_campaigns(id,owner_user_id,kind,name,is_automated,goal,start_at,end_at,offer_details,campaign_notes,channels) values($1,$2,'multi','Back to school',true,'drive_sales',now(),'2099-02-01','20% off until Sunday','Say nothing about winter','{instagram}')", [CAMPAIGN, A]);
  await q("insert into voom_campaign_actions(owner_user_id,campaign_id,slot,channel,stage,title,purpose,scheduled_for,status,draft_id,idempotency_key) values($1,$2,0,'instagram_reel','conversion','Reel','Show that it never leaks',$3,'approved',$4,'0123456789abcdef')", [A, CAMPAIGN, GOES_OUT, post]);
  await q("insert into mara_pending_actions(owner_user_id,conversation_id,tool_name,summary,new_value,idempotency_key) values($1,$2,'choose_reel_production','Reel',$3,'fedcba9876543210')", [A, CONVERSATION, JSON.stringify({ draftId: post, concept: "x", script: "y", productionStatus: "choice" })]);
  await q("update mara_drafts set status='approved' where id=$1", [post]); const before = await draft(post); assert.equal(before.status, "approved");
  const id = await planFor(post), row = await runner.readProduction(admin, id, A);
  // What MARA is told: this post, its campaign, and not to avoid the very idea she is asked to film.
  const told = director.clientPayload(row.brief, row.wish, []); assert.match(told.plannedPost.assignment, /already planned this film as an Instagram Reel, 9:16/); assert.equal(told.plannedPost.concept, "Turn a full bag upside down"); assert.equal(told.plannedPost.caption, "Steel. Cold for a day."); assert.equal(told.plannedPost.campaign.offer, "20% off until Sunday"); assert.ok(!told.recentWork.includes("The bag test")); assert.ok(row.brief.assets.product, "with the product photo, without having to choose it");
  const saying = (line) => director.truthProblems({ ...row.direction.best.production, shots: [], scenes: [{ layers: [{ kind: "text", text: line }] }] }, row.brief).join(" "); assert.equal(saying("20% off"), "", "the owner's own offer is a fact"); assert.match(saying("50% off"), /not supplied/);
  assert.match(director.filmProblems({ ...row.direction.best.production, shape: "1:1" }, row.brief, []).join(" "), /needs a 9:16 film/);
  const dated = (line, brief) => director.filmProblems({ ...row.direction.best.production, scenes: [...row.direction.best.production.scenes, { ...row.direction.best.production.scenes[0], layers: [{ ...row.direction.best.production.scenes.flatMap((scene) => scene.layers).find((layer) => layer.kind === "text"), text: line }] }] }, brief, []).join(" ");
  const july = { ...row.brief, post: { ...row.brief.post, publishAt: "2027-07-14T12:00:00Z", timeZone: "Asia/Dubai" } };
  assert.match(dated("Happy New Year!", july), /2027-07-14 is not the time/, "a film's words are checked against the day it goes out"); assert.doesNotMatch(dated("Happy New Year!", { ...july, post: { ...july.post, caption: "Our New Year party, again" } }), /2027-07-14/, "the post's own subject is the owner's");
  assert.equal((await draft(post)).status, "approved", "planning alone changes nothing"); assert.equal(await asset(post), `${A}/posts/old-${post}.mp4`);
  await approve(deps(), id); const done = await finish(id), now = await draft(post);
  assert.equal(done.draft_id, post); assert.equal(await only("mara_drafts"), 1, "no second draft"); assert.match(await asset(post), new RegExp(`mara-generated-videos/[0-9a-f]{16}-${id}[.]mp4$`));
  for (const kept of ["title", "content", "kind", "media_brief", "conversation_id"]) assert.deepEqual(now[kept], before[kept], kept); assert.equal(new Date(now.proposed_publish_at).toISOString(), GOES_OUT); for (const kept of ["concept", "script", "cta"]) assert.deepEqual(now.content_meta[kept], before.content_meta[kept], kept);
  assert.equal(now.status, "draft", "a new video needs a new yes"); assert.equal(now.approved_content_version, null); assert.equal(now.content_meta.studioFilm, true); assert.equal(now.content_meta.testOnly, true);
  const [action] = await q("select status,draft_id,scheduled_for from voom_campaign_actions"); assert.equal(action.draft_id, post); assert.equal(action.status, "needs_approval"); assert.equal(new Date(action.scheduled_for).toISOString(), GOES_OUT);
  const [card] = await q("select new_value,status from mara_pending_actions"); assert.equal(card.status, "pending"); assert.equal(card.new_value.productionStatus, "produced"); assert.equal(card.new_value.generationId, id);
  assert.deepEqual(await ledger(id), { status: "settled", credits: row.direction && customer.priceOf(row) }); const [made] = await q("select draft_id,status,provider,spend_source from mara_media_generations where id=$1", [id]); assert.equal(made.draft_id, post); assert.equal(made.provider, "studio"); assert.notEqual(made.spend_source, "autopilot");
  for (const table of ["instagram_publish_queue", "tiktok_publish_queue", "youtube_publish_queue"]) assert.equal(await only(table), 0, table);
  await q("update businesses set automation_level='autopilot'"); assert.match((await admin.rpc("approve_autopilot_media_post", { p_owner: A, p_draft: post, p_version: now.content_version })).error.message, /approval_content_changed/, "Full automation can't approve it for the owner");
  const view = await views.loadPostFilm(deps(), post); assert.equal(view.film.step, "done"); assert.deepEqual(view.film.post, { id: post, inside: true, studio: true }); assert.equal(view.open, true);
  // The marks belong to this film, not to the post.
  await attach(post, "owners-own"); const later = (await draft(post)).content_meta; for (const mark of ["studioFilm", "aiGenerated", "testOnly", "filmId", "containsSyntheticMedia"]) assert.equal(later[mark], undefined, mark); assert.equal(later.concept, "Turn a full bag upside down");
});

test("Stories, TikTok videos and YouTube Shorts get films the same way, and a test film can't be approved for TikTok or YouTube", async () => {
  for (const kind of ["story", "tiktok_video", "youtube_short"]) {
    await db.exec("set session_replication_role=replica; delete from creative_studio_productions; set session_replication_role=origin");
    const post = await planned_(kind, { meta: { tiktokPost: { settings: "old consent" }, containsSyntheticMedia: false, privacy: "private" } }), id = await planFor(post); await approve(deps(), id); assert.equal((await finish(id)).draft_id, post, kind);
    const now = await draft(post); assert.equal(now.kind, kind); assert.equal(now.content_meta.privacy, "private"); assert.equal(now.content_meta.tiktokPost, undefined, "consent for other footage isn't reused"); assert.notEqual(now.content_meta.containsSyntheticMedia, false, "an old answer isn't kept");
    if (kind === "story") continue; assert.equal(now.content_meta.maraGeneratedVideo, true); await q("update mara_drafts set content_meta=content_meta||'{\"containsSyntheticMedia\":true}' where id=$1", [post]);
    await assert.rejects(q("update mara_drafts set status='approved' where id=$1", [post]), /creative_studio_test_film/); await attach(post, `real-${kind}`); await q("update mara_drafts set content_meta=content_meta||'{\"containsSyntheticMedia\":true}',status='approved' where id=$1", [post]); assert.equal((await draft(post)).status, "approved", "the owner's own video still can");
  }
  const long = await planned_("reel"); await q("update mara_drafts set kind='instagram_post' where id=$1", [long]); await assert.rejects(customer.startFilm(deps(), { post: long }), { code: "post_closed" }, "a picture post gets no film");
});

test("if the post changed while its film was being made, the owner's version wins and the film is kept apart", async () => {
  const cases = {
    "a newer video": [async (post) => attach(post, "newer")], "a first video of their own": [async (post) => attach(post, "first"), {}],
    "approved as it was": [async (post) => q("update mara_drafts set status='approved' where id=$1", [post])], "turned down": [async (post) => q("update mara_drafts set status='rejected' where id=$1", [post])],
    "gone": [async (post) => q("delete from mara_drafts where id=$1", [post])],
    "on its way to Instagram": [async (post) => { await db.exec("set session_replication_role=replica"); await q("insert into instagram_publish_queue(owner_user_id,draft_id,media_kind,scheduled_at,status,idempotency_key) values($1,$2,'reel',now(),'publishing','0123456789abcdef')", [A, post]); await db.exec("set session_replication_role=origin"); }],
  };
  for (const [name, [change, options = { asset: "old" }]] of Object.entries(cases)) {
    await db.exec("set session_replication_role=replica; delete from creative_studio_productions; delete from instagram_publish_queue; set session_replication_role=origin");
    const post = await planned_("reel", options), id = await planFor(post); await approve(deps(), id); await change(post); const before = await draft(post), held = await asset(post);
    const row = await finish(id); assert.equal(row.draft_id, id, name); assert.equal((await ledger(id)).status, "settled"); assert.deepEqual(await draft(post), before, `${name}: the post is untouched`); assert.equal(await asset(post), held); assert.equal((await draft(id)).status, "draft");
    assert.equal((await views.loadFilm(deps(), id)).post.inside, false);
  }
});

test("a post that can't take a film is refused before anything is spent, also by the database", async () => {
  const theirs = await planned_("reel", { owner: B }), mine = await planned_("reel"); await assert.rejects(customer.startFilm(deps(), { post: theirs }), { code: "post_closed" }); assert.deepEqual(await posts.postState(admin, A, theirs), { open: false, approved: false, asset: null }); await assert.rejects(customer.startFilm(deps(), { post: "x" }), { code: "unavailable" });
  const row = (post) => q("insert into creative_studio_productions(created_by,owner_user_id,brief_key,brief,mode,wish,post_id) values($1,$1,'customer','{}','simulated','{}',$2)", [A, post]); await assert.rejects(row(theirs), /creative_studio_post_closed/); await assert.rejects(row(newId()), /creative_studio_post_closed/);
  await q("insert into mara_media_generations(owner_user_id,conversation_id,draft_id,media_type,prompt,aspect_ratio,status,idempotency_key) values($1,$2,$3,'video','p','9:16','processing','older-engine-key-1')", [A, CONVERSATION, mine]); await assert.rejects(customer.startFilm(deps(), { post: mine }), { code: "post_busy" }); await db.exec("update mara_media_generations set status='failed'");
  const id = await planFor(mine); await assert.rejects(q("update creative_studio_productions set post_id=null where id=$1", [id]), /creative_studio_is_fixed/); await assert.rejects(q("update creative_studio_productions set ordered='{}' where id=$1", [id]), /creative_studio_is_fixed/);
  await q("update mara_drafts set status='rejected' where id=$1", [mine]); await assert.rejects(approve(deps(), id), { code: "post_closed" }); assert.equal(await ledger(id), null, "no credits were set aside"); await customer.discardPlan(deps(), id); assert.equal((await film(id)).stage, "failed");
  for (const role of ["anon", "authenticated"]) { await db.exec(`set role ${role}`); try { await assert.rejects(db.query(`select creative_studio_post_state('${A}','${mine}')`), /permission denied/); } finally { await db.exec("reset role"); } }
});

test("the older engine never starts for an owner with films unless they pick it by name, and nobody else notices", async () => {
  const post = await planned_("reel"), ask = (choice, over = {}) => engine.refuseOlderEngine(over.admin ?? admin, { owner: over.owner ?? A, post, choice }, over.env ?? ENV);
  assert.equal((await ask()).code, "film_first"); assert.equal(await ask("quick"), null); assert.equal(engine.videoChoice("QUICK"), undefined); assert.equal(engine.videoChoice(true), undefined);
  await stop(true); assert.equal((await ask()).code, "film_first", "paused films don't bring the older engine back"); await stop(false); await allow(A, false); assert.equal((await ask()).code, "film_first"); await allow(A);
  await q("delete from creative_studio_access where owner_user_id=$1", [B]); assert.equal(await ask(undefined, { owner: B }), null, "an owner without films"); const silent = { rpc: () => { throw new Error("not even asked"); }, from: () => { throw new Error("not even asked"); } }; assert.equal(await ask(undefined, { admin: silent, env: {} }), null);
  for (const broken of [{ rpc: async () => ({ data: null, error: { message: "down" } }) }, { rpc: async () => ({ data: "perhaps", error: null }) }, silent]) for (const choice of [undefined, "quick"]) assert.equal((await ask(choice, { admin: broken })).status, 503, "unreadable is never a yes");
  // Every entry ends here: nothing may be reserved, written or sent.
  flags(true); try {
    const untouched = new Proxy({}, { get: (_, name) => { throw new Error(`reached ${String(name)}`); } }), job = { draftId: post, conversationId: CONVERSATION, scope: "post", kind: "reel", concept: "c", script: "s", brief: "b", idempotencyKey: "k", sourceAsset: null, durationTarget: 8 }, older = { admin, ownerId: A, ports: untouched, videoConfig: { provider: "test", durationSeconds: 6 } };
    const refused = await service.startVideoJob(older, job); assert.equal(refused.ok, false); assert.equal(refused.code, "film_first"); assert.match(refused.message, /Nothing was charged/); await assert.rejects(service.startVideoJob(older, { ...job, engine: "quick" }), /reached/, "picked by name it starts as before");
    const request = { ownerId: A, draftId: post, conversationId: CONVERSATION, contentType: "reel", concept: "c", visualBrief: "b", mode: "autopilot", planId: "max", allowAutomaticPaidMedia: true }, went = { startVideo: async () => { throw new Error("started"); } };
    for (const options of [{ explicit: true }, {}]) assert.deepEqual(await media.produceWorkflowMedia(admin, request, { ...options, deps: went }), { ok: false, code: "film_first" }); assert.deepEqual(await media.ensureWorkflowMedia(admin, request, { deps: went }), { ok: false, code: "film_first" }, "nor does Full automation"); assert.equal(await only("voom_credit_ledger", "status in ('reserved','settled')"), 0);
    // TikTok and YouTube start theirs through another door, with the same lock behind it.
    const clip = await planned_("tiktok_video"), token = "88888888-0000-4000-8000-000000000001"; await db.exec(`set session_replication_role=replica; update mara_drafts set source_plan_id='77777777-0000-4000-8000-000000000001',source_plan_item_key='2099-01-05|tiktok_video' where id='${clip}'; set session_replication_role=origin`);
    const start = (choice, ports) => native.startNativePlanVideo(admin, A, clip, token, { engine: choice, buildService: async () => ({ ...older, ports }) }), found = { findGenerationByIdempotency: async () => null, findGeneration: async () => null };
    const answer = await start(undefined, found); assert.equal(answer.status, 409); assert.match(answer.error, /as a film now/); assert.equal(answer.generation, null); assert.equal(await only("mara_media_generations"), 0);
    const id = await planFor(post); assert.equal((await engine.refuseOlderEngine(admin, { owner: A, post, choice: "quick" })).code, "film_under_way"); await customer.discardPlan(deps(), id); assert.equal(await engine.refuseOlderEngine(admin, { owner: A, post, choice: "quick" }), null);
  } finally { flags(false); }
  // In the Weekly Plan the post then waits for its owner. It isn't reported as a failure, and nothing is approved for them.
  const drafts = [], asked = [], ports = { ensurePlan: async () => "p", listItems: async () => drafts, generateContent: async () => ({ concept: "Idea", caption: "A useful draft.", cta: "", hashtags: [], visualBrief: "v" }), savePlanItems: async () => {},
    createDraft: async ({ slot, content }) => { const item = { draftId: slot.slotKey, slotKey: slot.slotKey, channel: slot.channel, format: slot.format, contentType: slot.contentType, concept: content.concept, caption: content.caption, publishAt: slot.publishAt, status: "draft" }; drafts.push(item); return item; },
    ensureMedia: async () => ({ ok: false, code: "film_first" }), requestApproval: async (item) => { asked.push(item.draftId); }, autoApproveAndSchedule: async () => { throw new Error("approved for the owner"); } };
  const run = await plan.ensureRollingPlan(ports, { now: new Date("2026-10-18T08:00:00.000Z"), timeZone: "Asia/Dubai", cadence: "weekly", mode: "autopilot", trigger: "scheduled", goal: "Grow awareness", selectedChannels: ["instagram"] }); assert.ok(asked.length > 0); assert.equal(run.awaitingApproval, asked.length); assert.deepEqual(run.failures, []);
});

test("one film at a time across posts, a recovered film keeps its post, and undo leaves films working", async () => {
  const one = await planned_("reel"), two = await planned_("story"), id = await planFor(one); await assert.rejects(customer.startFilm(deps(), { post: two }), { code: "one_at_a_time" }); assert.equal((await views.loadPostFilm(deps(), two)).elsewhere, id); assert.equal((await views.loadPostFilm(deps(), one)).elsewhere, null);
  await approve(deps(), id); await db.exec(`set session_replication_role=replica; update creative_studio_productions set stage='failed',error_code='could_not_finish',claimed_at=null,making_at=null,shots=(select coalesce(jsonb_agg(s||jsonb_build_object('stage','done','clipPath',coalesce(s->>'clipPath','samples/'||(s->>'id')))),'[]') from jsonb_array_elements(shots) s) where id='${id}'; set session_replication_role=origin`);
  assert.equal((await film(await customer.recoverFilm(deps(), id))).post_id, one);
  const other = await createSupabaseLite(), read = (name) => readFileSync(new URL(`../supabase/${name}/0134_creative_studio_posts.sql`, import.meta.url), "utf8"), shape = async () => (await other.db.query("select string_agg(md5(pg_get_functiondef(p.oid)),',' order by p.proname) f,(select count(*)::int from information_schema.columns where table_name='creative_studio_productions') c,(select count(*)::int from pg_trigger where not tgisinternal) t from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'")).rows[0];
  const now = await shape(); await other.db.exec(read("rollbacks")); const undone = await shape(); assert.equal(undone.c, now.c - 2); assert.equal(undone.t, now.t - 3); await other.db.exec(read("migrations")); assert.deepEqual(await shape(), now); await other.db.close();
});

const run0137 = (folder) => db.exec(readFileSync(new URL(`../supabase/${folder}/0137_studio_film_size.sql`, import.meta.url), "utf8"));
// 31 December 2026: every stand-in film was small, so nobody saw that a real one was refused by the database.
test("a film of a real size goes into every kind of post, and nothing else gets more room", async () => {
  const size = async (path, bytes, { owner = A, post, origin = "uploaded_asset", type = "video/mp4" }) => q("insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'x',$4,$5,$6,'uploaded')", [owner, post, path, type, bytes, origin]);
  // Production's own ceiling for other files is 4 MiB.
  const rule = async () => (await q("select conname,pg_get_constraintdef(oid) def from pg_constraint where conrelid='public.post_draft_assets'::regclass and contype='c' and pg_get_constraintdef(oid) like '%byte_size%'"))[0], installed = await rule();
  await q(`alter table post_draft_assets drop constraint ${installed.conname}`); await q(`alter table post_draft_assets add constraint ${installed.conname} ${installed.def.replaceAll("20971520", "4194304")}`);
  const big = { ...drawer(), render: async (production, _files, what) => { const seconds = language.duration(production), film = movie(seconds); return { ok: true, film: what === "full" ? Buffer.concat([film, new Uint8Array(18_498_891 - film.length)]) : film, sound: "aac", notes: [], seconds }; } };
  for (const kind of ["reel", "story", "tiktok_video", "youtube_short"]) {
    await db.exec("set session_replication_role=replica; delete from creative_studio_productions; set session_replication_role=origin");
    const post = await planned_(kind), before = await draft(post), d = deps(A, { renderer: big }), id = await planFor(post, d); await approve(d, id); const done = await finish(id, d), now = await draft(post);
    assert.equal(done.draft_id, post, kind); assert.equal((await q("select byte_size from post_draft_assets where draft_id=$1", [post]))[0].byte_size * 1, 18_498_891); assert.equal((await ledger(id)).status, "settled");
    for (const kept of ["title", "content", "channel", "kind", "social_channel", "social_format", "media_brief"]) assert.deepEqual(now[kept], before[kept], kept); assert.equal(+new Date(now.proposed_publish_at), +new Date(before.proposed_publish_at)); assert.equal(now.status, "draft");
  }
  // Only this owner's own approved film, only in the post it was made for, and no bigger than a film may be.
  await db.exec("set session_replication_role=replica; delete from creative_studio_productions; set session_replication_role=origin");
  const post = await planned_("reel"), twin = await planned_("reel"), theirs = await planned_("reel", { owner: B }), made = await planFor(post), hex = "a".repeat(16), path = (id, owner = A) => `${owner}/mara-generated-videos/${hex}-${id}.mp4`, mine = path(made), refused = /post_draft_assets_byte_size_check/, wrong = /studio_film_wrong_post/;
  await assert.rejects(size(mine, 9_000_000, { post }), wrong, "not approved or finished yet"); await db.exec(`set session_replication_role=replica; update creative_studio_productions set stage='ready',filming_approved_at=now(),credits=100 where id='${made}'; set session_replication_role=origin`);
  await assert.rejects(size(path(newId()), 9_000_000, { post }), wrong, "no such film"); await assert.rejects(size(path(newId()), 1000, { post }), wrong, "a small one neither"); await assert.rejects(size(mine, 9_000_000, { post: twin }), wrong, "another post of the same owner"); await assert.rejects(size(path(made, B), 9_000_000, { post: theirs, owner: B }), wrong, "another workspace"); await assert.rejects(size(mine, 9_000_000, { post: theirs, owner: B }), wrong);
  await assert.rejects(size(path(made, B), 9_000_000, { post }), refused, "in someone else's folder"); await assert.rejects(size(mine, 104_857_601, { post }), refused, "more than a film may be"); await assert.rejects(size(mine, 9_000_000, { post, origin: "uploaded_existing" }), refused); await assert.rejects(size(mine, 9_000_000, { post, type: "image/png" }), refused);
  for (const other of [`${A}/post-assets/${hex}-${post}.mp4`, `${A}/posts/${made}.mp4`]) { await assert.rejects(size(other, 4_194_305, { post: twin }), refused, "every other file keeps its limit"); await size(other, 4_194_304, { post: twin }); await q("delete from post_draft_assets where draft_id=$1", [twin]); }
  await size(path(twin), 9_000_000, { post: twin }); await assert.rejects(q("update post_draft_assets set storage_path=$2 where draft_id=$1", [twin, mine]), wrong, "also when it is changed later"); await size(mine, 104_857_600, { post });
  for (const role of ["anon", "authenticated"]) assert.equal((await q("select has_table_privilege($1,'public.post_draft_assets','insert,update') yes, has_function_privilege($1,'public.studio_film_only_in_its_post()','execute') run", [role]))[0].yes, false, role);
  // Undone and put back, the rule reads exactly as before, and a film that is already in its post stays.
  const now = await rule(), guards = async () => (await q("select count(*)::int n from pg_trigger where tgname='post_draft_assets_studio_film'"))[0].n;
  await run0137("migrations"); assert.deepEqual(await rule(), now, "a second time changes nothing"); assert.equal(await guards(), 1); await run0137("rollbacks"); const undone = await rule(); assert.doesNotMatch(undone.def, /104857600/); assert.match(undone.def, /NOT VALID$/); assert.equal(await asset(post), mine); assert.equal(await guards(), 0);
  await run0137("migrations"); assert.match((await rule()).def, /104857600.*NOT VALID$/); await q("delete from post_draft_assets"); await run0137("rollbacks"); assert.doesNotMatch((await rule()).def, /104857600|NOT VALID/); await assert.rejects(size(mine, 9_000_000, { post }), refused);
  await q(`alter table post_draft_assets drop constraint ${installed.conname}`); await q(`alter table post_draft_assets add constraint ${installed.conname} ${installed.def}`); await run0137("migrations");
});

test("a film that passed and only couldn't be handed over is picked up as it is: no AI, no new cut, paid once", async () => {
  const PAID = { ...ENV, VOOM_CREATIVE_LAB_PAID_ENABLED: "true", STUDIO_DIRECTOR_MODEL: "x/y", STUDIO_REVIEWER_MODEL: "x/z", MEDIA_PROVIDER: "openrouter", VIDEO_PROVIDER: "openrouter", OPENROUTER_API_KEY: "x" };
  await q("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values(8,'{customer}','test owner',now()+interval '1 day')");
  const bytes = 18_498_891, renderer = { ...drawer(), render: async (production, _files, what) => { const seconds = language.duration(production), film = movie(seconds); return { ok: true, film: what === "full" ? Buffer.concat([film, new Uint8Array(bytes - film.length - 1), Uint8Array.of(7)]) : film, sound: "aac", notes: [], seconds }; } };
  const d = deps(A, { env: PAID, renderer, allowance: async () => 20, director: () => ({ structured: async (request) => simulatedDirector({ ...(await q("select brief from creative_studio_productions where owner_user_id=$1 order by created_at desc limit 1", [A]))[0].brief, standIn: "tumble" }, "any", []).structured(request) }),
    makers: () => ({ look: async () => ({ review: structuredClone(RECORDED["tumble_lite.mp4"]), reportedCostUsd: 0.04 }), picture: async () => ({ bytes: opening, reportedCostUsd: 0.08 }), film: async () => ({ providerJobId: "job" }), poll: async () => ({ kind: "complete", media: { bytes: movie(8), mimeType: "video/mp4" }, reportedCostUsd: 0.4 }), watch: async () => ({ report: { by: "watched", areas: Object.fromEntries(AREAS.map((area) => [area, { ok: true, note: "" }])), faults: [] }, reportedCostUsd: 0.05 }) }) });
  const through = async (use, id) => { let end; for (let n = 0; n < 12 && end !== "over"; n += 1) { end = await customer.workOnFilm(use, id, soon()); clock += 20_000; } return end; }, spent = async () => (await q("select reserved_usd::float n from creative_lab_budgets where closed_at is null"))[0].n;
  // As it happened on 31 December 2026: made, watched, passed, and refused by the database.
  await run0137("rollbacks"); const [{ conname, def }] = await q("select conname,pg_get_constraintdef(oid) def from pg_constraint where conrelid='public.post_draft_assets'::regclass and contype='c' and pg_get_constraintdef(oid) like '%byte_size%'");
  await q(`alter table post_draft_assets drop constraint ${conname}`); await q(`alter table post_draft_assets add constraint ${conname} ${def.replaceAll("20971520", "4194304")}`); // Production's own ceiling.
  const post = await planned_("reel"), before = await draft(post), id = await planFor(post, d); await approve(d, id); assert.equal(await through(d, id), "over"); const ended = await film(id);
  assert.equal(ended.error_code, "could_not_finish"); assert.equal(ended.final.report.by, "watched"); assert.equal((await ledger(id)).status, "refunded"); assert.equal(await asset(post), null); assert.deepEqual(await draft(post), before, "the post isn't touched"); await run0137("migrations");
  const cost = await spent(), none = () => { throw new Error("nothing may be asked or made"); }, free = { ...d, director: none, makers: none, renderer: { ...drawer(), render: none, hear: none, small: none } };
  const twice = await Promise.allSettled([customer.recoverFilm(free, id), customer.recoverFilm(free, id)]), next = twice.find((one) => one.status === "fulfilled").value; assert.equal(twice.filter((one) => one.status === "fulfilled").length, 1, "two presses make one film");
  const waiting = await film(next); assert.equal(waiting.stage, "plan"); assert.equal(waiting.filming_approved_at, null, "the owner decides again"); assert.deepEqual(waiting.direction, ended.direction); assert.deepEqual(waiting.final, ended.final); assert.equal(await ledger(next), null); await assert.rejects(customer.recoverFilm(free, id), { code: "cannot_recover" });
  await approve(free, next); await approve(free, next); assert.equal((await ledger(next)).status, "reserved"); const ends = await Promise.all([customer.workOnFilm(free, next, soon()), customer.workOnFilm(free, next, soon())]); assert.ok(ends.includes("over")); await through(free, next); const done = await film(next);
  assert.ok(done.delivered_at, done.error_code); assert.equal(done.draft_id, post); assert.deepEqual(done.requests, [], "no AI was asked"); assert.equal(await spent(), cost, "nothing came off the budget"); assert.deepEqual(stored.get(key("mara-media", await asset(post))), stored.get(key("creative-lab", ended.film.path)), "the very same film");
  assert.deepEqual((await q("select status,credits from voom_credit_ledger where owner_user_id=$1 and status<>'granted' order by status", [A])).map((row) => row.status), ["refunded", "settled"]); assert.equal(await only("post_draft_assets"), 1); assert.equal(await only("mara_media_generations"), 1); assert.equal(await only("mara_drafts"), 1);
  const now = await draft(post); for (const kept of ["title", "content", "channel", "kind", "media_brief", "social_channel", "social_format"]) assert.deepEqual(now[kept], before[kept], kept); assert.equal(+new Date(now.proposed_publish_at), +new Date(before.proposed_publish_at)); assert.equal(now.status, "draft"); assert.equal(now.content_meta.testOnly, undefined); assert.equal(now.content_meta.concept, before.content_meta.concept);
  // A film that didn't pass, or whose file isn't the one that was finished, doesn't get this shortcut.
  for (const [change, why] of [["final=jsonb_set(final,'{report,faults}','[{\"area\":\"words\",\"from\":0,\"to\":1,\"what\":\"x\",\"must\":true,\"fix\":\"\"}]')", "a fault that matters"], [`film=film||'{"bytes":5}'`, "another file"]]) {
    await db.exec(`set session_replication_role=replica; delete from creative_studio_productions where id='${next}'; delete from post_draft_assets; update creative_studio_productions set ${change} where id='${id}'; set session_replication_role=origin`);
    const again = await film(await customer.recoverFilm(free, id)); assert.equal(again.film, null, why); assert.ok(again.shots.every((shot) => !shot.review), why); await db.exec(`set session_replication_role=replica; delete from creative_studio_productions where id='${again.id}'; set session_replication_role=origin`);
  }
  await q("update creative_lab_budgets set closed_at=now() where closed_at is null");
});
