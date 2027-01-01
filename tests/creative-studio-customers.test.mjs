// Films for customers. Real migrations and the real credit
// ledger; the browser that draws films is stood in for, except in the last tests.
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
const deps = (owner = A, over = {}) => ({ admin, env: ENV, now: () => clock, owner, renderer: drawer(), director: () => { throw new Error("nothing paid may be asked"); }, makers: () => { throw new Error("nothing paid may be asked"); }, allowance: async () => { throw new Error("nothing paid may be asked"); }, balance: async () => { throw new Error("nothing paid may be asked"); }, ...over });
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

test("a film goes from a wish to one ordinary draft, and credits are only spent when it arrives", async () => {
  const d = deps(), id = await planned(d), row = await runner.readProduction(admin, id, A), price = customer.priceOf(row);
  assert.equal(price, creditCostForFilm(row.shots.length)); assert.equal(await ledger(id), null, "planning costs nothing");
  assert.equal(row.brief.business.name, "tumble"); assert.deepEqual(row.brief.brandKit.bannedWords, ["hydration"]); assert.deepEqual(row.brief.brandKit.mustAvoid, ["No mountains"]);
  assert.ok(row.files.product.startsWith(`${A}/studio/${id}/`), "kept beside the film, under the owner's own folder");
  const [x, y, w, h] = row.brief.assets.productShape.inside; assert.ok(Math.abs(x - 32.4) < 1 && Math.abs(y - 10.4) < 1 && Math.abs(w - 34.7) < 1.5 && Math.abs(h - 78.1) < 1.5, `the product was found in its photo: ${[x, y, w, h]}`);
  await approve(d, id); assert.deepEqual(await ledger(id), { status: "reserved", credits: price });
  assert.equal(await customer.workOnFilm(d, id, soon()), "over");
  const done = await film(id); assert.equal(done.stage, "ready"); assert.ok(done.delivered_at); assert.deepEqual(await ledger(id), { status: "settled", credits: price });
  const drafts = await q("select id,kind,status,owner_user_id,content_meta from mara_drafts where owner_user_id=$1", [A]); assert.equal(drafts.length, 1); assert.equal(drafts[0].kind, "reel"); assert.equal(drafts[0].status, "draft", "nothing is approved for the owner");
  assert.equal(drafts[0].content_meta.aiGenerated, row.shots.length > 0);
  const [asset] = await q("select storage_path,mime_type from post_draft_assets where draft_id=$1", [id]); assert.ok(stored.has(key("mara-media", asset.storage_path))); assert.equal((await q("select status from mara_media_generations where id=$1", [id]))[0].status, "completed");
  assert.equal((await q("select count(*)::int n from content_calendar_items where owner_user_id=$1", [A]))[0].n, 0, "nothing is scheduled"); assert.equal((await q("select count(*)::int n from instagram_publish_queue where owner_user_id=$1", [A]))[0].n, 0, "nothing is queued to publish");
  assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.equal((await q("select count(*)::int n from mara_drafts"))[0].n, 1, "asking again makes nothing new");
  const view = await views.loadFilm(d, id); assert.equal(view.step, "done"); assert.equal(view.draftId, id); assert.ok(!/usd|openrouter|prompt|gemini|veo/i.test(JSON.stringify(view)), "no costs, prompts or providers are shown");
});

test("one customer can't reach another's film, and staff screens leave customers out", async () => {
  const id = await planned(), other = deps(B);
  assert.equal(await runner.readProduction(admin, id), null, "staff can't open it by id"); assert.equal(await runner.readProduction(admin, id, B), null); assert.equal((await runner.listProductions(admin)).length, 0);
  assert.equal(await views.loadFilm(other, id), null); await assert.rejects(customer.approveFilm(other, { id, credits: 40 }), { code: "invalid" }); await assert.rejects(customer.discardPlan(other, id), { code: "invalid" }); await assert.rejects(customer.workOnFilm(other, id, soon()), { code: "invalid" });
  for (const call of [runner.advanceProduction({ ...deps(), owner: undefined }, id), runner.approveFilming({ ...deps(), owner: undefined }, { id, actor: B, choice: "lite" })]) await assert.rejects(call, { code: "invalid" });
  assert.equal((await admin.rpc("approve_customer_film", { p_owner: B, p_film: id, p_credits: 40, p_choice: "lite" })).data.reason, "not_found");
  for (const role of ["anon", "authenticated"]) { await db.exec(`set role ${role}`); try { for (const sql of ["select * from creative_studio_productions", "select * from studio_footage", `select approve_customer_film('${A}','${id}',1,'lite')`]) await assert.rejects(db.query(sql), /permission denied/); } finally { await db.exec("reset role"); } }
});

test("a film that can't be finished gives every credit back, once", async () => {
  const d = deps(A, { renderer: drawer({ fail: true }) }), id = await planned(d); await approve(d, id); assert.equal((await ledger(id)).status, "reserved");
  assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.equal((await film(id)).stage, "failed"); assert.equal((await ledger(id)).status, "refunded"); assert.equal((await q("select count(*)::int n from mara_drafts"))[0].n, 0);
  assert.ok(d.renderer.calls.length <= 4, `it was tried a few times, not forever: ${d.renderer.calls}`); assert.match((await views.loadFilm(d, id)).ended.credits, /given back/);
  // A cut that keeps failing its checks has to end too: nobody is there to press a button.
  const e = deps(B, { renderer: drawer({ blocked: ["Scene 1 is empty."] }) }), second = await planned(e); await approve(e, second); await customer.workOnFilm(e, second, soon()); assert.equal((await film(second)).stage, "failed"); assert.equal((await ledger(second)).status, "refunded");
  await assert.rejects(q("update creative_studio_productions set stage='ready' where id=$1", [id]), /is_finished/);
});

test("a test film, or sound that Instagram refuses, can never be published", async () => {
  for (const sound of ["opus", "aac"]) {
    const d = deps(sound === "opus" ? A : B, { renderer: drawer({ sound }) }), id = await planned(d); await approve(d, id); await customer.workOnFilm(d, id, soon());
    assert.equal((await q("select content_meta from mara_drafts where id=$1", [id]))[0].content_meta.testOnly, true, `a film made of samples can't be published, whatever its sound (${sound})`);
  }
  const worker = readFileSync(new URL("../lib/instagram/publish-worker.ts", import.meta.url), "utf8"); assert.match(worker, /meta\.testOnly === true \? "draft"/);
});

test("the price is the one shown, the balance decides, and a double click changes nothing", async () => {
  const d = deps(), id = await planned(d), price = customer.priceOf(await runner.readProduction(admin, id, A));
  await assert.rejects(customer.approveFilm(d, { id, credits: price - 1 }), { code: "price_changed" });
  await q("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,'spent','video',$2,'user_request','settled')", [A, 500 - price + 1]);
  await assert.rejects(customer.approveFilm(d, { id, credits: price }), { code: "credits" }); assert.equal((await film(id)).stage, "plan"); assert.equal(await ledger(id), null);
  await q("delete from voom_credit_ledger where generation_id='spent'"); await Promise.all([customer.approveFilm(d, { id, credits: price }), customer.approveFilm(d, { id, credits: price })]); assert.equal((await q("select count(*)::int n from voom_credit_ledger where generation_id=$1", [id]))[0].n, 1, "set aside once");
  await assert.rejects(q("update creative_studio_productions set credits=1 where id=$1", [id]), /plan_is_approved/);
});

