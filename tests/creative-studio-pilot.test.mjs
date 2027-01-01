// The Production pilot: every lock that has to be open, and a whole film under
// Production's settings. Real migrations and credit ledger, stand-in AI.
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, beforeEach } from "node:test";
import { pgrest } from "./helpers/pgrest-lite.mjs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { importApp } from "./helpers/rendered-surface.mjs";

const access = await importApp("lib/creative/lab/access.ts"), customer = await importApp("lib/creative/studio/customer.ts"), control = await importApp("lib/creative/studio/control.ts"), runner = await importApp("lib/creative/studio/runner.ts");
const makers = await importApp("lib/creative/studio/makers.ts"), views = await importApp("lib/creative/studio/customer-views.ts"), { loadStudioHome } = await importApp("lib/creative/studio/views.ts"), { filmsForCustomers } = await importApp("lib/creative/studio/flags.ts");
const { simulatedDirector } = await importApp("lib/creative/studio/simulate.ts"), { AREAS } = await importApp("lib/creative/studio/final.ts"), { writeMp4 } = await importApp("lib/creative/studio/mp4.ts"), language = await importApp("lib/creative/studio/language.ts"), { RECORDED } = await importApp("lib/creative/studio/recorded.ts");
const sharp = (await import("sharp")).default, picture = async (width, height) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#ddd" } }).jpeg().toBuffer()), opening = await picture(1080, 1920);
const photo = new Uint8Array(await sharp({ create: { width: 864, height: 1152, channels: 3, background: "#f2f2f2" } }).composite([{ input: { create: { width: 300, height: 900, channels: 3, background: "#e06a1b" } }, left: 280, top: 120 }]).jpeg().toBuffer());

const SITE = { VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://spqkkbznzxxkdtexyqzh.supabase.co", MEDIA_PROVIDER: "openrouter", VIDEO_PROVIDER: "openrouter", MEDIA_IMAGE_MODEL: "customers/model", OPENROUTER_API_KEY: "customers-key" };
const OPEN = { ...SITE, VOOM_STUDIO_PILOT_ENABLED: "true", STUDIO_OPENROUTER_API_KEY: "studio-key" };
const { db } = await createSupabaseLite(); after(() => db.close());
const OWNER = "aaaaaaaa-0000-4000-8000-000000000001", OTHER = "bbbbbbbb-0000-4000-8000-000000000002", OPERATOR = "cccccccc-0000-4000-8000-000000000003", ASSET = "11111111-0000-4000-8000-000000000001", q = async (text, values) => (await db.query(text, values)).rows;
const stored = new Map(), key = (bucket, path) => `${bucket}:${path}`;
const storage = { from: (bucket) => ({
  upload: async (path, bytes) => { stored.set(key(bucket, path), new Uint8Array(bytes)); return { data: {}, error: null }; }, remove: async (paths) => { for (const path of paths) stored.delete(key(bucket, path)); return { data: [], error: null }; },
  download: async (path) => (stored.has(key(bucket, path)) ? { data: new Blob([stored.get(key(bucket, path))]), error: null } : { data: null, error: { message: "missing" } }), createSignedUrl: async (path) => ({ data: { signedUrl: `https://files.invalid/${path}` }, error: null }), createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: "https://files.invalid/x", error: null })), error: null }),
}) };
const admin = { ...pgrest(db), storage }; let clock = Date.now();
const movie = (seconds) => writeMp4({ width: 720, height: 1280, fps: 30, avcC: Uint8Array.from([1, 100, 0, 40, 255, 225, 0, 0, 1, 0, 0]), video: Array.from({ length: Math.round(seconds * 30) }, (_, n) => ({ data: Uint8Array.from([0, 0, 0, 1, 9]), key: n % 60 === 0, ticks: 1000 })) });
const renderer = { makesAac: async () => true, small: async (clip) => clip, hear: async (files) => Object.fromEntries(Object.keys(files).map((id) => [id, { heard: [{ start: 0.2, end: 2 }], width: 720, height: 1280, seconds: 8 }])), render: async (production) => ({ ok: true, film: movie(language.duration(production)), sound: "aac", notes: [], seconds: language.duration(production) }) };
const pilot = (env = OPEN, over = {}) => { const sent = []; return { admin, owner: OWNER, env: access.studioEnv(env), now: () => clock, renderer, sent, allowance: async () => 20, balance: async () => 20,
  director: () => ({ structured: async (request) => { sent.push("director"); return simulatedDirector({ ...(await q("select brief from creative_studio_productions where owner_user_id=$1 order by created_at desc limit 1", [OWNER]))[0].brief, standIn: "tumble" }, "any", []).structured(request); } }),
  makers: () => ({ look: async () => ({ review: structuredClone(RECORDED["tumble_lite.mp4"]), reportedCostUsd: 0.04 }), picture: async () => { sent.push("picture"); return { bytes: opening, reportedCostUsd: 0.08 }; }, film: async () => { sent.push("film"); return { providerJobId: "job" }; }, poll: async () => ({ kind: "complete", media: { bytes: movie(8), mimeType: "video/mp4" }, reportedCostUsd: 0.4 }), watch: async () => ({ report: { by: "watched", areas: Object.fromEntries(AREAS.map((area) => [area, { ok: true, note: "" }])), faults: [] }, reportedCostUsd: 0.05 }) }), ...over }; };
const wanted = { wish: { register: "any", people: "any", note: "" }, product: true, photos: [ASSET], clips: [] };
const give = async (owner = OWNER, active = true) => { const [{ id, brand_name }] = await q("select id,brand_name from businesses where owner_user_id=$1", [owner]); return control.setAccess(admin, OPERATOR, { businessId: id, confirmation: brand_name, reason: "the pilot" }, active); };
const openUp = async () => { await control.setStopped(admin, OPERATOR, false, "the pilot"); await give(); await control.setBudget(admin, OPERATOR, { usd: "20", days: "28", reason: "the pilot" }); };
const whole = async (d) => { const id = await customer.startFilm(d, wanted); assert.equal(await customer.workOnFilm(d, id, clock + 60_000), "customer"); await customer.approveFilm(d, { id, credits: customer.priceOf(await runner.readProduction(admin, id, OWNER)) }); for (let n = 0; n < 9; n += 1) if (await customer.workOnFilm(d, id, clock + 60_000) === "over") break; return (await q("select * from creative_studio_productions where id=$1", [id]))[0]; };

beforeEach(async () => {
  clock = Date.now(); stored.clear(); await db.exec("set session_replication_role=replica; delete from admin_memberships; set session_replication_role=origin; delete from auth.users; delete from creative_studio_spend; delete from creative_lab_budgets; update creative_studio_switch set stopped=true, most_customers=1");
  for (const [id, name] of [[OWNER, "Mine"], [OTHER, "Somebody else"], [OPERATOR, "Staff"]]) {
    await q("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.invalid`]);
    await q("insert into businesses(owner_user_id,brand_name,brand_description,industry,plan,automation_level) values($1,$2,'One bottle.','Homeware','max','assisted') on conflict (owner_user_id) do update set plan='max',brand_name=excluded.brand_name,brand_description=excluded.brand_description,industry=excluded.industry", [id, name]);
  }
  const path = `${OWNER}/product/${ASSET}.jpg`; stored.set(key("brand-kit", path), photo);
  await q("insert into brand_kits(owner_user_id,version,source,brief,answers,assets) values($1,1,'brand_hub','It does not leak.',$2,$3)", [OWNER, JSON.stringify({ offerings: ["The bottle"], facts_confirmed: ["Steel body"] }), JSON.stringify([{ id: ASSET, kind: "product", path, mimeType: "image/jpeg", byteSize: photo.length, description: "The bottle", chips: [], look: "", describedBy: "owner" }])]);
  await q("insert into admin_memberships(user_id,role,active,granted_by,grant_reason) values($1::uuid,'operator',true,$1::text,'test grant here')", [OPERATOR]); await db.exec(`set session_replication_role=replica; update admin_memberships set mfa_factor_id='99999999-0000-4000-8000-000000000009',mfa_bound_at=now(); set session_replication_role=origin`);
});

test("in Production the Studio exists only with its own setting, and test films never do", () => {
  const { studioAvailable, creativeLabAvailable, studioEnv } = access, STAGING = { VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://staging.invalid", VOOM_CREATIVE_LAB_ENABLED: "true" };
  for (const value of [undefined, "", "false", "1", "TRUE", " true"]) assert.equal(studioAvailable({ ...SITE, VOOM_STUDIO_PILOT_ENABLED: value }), false, String(value));
  assert.equal(studioAvailable(OPEN), true); assert.equal(filmsForCustomers(OPEN), true); assert.equal(filmsForCustomers(SITE), false);
  // Test settings left on by mistake open nothing there, and a preview that reads the real database is neither one thing nor the other.
  const mistaken = { VOOM_CREATIVE_LAB_ENABLED: "true", VOOM_CREATIVE_LAB_PAID_ENABLED: "true", VOOM_STUDIO_CUSTOMERS_ENABLED: "true" };
  assert.equal(filmsForCustomers({ ...SITE, ...mistaken }), false); assert.equal(creativeLabAvailable({ ...OPEN, ...mistaken }), false); assert.equal(filmsForCustomers({ ...OPEN, ...mistaken, VERCEL_ENV: "preview" }), false); assert.equal(filmsForCustomers({ ...OPEN, ...mistaken, NEXT_PUBLIC_SUPABASE_URL: "https://staging.invalid" }), false);
  assert.equal(filmsForCustomers({ ...STAGING, VOOM_STUDIO_PILOT_ENABLED: "true" }), false); assert.equal(filmsForCustomers({ ...STAGING, VOOM_STUDIO_CUSTOMERS_ENABLED: "true" }), true); assert.equal(studioEnv(STAGING), STAGING, "test sites keep their settings");
});

test("in Production the Studio pays with its own key, never the one customers' pictures use", async () => {
  const env = access.studioEnv(OPEN); assert.equal(env.OPENROUTER_API_KEY, "studio-key"); assert.equal(makers.directorConfig(env).apiKey, "studio-key"); assert.equal(makers.directorConfig(env).model, "anthropic/claude-sonnet-5.6"); assert.deepEqual(runner.studioBlockers(env), []); assert.equal(OPEN.OPENROUTER_API_KEY, "customers-key", "customers' own settings are untouched"); assert.equal(env.MEDIA_IMAGE_MODEL, "google/gemini-nano-banana-3");
  for (const own of [undefined, "", " ", "customers-key"]) { const wrong = access.studioEnv({ ...OPEN, STUDIO_OPENROUTER_API_KEY: own }); assert.equal(wrong.OPENROUTER_API_KEY, undefined); assert.match(runner.studioBlockers(wrong).join(" "), /own provider key/); }
  await openUp(); for (const left of [null, 2.7]) await assert.rejects(customer.startFilm(pilot(OPEN, { allowance: async () => left }), wanted), { code: "key_too_low" }, "a key needs a limit of its own, with enough left");
  await assert.rejects(customer.startFilm(pilot({ ...OPEN, STUDIO_OPENROUTER_API_KEY: "" }), wanted), { code: "paid_off" }, "never a sample film in place of a real one"); assert.equal((await q("select count(*)::int n from creative_studio_productions"))[0].n, 0);
});

test("nothing is on after the migrations, and each lock alone keeps films shut", async () => {
  const fresh = await createSupabaseLite(), count = async (sql) => (await fresh.db.query(sql)).rows[0];
  assert.deepEqual(await count("select (select stopped from creative_studio_switch) stopped,(select count(*)::int from creative_studio_access) given,(select count(*)::int from creative_lab_budgets) budgets,(select most_customers::int from creative_studio_switch) most"), { stopped: true, given: 0, budgets: 0, most: 1 }); await fresh.db.close();
  const d = pilot(); assert.equal(await customer.accessOf(d), "off"); await openUp(); assert.equal(await customer.accessOf(d), "on"); assert.equal(await customer.accessOf({ ...d, owner: OTHER }), "off", "nobody else");
  await control.setStopped(admin, OPERATOR, true); await assert.rejects(customer.startFilm(d, wanted), { code: "paused" }); await control.setStopped(admin, OPERATOR, false, "go on");
  await give(OWNER, false); await assert.rejects(customer.startFilm(d, wanted), { code: "paused" }); await give();
  await control.setBudget(admin, OPERATOR, { usd: null, days: null, reason: "pilot over" }); await assert.rejects(customer.startFilm(d, wanted), { code: "no_budget" });
  assert.equal(await customer.accessOf(pilot(SITE)), "off"); assert.deepEqual(await customer.workOnNextFilm(pilot(SITE), 1000), { film: null, stopped: null, ended: 0 }); assert.deepEqual(d.sent, [], "and no provider heard of any of it");
});

test("a whole film under Production's settings ends as one private draft that waits for its owner", async () => {
  await openUp(); const d = pilot(), row = await whole(d); assert.ok(row.delivered_at, row.error_code); assert.equal(row.mode, "paid"); assert.ok(d.sent.includes("director"));
  const [draft] = await q("select status,approved_content_version,proposed_publish_at,content_meta from mara_drafts where id=$1", [row.id]); assert.equal(draft.status, "draft"); assert.equal(draft.approved_content_version, null); assert.equal(draft.proposed_publish_at, null); assert.equal(draft.content_meta.studioFilm, true); assert.equal(draft.content_meta.testOnly, undefined);
  assert.equal((await q("select status from voom_credit_ledger where generation_id=$1", [row.id]))[0].status, "settled"); for (const table of ["instagram_publish_queue", "tiktok_publish_queue", "youtube_publish_queue"]) assert.equal((await q(`select count(*)::int n from ${table}`))[0].n, 0, `${table} stays empty`);
  // Full automation can't approve it: that path only takes posts it was waiting for itself.
  await q("update businesses set automation_level='autopilot' where owner_user_id=$1", [OWNER]); assert.match((await admin.rpc("approve_autopilot_media_post", { p_owner: OWNER, p_draft: row.id, p_version: 1 })).error.message, /approval_content_changed/); assert.equal((await q("select status from mara_drafts where id=$1", [row.id]))[0].status, "draft");
  // Staff see who has films and what they cost, and nothing of the film itself.
  const home = await loadStudioHome(d); assert.equal(home.staff, false); assert.deepEqual(home.films, []); assert.deepEqual(home.briefs, []); assert.deepEqual(home.blockers, []); assert.ok(home.budget.reservedUsd > 0 && home.budget.capUsd === 20); assert.equal(home.account, 20); assert.equal((await loadStudioHome({ ...d, balance: async () => { throw new Error("x"); } })).account, "unknown"); await assert.rejects(runner.startProduction({ ...d, owner: undefined }, { briefKey: "cafe", mode: "simulated", wish: {}, actor: OPERATOR }), { code: "unavailable" });
});

test("two films a week, counted by the database, and failed ones only give so many tries back", async () => {
  await openUp(); const d = pilot(), made = (n, stage) => db.exec(`set session_replication_role=replica; insert into creative_studio_productions(created_by,owner_user_id,brief_key,brief,mode,wish,stage,credits,filming_approved_by,created_at,filming_approved_at) select '${OWNER}','${OWNER}','customer','{}','paid','{}','${stage}',40,'${OWNER}',now()-interval '2 days',now() from generate_series(1,${n}); set session_replication_role=origin`), clear = () => db.exec("set session_replication_role=replica; delete from creative_studio_productions; set session_replication_role=origin");
  await made(1, "ready"); assert.deepEqual(await customer.weekOf(d), { limit: 2, made: 1, tries: 1, full: false }); const id = await customer.startFilm(d, wanted); assert.equal(await customer.workOnFilm(d, id, clock + 60_000), "customer");
  await made(1, "ready"); await assert.rejects(customer.approveFilm(d, { id, credits: customer.priceOf(await runner.readProduction(admin, id, OWNER)) }), { code: "weekly_limit" }, "the plan was asked for in time, the film wasn't"); assert.equal((await q("select count(*)::int n from voom_credit_ledger where generation_id=$1", [id]))[0].n, 0, "and no credits were taken");
  await customer.discardPlan(d, id); const before = d.sent.length; await assert.rejects(customer.startFilm(d, wanted), { code: "weekly_limit" }); assert.equal(d.sent.length, before, "no plan is paid for"); assert.equal((await views.loadFilmsHome(d)).week.full, true);
  await assert.rejects(q("insert into creative_studio_productions(created_by,owner_user_id,brief_key,brief,mode,wish) values($1,$1,'customer','{}','paid','{}')", [OWNER]), /creative_studio_week_full/, "the database says no as well");
  await db.exec("set session_replication_role=replica; update creative_studio_productions set filming_approved_at=now()-interval '7 days 1 minute'; set session_replication_role=origin"); assert.equal((await customer.weekOf(d)).full, false, "a week later there is room");
  await clear(); await made(3, "failed"); assert.deepEqual(await customer.weekOf(d), { limit: 2, made: 0, tries: 3, full: false }); await made(1, "failed"); assert.equal((await customer.weekOf(d)).full, true, "four tries cost money, whatever came of them"); await clear();
});

test("only an operator opens a budget, only one is open, and one customer has films at a time", async () => {
  for (const actor of [OWNER, OTHER]) assert.match((await admin.rpc("creative_studio_set_budget", { p_actor: actor, p_cap_usd: 5, p_days: 7, p_reason: "because" })).error.message, /creative_studio_forbidden/);
  for (const role of ["anon", "authenticated"]) { await db.exec(`set role ${role}`); try { for (const sql of [`select creative_studio_set_budget('${OPERATOR}',5,7,'because')`, `select creative_studio_week('${OWNER}')`]) await assert.rejects(db.query(sql), /permission denied/); } finally { await db.exec("reset role"); } }
  await db.exec("set role service_role"); try { await assert.rejects(db.query("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values(5,'{customer}','the app itself',now()+interval '1 day')"), /permission denied/); } finally { await db.exec("reset role"); }
  for (const wrong of [{ usd: "0", days: "7" }, { usd: "51", days: "7" }, { usd: "5.5", days: "7" }, { usd: "", days: "7" }, { usd: "5", days: "36" }, { usd: "5", days: "" }, { usd: undefined, days: "7" }]) await assert.rejects(control.setBudget(admin, OPERATOR, { ...wrong, reason: "because" }), { code: "invalid" }, JSON.stringify(wrong));
  await assert.rejects(control.setBudget(admin, OPERATOR, { usd: "5", days: "7", reason: "" }), { code: "reason_needed" }); assert.equal((await q("select count(*)::int n from creative_lab_budgets"))[0].n, 0);
  await control.setBudget(admin, OPERATOR, { usd: "5", days: "7", reason: "first" }); await control.setBudget(admin, OPERATOR, { usd: "20", days: "35", reason: "second" }); assert.deepEqual(await q("select cap_usd::int cap, closed_at is null open, brief_keys from creative_lab_budgets order by created_at"), [{ cap: 5, open: false, brief_keys: ["customer"] }, { cap: 20, open: true, brief_keys: ["customer"] }]);
  await give(); await assert.rejects(give(OTHER), { code: "customers_full" }); await give(); await give(OWNER, false); await give(OTHER); assert.deepEqual((await control.loadControl(admin)).customers.map(({ name, active, filmsAWeek }) => [name, active, filmsAWeek]).sort(), [["Mine", false, 2], ["Somebody else", true, 2]]);
});

test("deleting an account takes its films and access with it, and what was spent stays known", async () => {
  await openUp(); const row = await whole(pilot()); await q("delete from auth.users where id=$1", [OWNER]);
  assert.deepEqual((await q("select (select count(*)::int from creative_studio_productions where id=$1) films,(select count(*)::int from creative_studio_access) given,(select count(*)::int from studio_footage) clips,(select count(*) > 0 from creative_studio_spend where production_id=$1) spent", [row.id]))[0], { films: 0, given: 0, clips: 0, spent: true });
});

test("0133: undo is complete, keeps who has films, and closes a budget it couldn't describe", async () => {
  const other = await createSupabaseLite(), one = async (sql) => (await other.db.query(sql)).rows[0], undo = readFileSync(new URL("../supabase/rollbacks/0133_creative_studio_pilot.sql", import.meta.url), "utf8");
  await other.db.exec(`insert into auth.users(id,email) values('${OWNER}','x@example.invalid'); insert into creative_studio_access(owner_user_id,active,reason) values('${OWNER}',true,'pilot'); insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values(20,'{customer}','an operator',now()+interval '28 days')`); await other.db.exec(readFileSync(new URL("../supabase/rollbacks/0134_creative_studio_posts.sql", import.meta.url), "utf8")); await other.db.exec(undo);
  assert.deepEqual(await one("select (select count(*)::int from pg_proc where proname in ('creative_studio_week','creative_studio_week_guard','creative_studio_set_budget')) functions,(select count(*)::int from information_schema.columns where column_name in ('films_a_week','most_customers')) columns,(select count(*)::int from creative_studio_access where active) given,(select count(*)::int from creative_lab_budgets where closed_at is null) open"), { functions: 0, columns: 0, given: 1, open: 0 });
  await assert.rejects(other.db.exec("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values(20,'{customer}','an operator',now()+interval '28 days')"), /creative_lab_budgets_short/); await other.db.close();
});