test("who may ask for a film, and how often", async () => {
  await assert.rejects(customer.startFilm(deps(A, { env: { ...ENV, VOOM_STUDIO_CUSTOMERS_ENABLED: undefined } }), wanted()), { code: "unavailable" }); await assert.rejects(customer.startFilm(deps(A, { env: { ...ENV, VERCEL_ENV: "production" } }), wanted()), { code: "unavailable" });
  await q("update businesses set plan='free' where owner_user_id=$1", [A]); await assert.rejects(customer.startFilm(deps(), wanted()), { code: "plan" }); await q("update businesses set plan='pro' where owner_user_id=$1", [A]);
  const first = await planned(); await assert.rejects(customer.startFilm(deps(), wanted()), { code: "one_at_a_time" }); await customer.discardPlan(deps(), first); assert.equal(await ledger(first), null, "discarding costs nothing");
  await customer.discardPlan(deps(), await planned()); await customer.discardPlan(deps(), await planned()); await assert.rejects(customer.startFilm(deps(), wanted()), { code: "daily_limit" });
  for (let day = 2; day < 9; day += 1) await q("insert into creative_studio_productions(id,created_by,owner_user_id,brief_key,brief,mode,wish) select gen_random_uuid(),created_by,owner_user_id,brief_key,brief,mode,wish from creative_studio_productions where id=$1", [first]).then(() => q("update creative_studio_productions set stage='failed',error_code='discarded' where owner_user_id=$1 and stage='direct'", [A]));
  clock += 25 * 3_600_000; await assert.rejects(customer.startFilm(deps(), wanted()), { code: "monthly_limit" }, "free plans can't cost more than the subscription"); await customer.discardPlan(deps(), await (clock += 30 * 24 * 3_600_000, planned())); clock = Date.now();
  await assert.rejects(customer.startFilm(deps(B), wanted({ clips: ["cccccccc-0000-4000-8000-000000000003"] })), { code: "invalid" });
  await q("update brand_kits set assets='[]' where owner_user_id=$1", [B]); await assert.rejects(customer.startFilm(deps(B), wanted()), { code: "no_product_photo" });
});

test("rules that can't be read stop the film", async () => {
  const broken = { ...admin, from: (table) => (table === "brand_kits" ? { select: () => { throw new Error("down"); } } : admin.from(table)) };
  await assert.rejects(customer.startFilm(deps(A, { admin: broken }), wanted()), { name: "BrandKitReadError" }); assert.equal((await q("select count(*)::int n from creative_studio_productions"))[0].n, 0);
});

test("the scheduled worker finishes films whose page was closed, and never approves one", async () => {
  const d = deps(), id = await planned(d), anyone = { ...d, owner: undefined }; assert.deepEqual(await customer.workOnNextFilm(anyone, 60_000), { film: null, stopped: null, ended: 0 }); assert.equal((await film(id)).stage, "plan");
  await approve(d, id); assert.deepEqual(await customer.workOnNextFilm(anyone, 60_000), { film: id, stopped: "over", ended: 0 }); assert.ok((await film(id)).delivered_at);
  const late = await planned(deps(B)); await approve(deps(B), late); clock += 25 * 3_600_000; assert.equal((await customer.workOnNextFilm(anyone, 60_000)).ended, 1); assert.equal((await ledger(late)).status, "refunded", "a film nobody could finish in a day is given up");
  assert.deepEqual(await customer.workOnNextFilm({ ...anyone, env: { ...ENV, VOOM_STUDIO_CUSTOMERS_ENABLED: "" } }, 60_000), { film: null, stopped: null, ended: 0 });
});

test("a worker that vanished is replaced, and two never work on one film", async () => {
  const d = deps(), id = await planned(d); await approve(d, id); const step = await runner.advanceProduction(d, id); assert.ok(step.stage);
  await q("update creative_studio_productions set making_at=$2 where id=$1", [id, new Date(clock).toISOString()]); let paused = await customer.workOnFilm(d, id, soon()); assert.equal(paused, "waiting"); assert.deepEqual(d.renderer.calls, []);
  clock += 16 * 60_000; assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.ok((await film(id)).delivered_at);
});

test("a customer's clip is read before it is believed, and one that can't be checked is left out", async () => {
  const keep = async (bytes, over = {}) => { const { id } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${id}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id, shows: "Pouring coffee", rights: true, ...over }); return id; };
  const left = () => [...stored.keys()].filter((name) => name.includes("studio-footage")).length;
  await assert.rejects(keep(movie(5), { rights: false }), { code: "clip_needs_rights" }); await assert.rejects(keep(movie(5), { shows: " " }), { code: "clip_needs_words" }); stored.clear(); await q("select 1");
  for (const [bytes, code] of [[movie(25), "clip_length"], [movie(5, { width: 1280, height: 720 }), "clip_shape"], [new Uint8Array(4000), "clip_kind"]]) { await assert.rejects(keep(bytes), { code }); assert.equal(left(), 0, "a refused file is removed"); }
  await assert.rejects(clips.clipAddress(admin, A, 50 * 1024 * 1024), { code: "clip_too_large" });
  const id = await keep(movie(5)); assert.equal((await clips.listClips(admin, B)).length, 0); await assert.rejects(clips.removeClip(admin, B, id), { code: "invalid" });
  for (const owner of [A]) stored.set(key("brand-kit", `${owner}/product/${ASSET}.jpg`), photo);
  const d = deps(), started = await planned(d, wanted({ clips: [id] })), view = await views.loadFilm(d, started); assert.equal(view.leftOut.length, 1); assert.match(view.leftOut[0].why, /test run/); assert.equal((await film(started)).direction.done, true, "the film goes on without it");
  await assert.rejects(q("update creative_studio_productions set brief='{}' where id=$1", [started]), /is_fixed/);
});

test("prices live in one place and words the typefaces can't draw are refused", () => {
  assert.deepEqual([0, 1, 3].map(creditCostForFilm), [40, 60, 100]);
  const made = language.productionSchema.parse(SAMPLES.plain_nothing.production), item = made.scenes[0].layers.find((layer) => layer.kind === "text") ?? made.scenes.flatMap((scene) => scene.layers).find((layer) => layer.kind === "text"); assert.deepEqual(undrawable(made), []);
  for (const text of ["عرض اليوم", "₹499 only", "नमस्ते", "Sale 🔥"]) { item.text = text; assert.equal(undrawable(made).length, 1, text); } item.text = "Café, déjà vu – £5, €6"; assert.deepEqual(undrawable(made), []);
  assert.equal(material.clipName("cccccccc-0000-4000-8000-000000000003"), "own_cccccccc00");
});

// The paid route with stand-in providers: the same steps, limits and refunds as a real run, at no cost.
const PAID = { ...ENV, VOOM_CREATIVE_LAB_PAID_ENABLED: "true", STUDIO_DIRECTOR_MODEL: "x/y", STUDIO_REVIEWER_MODEL: "x/z", MEDIA_PROVIDER: "openrouter", VIDEO_PROVIDER: "openrouter", OPENROUTER_API_KEY: "x" };
const budget = async (cap) => { await q("update creative_lab_budgets set closed_at=now() where closed_at is null"); if (cap) await q("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values($1,'{customer}','test owner',now()+interval '1 day')", [cap]); };
const paidDeps = (owner, standIn, over = {}) => { const calls = { look: 0, picture: 0, film: 0, watch: 0 };
  return { ...deps(owner), env: PAID, calls, allowance: async () => 20, balance: async () => 20,
    director: () => ({ structured: async (request) => simulatedDirector({ ...(await q("select brief from creative_studio_productions where owner_user_id=$1 order by created_at desc limit 1", [owner]))[0].brief, standIn }, "any", []).structured(request) }),
    makers: () => ({ look: async ({ product }) => { calls.look += 1; return { review: structuredClone(RECORDED[product ? "tumble_lite.mp4" : "cafe_post2_A.mp4"]), reportedCostUsd: 0.04 }; }, picture: async ({ references }) => { calls.picture += 1; assert.equal(references.length, 1, "copied from the owner's own photo"); return { bytes: opening, reportedCostUsd: 0.08 }; },
      film: async () => { calls.film += 1; return { providerJobId: "job" }; }, poll: async () => ({ kind: "complete", media: { bytes: movie(8), mimeType: "video/mp4" }, reportedCostUsd: 0.4 }), watch: async () => { calls.watch += 1; return { report: { by: "watched", areas: Object.fromEntries(AREAS.map((area) => [area, { ok: true, note: "" }])), faults: [] }, reportedCostUsd: 0.05 }; }, ...over.makers }), ...over.deps }; };

test("paid: an owner's clip is checked, cut into a film and delivered as one that may be published", async () => {
  await budget(4.5); const bytes = movie(6), { id: clip } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${clip}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id: clip, shows: "Our barista", rights: true });
  const d = paidDeps(A, "cafe"), id = await planned(d, wanted({ product: false, photos: [], clips: [clip] })), view = await views.loadFilm(d, id); assert.equal(view.test, false); assert.deepEqual(view.leftOut, []); assert.equal(d.calls.look, 1); assert.ok(view.plan.uses.some((use) => /barista/.test(use)));
  await approve(d, id); assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.deepEqual(d.calls, { look: 1, picture: 0, film: 0, watch: 1 }, "nothing new was filmed"); assert.equal(d.renderer.calls.filter((call) => call === "small").length, 1, "the checker gets a small copy");
  const meta = (await q("select content_meta from mara_drafts where id=$1", [id]))[0].content_meta; assert.equal(meta.testOnly, undefined); assert.equal(meta.aiGenerated, false); assert.equal((await ledger(id)).status, "settled");
});

test("paid: a clip that can't be checked stops the film before a plan is paid for, and says why", async () => {
  await budget(4.5); const add = async (seconds) => { const bytes = movie(seconds), { id } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${id}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id, shows: "Our barista", rights: true }); return id; };
  const first = await add(5), second = await add(7); let asked = 0, looks = 0; const d = paidDeps(A, "cafe", { makers: { look: async () => { looks += 1; if (looks === 2) throw new Error("rejected"); return { review: structuredClone(RECORDED["cafe_post2_A.mp4"]), reportedCostUsd: 0.04 }; } } }), real = d.director; d.director = (...args) => { asked += 1; return real(...args); };
  const id = await customer.startFilm(d, wanted({ product: false, photos: [], clips: [first, second] })); assert.equal(await customer.workOnFilm(d, id, soon()), "over"); const row = await film(id);
  assert.equal(row.error_code, "clip_not_checked"); assert.equal(asked, 0, "no plan was asked for"); assert.equal(row.requests.at(-1).refused, "rejected"); assert.match((await views.loadFilm(d, id)).ended.why, /couldn't be checked/); assert.equal((await q("select count(*)::int n from studio_footage where review is not null and id=any($1)", [[first, second]]))[0].n, 1, "the good one stays checked");
});

test("a film that ended while being made can be picked up once, with the same plan and every usual rule", async () => {
  await budget(4.5); const bytes = movie(6), { id: clip } = await clips.clipAddress(admin, A, bytes.length), path = `${A}/studio-footage/${clip}.mp4`; stored.set(key("creative-lab", path), bytes); await clips.keepClip(admin, { owner: A, id: clip, shows: "Our barista", rights: true });
  const heardIt = { review: { ...structuredClone(RECORDED["cafe_post2_A.mp4"]), said: [{ line: "Hello", from: 0.4, to: 1.4, whole: true }] }, reportedCostUsd: 0.04 }, d = paidDeps(A, "cafe", { makers: { look: async () => heardIt } }), id = await planned(d, wanted({ product: false, photos: [], clips: [clip] }));
  await assert.rejects(customer.recoverFilm(d, id), { code: "cannot_recover" }, "a waiting plan isn't an ended film"); await approve(d, id);
  assert.equal(await customer.workOnFilm({ ...d, renderer: drawer({ fail: true }) }, id, soon()), "over"); const before = await film(id); assert.equal(before.stage, "failed"); assert.equal((await ledger(id)).status, "refunded"); assert.equal((await views.loadFilm(d, id)).ended.recover, true);
  await assert.rejects(customer.recoverFilm(paidDeps(B, "cafe"), id), { code: "cannot_recover" }, "someone else's film"); await budget(null); await assert.rejects(customer.recoverFilm(d, id), { code: "no_budget" }); await budget(4.5);
  let asked = 0; const deaf = { ...drawer(), hear: async () => ({ clip: { heard: [], width: 720, height: 1280, seconds: 6 } }) }, again = { ...d, renderer: deaf, director: () => { asked += 1; throw new Error("no planning"); } };
  const next = await customer.recoverFilm(again, id), row = await film(next); assert.equal(asked, 0); assert.equal(row.stage, "plan"); assert.deepEqual(row.direction, before.direction, "the plan is the one MARA wrote"); assert.equal(row.credits, null); assert.equal(row.filming_approved_at, null, "the owner decides again"); assert.equal(Object.values(row.brief.assets.footage)[0].review.said.length, 0, "their clip was listened to again");
  assert.deepEqual(await film(id), before, "the film that ended isn't touched"); assert.equal((await views.loadFilm(d, id)).ended.recover, false); await assert.rejects(customer.recoverFilm(d, id), { code: "cannot_recover" }, "once");
  await approve(d, next); assert.equal((await ledger(next)).status, "reserved"); assert.equal(await customer.workOnFilm(d, next, soon()), "over"); const over = await film(next); assert.ok(over.delivered_at, `${over.error_code} ${JSON.stringify(over.final)?.slice(0, 600)}`); assert.equal((await ledger(next)).status, "settled");
});

test("a film that ended over a wrong look at its footage is judged afresh when it is picked up, all the way to a draft", async () => {
  await budget(8); const through = async (deps, film) => { let end; for (let n = 0; n < 12 && end !== "over"; n += 1) { end = await customer.workOnFilm(deps, film, soon()); clock += 20_000; } return end; }; let wrong = true, edits = 0; const good = RECORDED["tumble_lite.mp4"], d = paidDeps(A, "tumble", { makers: { look: async () => ({ review: { ...structuredClone(good), ...(wrong ? { glitches: [{ from: 0, to: 8, what: "A mistake by the checker.", box: null }] } : {}) }, reportedCostUsd: 0.02 }) } });
  const plain = d.director, count = { ...d, director: (...args) => { edits += 1; return plain(...args); } }, id = await planned(d); await approve(d, id); assert.equal(await through(count, id), "over");
  const ended = await film(id); assert.equal(ended.error_code, "not_good_enough"); assert.equal(ended.edit.done, false); assert.equal(ended.edit.rounds, 2); assert.equal(edits, 2); assert.equal((await ledger(id)).status, "refunded");
  wrong = false; const shots = d.calls.film, next = await customer.recoverFilm(d, id); assert.equal((await film(next)).edit, null, "the wrong verdict isn't carried over"); await approve(d, next); assert.equal(await through(count, next), "over");
  const done = await film(next); assert.ok(done.delivered_at, `${done.error_code} ${JSON.stringify(done.edit?.problems)}`); assert.equal(d.calls.film, shots, "nothing is filmed again"); assert.equal(edits, 2, "nothing needed editing"); assert.equal((await ledger(next)).status, "settled");
});

test("faults Voom's own checks find never use up the corrections the reviewer's faults need", async () => {
  const { finalNext, FIRST_LOOK } = await importApp("lib/creative/studio/final.ts"), fault = { area: "sound", from: 1, to: 2, what: "Noise that stops dead.", must: true, fix: "Mute it." }, by = (who) => ({ by: who, areas: {}, faults: [fault] }), spent = { ...FIRST_LOOK, checks: { fixes: 1, tries: 2 } };
  assert.equal(finalNext({ ...spent, report: by("checks") }), "settle", "its own allowance ends too"); assert.equal(finalNext({ ...spent, report: by("watched") }), "fix"); assert.equal(finalNext({ ...spent, tries: 2, report: by("watched") }), "settle"); assert.equal(finalNext({ ...spent, checks: { fixes: 2, tries: 2 }, fixes: 1, tries: 1, report: by("watched") }), "fix");
  // A film from before the two were counted apart, ended the way the café film of 30 December 2026 did.
  await budget(9); const bytes = movie(6), { id: clip } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${clip}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id: clip, shows: "Our barista", rights: true });
  const d = paidDeps(A, "cafe"), endOldWay = async (id) => { await approve(d, id); const plan = (await film(id)).direction.best.production, cut = { ...plan, idea: "Her corrected cut" }; await q("update creative_studio_productions set edit=$2, final=$3 where id=$1", [id, JSON.stringify({ rounds: 1, why: [], lastVersion: null, problems: [], best: { production: cut, problems: [] }, done: true }), JSON.stringify({ version: 2, film: { path: "x", seconds: 9 }, report: by("watched"), fix: null, fixes: 1, tries: 2, history: [{ version: 1, report: by("checks"), production: plan }] })]); assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.equal((await film(id)).error_code, "not_good_enough"); };
  const first = await planned(d, wanted({ product: false, photos: [], clips: [clip] })); await endOldWay(first); const second = await customer.recoverFilm(d, first); await endOldWay(second);
  const third = await customer.recoverFilm(d, second), row = await film(third); assert.equal(row.stage, "plan"); assert.deepEqual(row.direction, (await film(first)).direction); assert.equal(row.edit.best.production.idea, "Her corrected cut"); assert.deepEqual(row.final.report, by("watched"), "she is told what was wrong"); assert.equal(row.final.tries, 0); assert.equal((await views.loadFilm(d, third)).plan.idea, "Her corrected cut", "the owner sees the cut they approve");
  let told; const fixer = { ...d, director: () => ({ structured: async (request) => { told = JSON.parse(request.messages[1].content); return request.parse(structuredClone(row.edit.best.production)); } }) }; await approve(fixer, third); await customer.workOnFilm(fixer, third, soon()); assert.match(told.whatIsWrong[0], /Noise that stops dead/); const after = await film(third); assert.ok(after.delivered_at, after.error_code); assert.equal(after.final.fixes, 1);
  await assert.rejects(customer.recoverFilm(d, second), { code: "cannot_recover" }, "that film was picked up already"); await budget(null);
});

test("paid: the copy that is watched is measured first, so a wrong 'frozen' can't lose a good film and a stuck copy is never paid for", async () => {
  await budget(9); const bytes = movie(6), { id: clip } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${clip}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id: clip, shows: "Our barista", rights: true });
  const areas = Object.fromEntries(AREAS.map((area) => [area, { ok: area !== "picture", note: "" }])), claim = { by: "watched", areas, faults: [{ area: "picture", from: 0, to: 0, what: "The barista scenes are frozen frames.", must: true, fix: "", frozen: true }] }; let watched = 0;
  const measured = (state) => { const base = drawer(); return { ...base, render: async (production, files, size, any) => { const made = await base.render(production, files, size, any); return size === "review" ? { ...made, movement: production.scenes.flatMap((scene, n) => scene.layers.flatMap((item) => (item.kind === "clip" && item.seen ? [{ scene: n + 1, clip: item.clip, state, part: 9, along: 0.9 }] : []))) } : made; } }; };
  const d = paidDeps(A, "cafe", { makers: { watch: async () => { watched += 1; return { report: structuredClone(claim), reportedCostUsd: 0.05 }; } } }), start = async (renderer) => { const id = await planned(d, wanted({ product: false, photos: [], clips: [clip] })); await approve(d, id); await customer.workOnFilm({ ...d, renderer }, id, soon()); return film(id); };
  const good = await start(measured("moves")); assert.ok(good.delivered_at, good.error_code); assert.equal(good.final.report.disputed.length, 1); assert.match(good.final.film.sha256, /^[0-9a-f]{64}$/); assert.equal(watched, 1);
  const stuck = await start(measured("frozen")); assert.equal(stuck.error_code, "could_not_finish"); assert.equal(watched, 1, "nobody was paid to watch it"); assert.equal((await ledger(stuck.id)).status, "refunded");
  // The file is read once to measure it and once to send it. Something else arriving the second time is never sent.
  let reads = 0; const swapped = { ...admin, storage: { from: (bucket) => ({ ...storage.from(bucket), download: async (path) => (path.endsWith("review-1.mp4") && (reads += 1) === 2 ? { data: new Blob([movie(3)]), error: null } : storage.from(bucket).download(path)) }) } };
  const id = await planned(d, wanted({ product: false, photos: [], clips: [clip] })); await approve(d, id); await customer.workOnFilm({ ...d, admin: swapped, renderer: measured("moves") }, id, soon()); assert.equal(reads, 2); assert.equal(watched, 1); const other = await film(id); assert.equal(other.final.error, "film_unreadable"); assert.equal(other.delivered_at, null);
  await budget(null);
});

test("films are only for customers they were switched on for, and stop holds everything in place", async () => {
  const d = deps(), waiting = await planned(d), other = deps(B); await q("delete from creative_studio_access where owner_user_id=$1", [B]);
  await assert.rejects(customer.startFilm(other, wanted()), { code: "unavailable" }, "never switched on"); assert.equal(await customer.accessOf(other), "off"); assert.equal(await customer.accessOf(d), "on", "nobody else is affected");
  await assert.rejects(q("insert into creative_studio_productions(created_by,owner_user_id,brief_key,brief,mode,wish) values($1,$1,'customer','{}','simulated','{}')", [B]), /creative_studio_stopped/, "the database says no as well");
  await approve(d, waiting); await stop(true); const calls = d.renderer.calls.length; assert.equal(await customer.workOnFilm(d, waiting, soon()), "waiting"); assert.equal(d.renderer.calls.length, calls); assert.equal((await ledger(waiting)).status, "reserved");
  assert.equal((await views.loadFilm(d, waiting)).paused, true, "the owner can still look"); await allow(B); await assert.rejects(customer.startFilm(other, wanted()), { code: "paused" }); await stop(false); const plan = await planned(other); await stop(true);
  await assert.rejects(approve(other, plan), { code: "paused" }); assert.match((await admin.rpc("approve_customer_film", { p_owner: B, p_film: plan, p_credits: 40, p_choice: "lite" })).error.message, /creative_studio_stopped/); assert.equal(await ledger(plan), null, "and no credits were taken"); await customer.discardPlan(other, plan); assert.equal((await film(plan)).error_code, "discarded");
  await stop(false); assert.equal(await customer.workOnFilm(d, waiting, soon()), "over"); assert.ok((await film(waiting)).delivered_at, "it went on where it was");
  const late = await planned(d); await approve(d, late); await allow(A, false); assert.equal(await customer.accessOf(d), "paused"); clock += 25 * 3_600_000; assert.equal((await customer.workOnNextFilm({ ...d, owner: undefined }, 60_000)).ended, 1); assert.equal((await ledger(late)).status, "refunded", "a long stop can't keep someone's credits");
  await q("update businesses set plan='max' where owner_user_id=$1", [A]); await assert.rejects(customer.accessOf(deps(A, { admin: { ...admin, rpc: async () => ({ data: null, error: { message: "down" } }) } })), { code: "unavailable" }, "no answer is never a yes");
});

test("only an operator can change who has films or press stop", async () => {
  const call = (name, args) => admin.rpc(name, args), all = [["creative_studio_set_switch", { p_actor: A, p_stopped: false, p_reason: "because" }], ["creative_studio_set_access", { p_actor: A, p_owner: B, p_active: true, p_reason: "because" }]];
  for (const [name, args] of all) assert.match((await call(name, args)).error.message, /creative_studio_forbidden/);
  for (const role of ["anon", "authenticated"]) { await db.exec(`set role ${role}`); try { for (const sql of ["select * from creative_studio_switch", "select * from creative_studio_access", "select * from creative_studio_spend", `select creative_studio_access_of('${A}')`, `select creative_studio_set_switch('${A}',false,'because')`, `select creative_studio_hold_spend('${A}','x',0.1)`]) await assert.rejects(db.query(sql), /permission denied/); } finally { await db.exec("reset role"); } }
  await db.exec("set role service_role"); try { for (const sql of ["update creative_studio_switch set stopped=false", `insert into creative_studio_access(owner_user_id,active,reason) values('${B}',true,'because')`, "update creative_studio_spend set state='settled'", `select creative_studio_reserve_spend('${A}',0.1)`]) await assert.rejects(db.query(sql), /permission denied/, sql); } finally { await db.exec("reset role"); }
  const factor = "99999999-0000-4000-8000-000000000009"; await q("insert into admin_memberships(user_id,role,active,granted_by,grant_reason) values($1::uuid,'operator',true,$1::text,'test grant here')", [B]); assert.match((await call(...all[0]).then(() => admin.rpc("creative_studio_set_switch", { p_actor: B, p_stopped: false, p_reason: "because" }))).error.message, /forbidden/, "no authenticator yet"); await db.exec(`set session_replication_role=replica; update admin_memberships set mfa_factor_id='${factor}',mfa_bound_at=now() where user_id='${B}'; set session_replication_role=origin`);
  const control = await importApp("lib/creative/studio/control.ts"), [{ id: business }] = await q("select id from businesses where owner_user_id=$1", [A]); await q("delete from creative_studio_access");
  await assert.rejects(control.setAccess(admin, B, { businessId: business, confirmation: "Other", reason: "first pilot" }, true), { code: "name_differs" }); assert.equal(await customer.accessOf(deps()), "off");
  await control.setAccess(admin, B, { businessId: business, confirmation: "tumble", reason: "first pilot" }, true); assert.equal(await customer.accessOf(deps()), "on"); await control.setStopped(admin, B, true); assert.equal(await customer.accessOf(deps()), "paused");
  const seen = await control.loadControl(admin); assert.equal(seen.stopped, true); assert.deepEqual(seen.customers.map(({ name, active }) => [name, active]), [["tumble", true]]); await assert.rejects(control.setStopped(admin, B, false, ""), { code: "reason_needed" });
  await control.setAccess(admin, B, { businessId: business, confirmation: "tumble", reason: "pilot over" }, false); await control.setStopped(admin, B, false, "checked"); assert.equal(await customer.accessOf(deps()), "paused");
});

const open = async () => (await q("select id,reserved_usd::float r,cap_usd::float c from creative_lab_budgets where closed_at is null"))[0], spend = (id) => q("select step,state,reserved_usd::float r,actual_usd::float a from creative_studio_spend where production_id=$1 order by created_at", [id]);
test("paid: what a request didn't use goes back by itself, once, and nothing goes back without a stated cost", async () => {
  await budget(4.5); const d = paidDeps(B, "tumble"), id = await planned(d); await approve(d, id); for (let n = 0; n < 9 && !(await film(id)).delivered_at; n += 1) await customer.workOnFilm(d, id, soon()); const row = await film(id); assert.ok(row.delivered_at, row.error_code);
  const list = await spend(id), stated = list.filter((one) => one.state === "settled"), held = list.filter((one) => one.state === "held"), sum = (rows, key) => rows.reduce((total, one) => total + one[key], 0), near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
  assert.ok(stated.some((one) => one.step.startsWith("film_") && one.a === 0.4 && one.r > 0.4), "a clip's price arrives later than its order"); assert.ok(held.length && held.every((one) => one.step === "director"), "the stand-in director states no price");
  near((await open()).r, sum(stated, "a") + sum(held, "r")); near(Number(row.reserved_usd), sum(stated, "a") + sum(held, "r")); assert.ok(stated.every((one) => one.a <= one.r));
  // Saved again, or claimed by another film, it changes nothing.
  const at = (await open()).r, order = { step: "x", usd: 0, costBasis: "stated_by_provider" }; const second = await planned(paidDeps(A, "tumble")), before = (await open()).r; assert.ok(before > at);
  await q("update creative_studio_productions set requests = requests || $2::jsonb where id=$1", [second, JSON.stringify([{ ...order, hold: (await q("select id from creative_studio_spend where production_id=$1 and state='held' limit 1", [id]))[0].id }, { ...order, hold: (await q("select id from creative_studio_spend where production_id=$1 and state='settled' limit 1", [id]))[0].id }, { ...order, hold: "nonsense" }])]); near((await open()).r, before);
  const [mine] = await q("select id,reserved_usd::float r from creative_studio_spend where production_id=$1 and state='held'", [second]), save = (extra) => q("update creative_studio_productions set requests=$2 where id=$1", [second, JSON.stringify(extra)]);
  for (const cost of [{ usd: null, costBasis: "unknown" }, { usd: 0.01, costBasis: "from_published_price" }, { usd: -1, costBasis: "stated_by_provider" }, { usd: "0.01", costBasis: "stated_by_provider" }]) { await save([{ step: "x", hold: mine.id, ...cost }]); near((await open()).r, before); }
  await save([{ ...order, hold: mine.id, usd: 0.10001 }]); near((await open()).r, before - mine.r + 0.1001); await save([{ ...order, hold: mine.id, usd: 0.1 }]); await save([{ ...order, hold: mine.id, usd: 0 }]); near((await open()).r, before - mine.r + 0.1001);
  // More than was set aside fills the budget at most, and then nothing more can be asked.
  await q("update creative_lab_budgets set cap_usd=reserved_usd+0.3 where closed_at is null"); const [third] = await q("insert into creative_studio_productions(created_by,brief_key,mode,wish) values($1,'customer','paid','{}') returning id", [A]).catch(() => [null]); assert.equal(third, null, "a staff film can't use the customers' name");
  await customer.discardPlan(paidDeps(A, "tumble"), second); const next = await customer.startFilm(paidDeps(A, "tumble"), wanted()), hold = async (usd) => (await q("select creative_studio_hold_spend($1,'look',$2) h", [next, usd]))[0].h, first = await hold(0.2); assert.ok(first); assert.equal(await hold(0.2), null, "the limit holds"); assert.ok(await hold(0.05));
  await q("update creative_studio_productions set requests=$2 where id=$1", [next, JSON.stringify([{ ...order, hold: first, usd: 0.9 }])]); const full = await open(); near(full.r, full.c); assert.equal(await hold(0.01), null);
  await q("delete from auth.users where id=$1", [B]); assert.equal((await spend(id)).length, list.length, "what was spent is still known after the account is gone"); await budget(null);
});

test("paid: refused for speed or money, or stopped just in time: nothing sent, nothing kept, nothing lost", async () => {
  await budget(4.5); const { AiError } = await importApp("lib/ai/index.ts"), { MediaError } = await importApp("lib/media/types.ts"), { recordedAi } = await importApp("lib/creative/lab/records.ts"); let slow = 2; const d = paidDeps(A, "tumble"), director = d.director;
  const busy = { ...d, director: (record) => recordedAi(record, () => clock, (onAttempt) => ({ structured: async (request) => { if (slow > 0) { slow -= 1; await onAttempt({ errorCode: "rate_limited", observedCostUsd: null, estimatedCostUsd: null }); throw new AiError("rate_limited", "slow down"); } await onAttempt({ errorCode: null, observedCostUsd: 0.05, estimatedCostUsd: null }); return director().structured(request); } })) };
  const id = await customer.startFilm(busy, wanted()); for (let n = 0; n < 6 && (await film(id)).stage === "direct"; n += 1) await customer.workOnFilm(busy, id, soon()); assert.equal((await film(id)).stage, "plan"); const list = await spend(id); assert.equal(list.filter((one) => one.a === 0).length, 2); assert.ok(list.every((one) => one.state === "settled")); assert.ok(Math.abs((await open()).r - 0.05 * (list.length - 2)) < 1e-6);
  await approve(busy, id); const real = busy.makers(); let sent = 0; const cut = { ...busy, makers: () => ({ ...real, picture: async () => { sent += 1; return real.picture({ references: [1] }); } }), admin: { ...admin, rpc: async (name, args) => { if (name === "creative_studio_hold_spend") await stop(true); return admin.rpc(name, args); } } };
  assert.equal(await customer.workOnFilm(cut, id, soon()), "waiting"); assert.equal(sent, 0, "a worker already past the first check sends nothing"); const row = await film(id); assert.equal(row.stage, "film"); assert.equal(row.claimed_at, null); assert.equal((await ledger(id)).status, "reserved"); assert.equal((await spend(id)).length, list.length); await stop(false);
  const before = (await open()).r, broke = { ...busy, makers: () => ({ ...real, picture: async () => { throw new MediaError("insufficient_credits"); } }) }; await customer.workOnFilm(broke, id, soon()); assert.ok(Math.abs((await open()).r - before) < 1e-6, `a refusal for lack of money is free: ${JSON.stringify([before, await open(), await spend(id)])}`); assert.equal((await ledger(id)).status, "refunded"); await budget(null);
});

test("rehearsal: six customers at once, each with something else going wrong, and every credit, dollar and draft adds up", async () => {
  await budget(30); const { MediaError } = await importApp("lib/media/types.ts"), ids = Array.from({ length: 6 }, (_, n) => `cccccccc-0000-4000-8000-00000000000${n + 1}`), OTHERS = [A, B];
  for (const id of ids) {
    const path = `${id}/product/${ASSET}.jpg`; stored.set(key("brand-kit", path), photo); await q("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.invalid`]); await allow(id);
    await q("insert into businesses(owner_user_id,brand_name,brand_description,industry,plan,automation_level) values($1,'tumble','One bottle.','Homeware','max','assisted') on conflict (owner_user_id) do update set plan='max',brand_name='tumble',brand_description='One bottle.',industry='Homeware'", [id]);
    await q("insert into brand_kits(owner_user_id,version,source,brief,answers,assets) values($1,1,'brand_hub','It does not leak.',$2,$3)", [id, JSON.stringify({ offerings: ["The bottle"], avoid: { rules: [], words: [] }, facts_confirmed: ["Steel body"] }), JSON.stringify([{ id: ASSET, kind: "product", path, mimeType: "image/jpeg", byteSize: photo.length, description: "The bottle", chips: [], look: "", describedBy: "owner" }])]);
  }
  const plain = drawer(), pass = () => ({ report: { by: "watched", areas: Object.fromEntries(AREAS.map((area) => [area, { ok: true, note: "" }])), faults: [] }, reportedCostUsd: 0.05 }), bad = () => ({ report: { ...pass().report, faults: [{ area: "words", from: 0, to: 1, what: "A title is hard to read.", must: true, fix: "Make it larger." }] }, reportedCostUsd: 0.05 }), times = (n, first, then) => { let left = n; return (...args) => { if (left > 0) { left -= 1; return first(...args); } return then(...args); }; }, busy = async () => { throw new MediaError("rate_limited"); };
  const base = ids.map((id) => paidDeps(id, "tumble")), usual = base.map((d) => d.makers()), looks = async () => ({ review: structuredClone(RECORDED["tumble_lite.mp4"]), reportedCostUsd: 0.04 });
  const make = (n, makers = {}, over = {}) => ({ ...base[n], makers: () => ({ ...usual[n], ...makers }), ...over }), crash = async () => { throw new Error("browser_crashed"); };
  const d = [make(0), // Nothing goes wrong.
    make(1, { picture: times(2, busy, usual[1].picture), film: times(1, busy, usual[1].film), look: times(2, busy, looks), watch: times(2, busy, async () => pass()) }), // Every provider is busy at first.
    make(2, {}, { renderer: { ...plain, render: times(2, crash, plain.render) } }), // The film browser crashes twice.
    make(3, { watch: times(1, async () => bad(), async () => pass()) }), // The reviewer sends it back once.
    make(4, { poll: async () => ({ kind: "failed", code: "generation_failed", reportedCostUsd: 0 }) }), // The video can't be made.
    make(5, { watch: async () => bad() })]; // It is never good enough.
  const started = await Promise.all(d.map((one) => customer.startFilm(one, wanted()))), go = async (one, n) => customer.workOnFilm(one, started[n], soon());
  assert.deepEqual(await Promise.all(d.map(go)), Array(6).fill("customer")); await Promise.all(d.map((one, n) => approve(one, started[n]))); for (const id of started) assert.equal((await ledger(id)).status, "reserved");
  // Two workers on every film, a stop in the middle, and one page closed halfway: the scheduled worker takes that one over.
  for (let n = 0; n < 24; n += 1) { if (n === 1) { await stop(true); const before = JSON.stringify(await q("select count(*)::int n from creative_studio_spend")); assert.ok((await Promise.all(d.map(go))).every((said) => said === "waiting")); assert.equal(JSON.stringify(await q("select count(*)::int n from creative_studio_spend")), before, "stopped means nothing is asked"); await stop(false); } const open = d.flatMap((one, i) => (i === 0 && n > 0 ? [] : [go(one, i), go(one, i)])); await Promise.all(open); clock += 20_000; }
  assert.equal((await film(started[0])).delivered_at, null, "its page was closed halfway"); const nobody = { ...d[0], owner: undefined }; for (let n = 0; n < 6; n += 1) { await customer.workOnNextFilm(nobody, 60_000); clock += 20_000; }
  const ended = await Promise.all(started.map(film)); assert.deepEqual(ended.map((row) => (row.delivered_at ? "delivered" : row.error_code)), ["delivered", "delivered", "delivered", "delivered", "video_failed", "not_good_enough"]);
  for (const [n, row] of ended.entries()) { assert.equal((await ledger(row.id)).status, n < 4 ? "settled" : "refunded"); assert.equal((await q("select count(*)::int n from voom_credit_ledger where generation_id=$1", [row.id]))[0].n, 1); assert.equal((await q("select count(*)::int n from mara_drafts where owner_user_id=$1", [ids[n]]))[0].n, n < 4 ? 1 : 0); }
  for (const [n, row] of ended.entries()) assert.ok(Object.values(row.files.clips ?? {}).every((path) => path.startsWith(`${ids[n]}/`)), "nobody has another's footage"); assert.equal((await q("select count(*)::int n from mara_drafts where owner_user_id=any($1)", [OTHERS]))[0].n, 0);
  for (const row of ended) for (const step of new Set(row.requests.map((one) => one.step).filter((step) => /^(opening|film|check)_/.test(step)))) assert.ok(row.requests.filter((one) => one.step === step && one.ok).length <= 1, `${step} was never paid for twice`); const turned = ended[1].requests.filter((one) => one.costBasis === "not_charged"); assert.deepEqual([...new Set(turned.map((one) => one.step))].sort(), ["check_car", "film_car", "opening_car", "watch_film"], "every busy provider was asked again, free"); assert.ok(turned.every((one) => !one.ok && !one.usd));
  // The one that was never good enough is picked up once, from the same footage, and pays only when it arrives.
  const shots = base[5].calls.film, again = make(5, { watch: async () => pass() }), next = await customer.recoverFilm(again, started[5]); await approve(again, next); for (let n = 0; n < 12 && (await customer.workOnFilm(again, next, soon())) !== "over"; n += 1) clock += 20_000; const saved = await film(next); assert.ok(saved.delivered_at, saved.error_code); assert.equal(base[5].calls.film, shots, "nothing was filmed again"); assert.equal((await ledger(next)).status, "settled"); await assert.rejects(customer.recoverFilm(again, started[5]), { code: "cannot_recover" });
  const [sums] = await q("select (select reserved_usd::float from creative_lab_budgets where closed_at is null) b,(select sum(case when state='settled' then actual_usd else reserved_usd end)::float from creative_studio_spend where production_id=any($1)) s", [[...started, next]]); assert.ok(Math.abs(sums.b - sums.s) < 1e-6, `the budget says ${sums.b}, the requests ${sums.s}`); await budget(null);
});

test("paid: a provider that stays busy is waited for within reason, and then every credit goes back", async () => {
  await budget(4.5); const { MediaError } = await importApp("lib/media/types.ts"); let asked = 0; const d = paidDeps(A, "tumble", { makers: { picture: async () => { asked += 1; throw new MediaError("rate_limited"); } } }), id = await planned(d); await approve(d, id); const before = (await open()).r;
  for (let n = 0; n < 80 && (await customer.workOnFilm(d, id, soon())) !== "over"; n += 1) clock += 20_000; assert.equal(asked, 61); const row = await film(id); assert.equal(row.stage, "failed"); assert.equal((await ledger(id)).status, "refunded"); assert.ok(Math.abs((await open()).r - before) < 1e-6, "and nothing was spent"); await budget(null);
});

test("0132: undo is complete", async () => {
  const other = await createSupabaseLite(); await other.db.exec(readFileSync(new URL("../supabase/rollbacks/0134_creative_studio_posts.sql", import.meta.url), "utf8")); await other.db.exec(readFileSync(new URL("../supabase/rollbacks/0133_creative_studio_pilot.sql", import.meta.url), "utf8")); await other.db.exec(readFileSync(new URL("../supabase/rollbacks/0132_creative_studio_control.sql", import.meta.url), "utf8"));
  assert.equal((await other.db.query("select (select count(*) from pg_proc where proname in ('creative_studio_access_of','creative_studio_require_on','creative_studio_change_alone','creative_studio_only_when_on','creative_studio_hold_spend','creative_studio_settle_spend','creative_studio_operator_only','creative_studio_set_switch','creative_studio_set_access'))+(select count(*) from pg_tables where tablename in ('creative_studio_switch','creative_studio_access','creative_studio_spend'))+(select count(*) from pg_trigger where tgname in ('creative_studio_only_when_on','creative_studio_settle_spend')) n")).rows[0].n, 0); await other.db.close();
});

test("a discarded plan, a second failure or a clip taken back can't be picked up", async () => {
  await budget(4.5); const d = paidDeps(B, "tumble"), dropped = await planned(d); await customer.discardPlan(d, dropped); await assert.rejects(customer.recoverFilm(d, dropped), { code: "cannot_recover" });
  const bytes = movie(6), { id: clip } = await clips.clipAddress(admin, A, bytes.length); stored.set(key("creative-lab", `${A}/studio-footage/${clip}.mp4`), bytes); await clips.keepClip(admin, { owner: A, id: clip, shows: "Our barista", rights: true });
  const a = paidDeps(A, "cafe"), broken = { ...a, renderer: drawer({ fail: true }) }, start = async () => { const id = await planned(a, wanted({ product: false, photos: [], clips: [clip] })); await approve(a, id); await customer.workOnFilm(broken, id, soon()); return id; };
  const first = await start(), second = await customer.recoverFilm(a, first); await approve(a, second); await customer.workOnFilm(broken, second, soon()); assert.equal((await ledger(second)).status, "refunded"); await assert.rejects(customer.recoverFilm(a, second), { code: "cannot_recover" }, "never more than once");
  const third = await start(); await clips.removeClip(admin, A, clip); await assert.rejects(customer.recoverFilm(a, third), { code: "cannot_recover" }); await assert.rejects(customer.startFilm(a, wanted({ product: false, photos: [], clips: [] })), { code: "daily_limit" }, "the day's limit on plans still holds"); await budget(null);
});

test("paid: a film with new footage stays inside the money set aside, and says it holds AI footage", async () => {
  await budget(4.5); const d = paidDeps(B, "tumble"), id = await planned(d); assert.ok(d.calls.picture === 0 && d.calls.film === 0, "nothing is filmed before the owner approves");
  await approve(d, id); let now; for (let n = 0; n < 12 && (now = await customer.workOnFilm(d, id, soon())) === "waiting"; n += 1) clock += 15_000; assert.equal(now, "over"); const done = await film(id); assert.equal(done.stage, "ready"); assert.ok(done.delivered_at); assert.ok(d.calls.film >= 1 && d.calls.film === d.calls.picture);
  assert.equal((await q("select content_meta from mara_drafts where id=$1", [id]))[0].content_meta.aiGenerated, true); const [spent] = await q("select reserved_usd::float r,cap_usd::float c from creative_lab_budgets where closed_at is null"); assert.ok(spent.r <= spent.c && spent.r === Number(done.reserved_usd)); assert.ok(Number(done.reported_usd) <= spent.r);
});

test("paid: no budget, no room on the key, no AAC or a spent limit all stop it, and credits come back", async () => {
  await budget(null); await assert.rejects(customer.startFilm(paidDeps(A, "tumble"), wanted()), { code: "no_budget" }); await budget(4.5);
  await assert.rejects(customer.startFilm({ ...paidDeps(A, "tumble"), renderer: { ...drawer(), makesAac: async () => false } }, wanted()), { code: "no_aac" });
  let asked = 0; const flaky = (fails) => ({ ...paidDeps(A, "tumble"), renderer: { ...drawer(), makesAac: async () => { asked += 1; if (asked <= fails) throw new Error("spawn ETXTBSY"); return true; } } });
  await assert.rejects(customer.startFilm(flaky(9), wanted()), { code: "unavailable" }); assert.equal(asked, 2, "asked once more, and never called a missing encoder");
  const d = paidDeps(A, "tumble"), id = await planned(d); await assert.rejects(approve({ ...d, allowance: async () => 1 }, id), { code: "key_too_low" }); assert.equal(await ledger(id), null);
  // And no plan is paid for that this key could never turn into a film.
  const before = paidDeps(B, "tumble"); await assert.rejects(customer.startFilm({ ...before, allowance: async () => 2.7 }, wanted()), { code: "key_too_low" }); assert.deepEqual(before.calls, { look: 0, picture: 0, film: 0, watch: 0 }); assert.equal((await q("select 1 from creative_studio_productions where owner_user_id=$1 and stage='direct'", [B])).length, 0);
  await approve(d, id); await q("update creative_lab_budgets set reserved_usd=cap_usd where closed_at is null"); assert.equal(await customer.workOnFilm(d, id, soon()), "over"); assert.equal((await film(id)).stage, "failed"); assert.equal((await ledger(id)).status, "refunded"); assert.equal(d.calls.film, 0);
  await budget(4.5); const refused = paidDeps(B, "tumble", { makers: { film: async () => { throw new Error("socket"); } } }), other = await planned(refused); await approve(refused, other); await customer.workOnFilm(refused, other, soon()); assert.ok(["failed", "uncertain"].includes((await film(other)).stage)); assert.equal((await ledger(other)).status, "refunded"); await budget(null);
});

test("cutting a product out keeps a white label on white, and still opens the gap in a handle", async () => {
  const { cutOut } = await importApp("lib/creative/studio/draw.ts"), make = (w, h) => { let d = new Uint8ClampedArray(w * h * 4); return { width: w, height: h, getContext: () => ({ drawImage: (from) => d.set(from.data), getImageData: () => ({ data: d }), putImageData: (image) => { d = image.data; } }), alpha: (x, y) => d[(y * w + x) * 4 + 3] }; };
  const drawn = async (inside) => { const { data, info } = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#fff"/><rect x="80" y="60" width="140" height="280" fill="#0aa"/>${inside}</svg>`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return cutOut({ data, width: info.width, height: info.height }, make); };
  const label = await drawn('<rect x="95" y="180" width="110" height="90" fill="#fbfbfb"/><rect x="110" y="200" width="60" height="12" fill="#111"/><rect x="110" y="225" width="40" height="8" fill="#111"/>');
  assert.equal(label.alpha(10, 10), 0, "the backdrop is gone"); for (const at of [[100, 190], [150, 260], [130, 205], [200, 220]]) assert.equal(label.alpha(...at), 255, "the whole label stays");
  const handle = await drawn('<rect x="110" y="80" width="80" height="40" fill="#fff"/>'); assert.equal(handle.alpha(150, 100), 0, "the backdrop inside the handle is gone"); assert.equal(handle.alpha(150, 200), 255);
});

test("the owner's limit on new footage is a rule, not a request", async () => {
  await assert.rejects(customer.startFilm(deps(), wanted({ wish: { ...NO, newClips: 5 } })), { code: "invalid" });
  await budget(4.5); const none = paidDeps(A, "tumble"), id = await customer.startFilm(none, wanted({ wish: { ...NO, newClips: 0 } })); assert.equal(await customer.workOnFilm(none, id, soon()), "over");
  const over = await film(id); assert.equal(over.stage, "failed"); assert.ok(["too_many_clips", "pitch_unusable"].includes(over.error_code), over.error_code); assert.equal(none.calls.film + none.calls.picture, 0); assert.equal(await ledger(id), null);
  const two = paidDeps(B, "tumble"), kept = await planned(two, wanted({ wish: { ...NO, newClips: 2 } })); assert.equal((await film(kept)).stage, "plan");
  await q("update creative_studio_productions set stage='failed',error_code='discarded' where id=$1", [kept]); await budget(null);
  const director = await importApp("lib/creative/studio/director.ts"); assert.equal(director.tooManyClips({ shots: [{}, {}, {}] }, { ...NO, newClips: 2 }).length, 1); assert.equal(director.tooManyClips({ shots: [{}, {}] }, { ...NO, newClips: 2 }).length, 0); assert.equal(director.tooManyClips({ shots: [{}, {}, {}] }, NO).length, 0);
});

const chrome = existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") || process.env.VOOM_CHROMIUM_PATH || process.env.CHROME_PATH;
test("the server draws a real film by itself, in a page that can reach nothing else", { skip: chrome ? false : "no browser here" }, async () => {
  execFileSync(process.execPath, ["scripts/build-studio-engine.mjs"]);
  const { serverRenderer } = await importApp("lib/creative/studio/render.ts"), { readMovie } = await importApp("lib/creative/studio/pictures.ts"), { movieSeconds } = await importApp("lib/creative/studio/slow.ts");
  const made = await serverRenderer.render(language.productionSchema.parse(SAMPLES.plain_nothing.production), { clips: {}, reviews: {} }, "review"); assert.ok(made.ok, JSON.stringify(made.blocked));
  assert.ok(Math.abs(movieSeconds(made.film) - made.seconds) < 0.2); const read = readMovie(made.film); assert.equal(read.width, 540); assert.equal(read.pieces.length, Math.round(made.seconds * 30)); assert.ok(read.pieces[0].key);
  // The film it just made can be opened and played again, which is what happens to a customer's clip.
  const heard = await serverRenderer.hear({ film: made.film }); assert.equal(heard.film.width, 540); assert.ok(Math.abs(heard.film.seconds - made.seconds) < 0.3);
});

test("a clip too large to hand over in one go still plays in the film browser", { skip: !chrome }, async () => {
  const { serverRenderer } = await importApp("lib/creative/studio/render.ts"), small = readFileSync(new URL("./helpers/synthetic-reel.mp4", import.meta.url)), room = Buffer.alloc(14 * 1024 * 1024); room.writeUInt32BE(room.length, 0); room.write("free", 4);
  const { clip } = await serverRenderer.hear({ clip: new Uint8Array(Buffer.concat([small, room])) }); assert.ok(clip.width > 0 && clip.height > clip.width && clip.seconds > 0.5);
  // The checker is sent the clip twice in one request, so it gets a small copy.
  const copy = await serverRenderer.small(new Uint8Array(Buffer.concat([small, room]))), seen = (await importApp("lib/media/media-inspect.ts")).inspectVideoBytes(copy); assert.ok(seen && seen.width <= 540); assert.ok(copy.length < 6_000_000); assert.ok(Math.abs(seen.durationSeconds - clip.seconds) < 0.2);
});

test("in a real browser: playing footage, a still picture and a stopped copy are told apart in the finished file", { skip: !chrome }, async () => {
  const { serverRenderer } = await importApp("lib/creative/studio/render.ts"), { readMovie } = await importApp("lib/creative/studio/pictures.ts"), clip = new Uint8Array(readFileSync(new URL("./helpers/synthetic-reel.mp4", import.meta.url))), heard = await serverRenderer.hear({ clip }), long = Math.min(4, heard.clip.seconds - 0.1);
  const production = language.productionSchema.parse({ ...SAMPLES.plain_nothing.production, shots: [], subtitles: { look: "none" }, scenes: [{ job: "It plays", hear: [{ what: "a silent test", by: "quiet" }], seconds: long, ground: { colour: "paper" }, camera: { from: [50, 50, 1], to: [50, 50, 1.08], ease: "even" }, layers: [{ kind: "clip", clip: "own_a", x: 50, y: 50, w: 100, from: 0, volume: 0 }] }] });
  const review = { seconds: heard.clip.seconds, faces: [], product: [], glitches: [], said: [], moments: [] }, movie = readMovie(clip), one = movie.pieces.find((piece) => piece.key), still = writeMp4({ width: movie.width, height: movie.height, fps: 30, avcC: movie.avcC, video: Array.from({ length: Math.round(heard.clip.seconds * 30) }, () => ({ data: clip.slice(one.at, one.at + one.size), key: true, ticks: 1000 })) }), files = (bytes) => ({ clips: { own_a: bytes }, reviews: { own_a: review } });
  const plays = await serverRenderer.render(production, files(clip), "review"); assert.ok(plays.ok, JSON.stringify(plays.blocked)); assert.equal(plays.movement[0].state, "moves", JSON.stringify(plays.movement));
  const quiet = await serverRenderer.render(production, files(still), "review"); assert.equal(quiet.movement[0].state, "still", "a slow zoom over a still picture isn't footage that plays"); const stopped = await serverRenderer.measure(production, files(clip), quiet.film); assert.equal(stopped[0].state, "frozen", JSON.stringify(stopped));
});

test("the packaged encoder makes the server's sound: H.264 and AAC, full size, as long as the pictures", { skip: chrome ? false : "no browser here" }, async () => {
  const { rendererWith } = await importApp("lib/creative/studio/render.ts"), { writeFileSync } = await import("node:fs"), film = rendererWith({ packaged: true }); assert.equal(await film.makesAac(), true);
  const made = await film.render(language.productionSchema.parse(SAMPLES.plain_nothing.production), { clips: {}, reviews: {} }, "full"); assert.ok(made.ok); assert.equal(made.sound, "aac"); if (process.env.VOOM_KEEP_FILM) writeFileSync(process.env.VOOM_KEEP_FILM, made.film);
  const { readMovie } = await importApp("lib/creative/studio/pictures.ts"), { inspectVideoBytes } = await importApp("lib/media/media-inspect.ts"), text = Buffer.from(made.film).toString("latin1"), read = readMovie(made.film);
  assert.deepEqual([read.width, read.height], [1080, 1920]); for (const part of ["avc1", "avcC", "mp4a", "esds"]) assert.ok(text.includes(part), part); assert.ok(!text.includes("Opus") && !text.includes("edts"), "no Opus and no edit list"); assert.ok(text.indexOf("moov") < text.indexOf("mdat"), "it can start before it has loaded");
  const seen = inspectVideoBytes(made.film); assert.deepEqual([seen?.mimeType, seen?.width, seen?.height], ["video/mp4", 1080, 1920], "the app's own upload check accepts it"); assert.ok(Math.abs(seen.durationSeconds - made.seconds) < 0.2);
});

test("the Brand page's ready-made rules never block an ordinary film, and an owner's rule about what is shown still does", async () => {
  const director = await importApp("lib/creative/studio/director.ts"), makers = await importApp("lib/creative/studio/makers.ts"), { AVOID_RULES } = await importApp("lib/brand/sections.ts");
  const shot = { id: "stuck", maker: "silent", seconds: 6, person: "An invented adult in their thirties, natural face, looking at the cat.", place: "A small café with a mountain poster", framing: "Vertical, one person", action: "They smile.", lines: [], sound: "", delivery: "", showsProduct: false };
  const plan = { shape: "9:16", scenes: [{ layers: [{ kind: "text", text: "No rush." }] }], shots: [shot] }, brief = (mustAvoid) => ({ key: "customer", business: {}, products: [], weeklyNote: "", assets: {}, brandKit: { mustAvoid, bannedWords: [] } });
  assert.deepEqual(director.truthProblems(plan, brief([...AVOID_RULES])), []);
  assert.deepEqual(director.truthProblems(plan, brief([...AVOID_RULES, "No mountains"])), ["It breaks the owner's rule: No mountains"]);
  const asked = (rules) => makers.shotPrompt(shot, brief(rules));
  assert.doesNotMatch(asked([...AVOID_RULES]), /buy now|Never show/); assert.match(asked([...AVOID_RULES, "No gyms or athletes"]), /Never show: No gyms or athletes\./);
});
