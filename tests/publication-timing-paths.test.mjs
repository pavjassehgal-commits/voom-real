/** Every way words are written, moved or filmed meets the same date check. Simulated AI only. */
import "./helpers/fixed-clock.mjs?at=2026-12-20T08:00:00Z";
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, before } from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";
import * as doubles from "./helpers/generate-route-doubles.mjs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { pgrest } from "./helpers/pgrest-lite.mjs";

const url = new URL("./helpers/generate-route-doubles.mjs", import.meta.url).href;
const io = new Set(["@/lib/ai", "@/lib/media", "@/lib/media/media-inspect", "@/lib/media/image-overlay", "@/lib/voom/server-data", "@/lib/post/server-data", "@/lib/mara/video-service", "@/lib/mara/media-spend", "@/lib/rate-limit", "@/utils/supabase/admin"]);
const publicationUrl = "data:text/javascript," + encodeURIComponent("export async function loadPublicationContext(_a,_o,input){return input.publishAt?{scheduledFor:{date:'2027-01-05',weekday:'Tuesday',localTime:'4:00 PM',partOfDay:'afternoon',timezone:'Asia/Dubai'},seasonalCalendar:{upcoming:[],alreadyPassed:[]}}:null}");
registerHooks({ resolve(name, ctx, next) {
  if (decodeURIComponent(ctx.parentURL ?? "").endsWith("/app/api/posts/[id]/generate/route.ts")) {
    if (io.has(name)) return { url, shortCircuit: true };
    if (name === "@/lib/voom/publication-server") return { url: publicationUrl, shortCircuit: true };
  }
  return next(name, ctx);
} });
const { loadWorkflowSnapshot } = await import("../lib/voom/workflow/read.ts");
const { actOnPlanWords } = await import("../lib/voom/workflow/words-service.ts");
const { buildVideoGenerationPorts } = await import("../lib/mara/video-ports.ts");

const OWNER = "aaaaaaaa-0000-4000-8000-000000000101";
let db, admin, id;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
before(async () => {
  ({ db } = await createSupabaseLite()); admin = pgrest(db);
  await q("insert into auth.users(id) values($1)", [OWNER]);
  await q("insert into businesses(owner_user_id,plan,automation_level,brand_name,brand_description,main_goal,timezone) values($1,'free','assisted','Sofa','A café in London','More visits','Europe/London')", [OWNER]);
  const [{ id: conversation }] = await q("insert into mara_conversations(owner_user_id) values($1) returning id", [OWNER]);
  const [{ id: plan }] = await q("insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until) select $1,id,'g','s','daily','2026-12-20','2026-12-27' from businesses where owner_user_id=$1 returning id", [OWNER]);
  [{ id }] = await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,source_plan_id,source_plan_item_key,social_channel,social_format,content_meta) values($1,$2,'instagram_post','Instagram Post','Boxing Day sofa','Join us this Boxing Day.','2026-12-26T12:00:00Z',$3,'2026-12-26|instagram_post','instagram','post','{}') returning id", [OWNER, conversation, plan]);
});
after(() => db?.close());
const notes = async () => (await loadWorkflowSnapshot(admin, OWNER)).items.find((item) => item.draftId === id)?.timingNotes ?? [];

test("moving a saved post raises the doubt, moving it back clears it, and nothing is rewritten", async () => {
  assert.deepEqual(await notes(), []);
  await q("update mara_drafts set proposed_publish_at='2027-01-04T12:00:00Z' where id=$1", [id]);
  assert.match((await notes()).join(), /Boxing Day is over by 2027-01-04/);
  const [row] = await q("select status,content,approved_content_version from mara_drafts where id=$1", [id]); assert.deepEqual(row, { status: "draft", content: "Join us this Boxing Day.", approved_content_version: null });
  await q("update marketing_plans set source_summary=$1::jsonb where owner_user_id=$2", [JSON.stringify({ weeklyNotes: { "2026-12-28": "Our Boxing Day menu stays on all week" } }), OWNER]);
  assert.deepEqual(await notes(), [], "the owner asked for it in the weekly note");
  await q("update marketing_plans set source_summary='{}'::jsonb where owner_user_id=$1", [OWNER]);
  await q("update mara_drafts set proposed_publish_at='2026-12-26T12:00:00Z' where id=$1", [id]); assert.deepEqual(await notes(), []);
});

test("a suggested change says when it does not suit the date", async () => {
  const brand = { brandName: "Sofa", brandDescription: "A café in London", industry: null, mainGoal: null, targetCustomer: null, brandKit: null };
  const version = Number((await q("select content_version v from mara_drafts where id=$1", [id]))[0].v);
  const ask = (caption, instruction = "Make it warmer") => actOnPlanWords(admin, OWNER, id, { action: "suggest", version, instruction }, { brand: async () => brand, provider: { structured: async (request) => request.parse({ title: "New", caption, mediaBrief: "" }) } });
  assert.doesNotMatch((await ask("Come and sit.")).message, /Check the date/); assert.match((await ask("Happy Valentine's Day!")).message, /Check the date first: .*Valentine/);
  assert.doesNotMatch((await ask("Happy Valentine's Day!", "Make it a Valentine's Day post")).message, /Check the date/);
});

const route = await importApp("app/api/posts/[id]/generate/route.ts");
const generate = () => route.POST(new Request(`http://voom.test/api/posts/${doubles.POST_ID}/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), { params: Promise.resolve({ id: doubles.POST_ID }) });
const copy = (caption, hashtags = ["#voom"]) => ({ concept: "Fresh", caption, cta: "Shop now", hashtags, visualPrompt: "a product on a wooden table" });
test("a picture is never paid for from words that are untrue on the day", async () => {
  const at = { scheduledAt: "2027-01-05T12:00:00Z" };
  doubles.reset({ plan: "pro", postOverrides: at, answer: (n) => copy(n === 1 ? "Join us this Boxing Day." : "Come and sit.", ["#voom", "#BoxingDay"]) });
  assert.equal((await generate()).status, 200); assert.equal(doubles.state.aiCalls, 2); assert.equal(doubles.state.imageCalls, 1);
  assert.match(doubles.draftCopyWrites()[0].patch.content, /Come and sit/); assert.doesNotMatch(doubles.draftCopyWrites()[0].patch.content, /Boxing/);
  doubles.reset({ plan: "pro", postOverrides: at, answer: () => copy("Join us this Boxing Day.") });
  assert.equal((await generate()).status, 502); assert.equal(doubles.state.imageCalls, 0); assert.equal(doubles.draftCopyWrites().length, 0);
  assert.ok(doubles.state.rpcCalls.some((call) => /release|refund/.test(JSON.stringify(call))), "the credits go back");
  doubles.reset({ plan: "pro", answer: () => copy("Join us this Boxing Day.") });
  assert.equal((await generate()).status, 200, "no date chosen yet: nothing to compare with"); assert.equal(doubles.state.aiCalls, 1);
});

test("a video plan may not add another day's words, but the owner's own post is theirs", async () => {
  await q("update mara_drafts set proposed_publish_at='2027-01-04T12:00:00Z' where id=$1", [id]);
  const unused = new Proxy({}, { get: (_t, key) => { throw new Error(`must not be used: ${String(key)}`); } });
  const plan = (cta, concept = "A quiet sofa") => buildVideoGenerationPorts({ admin, provider: unused, imageProvider: unused, plan: null,
    brand: { name: "Sofa", description: "A café in London", industry: "Café", mainGoal: "More visits", targetCustomer: "Neighbours", brandPersonality: "Warm" },
    aiProvider: { structured: async (request) => request.parse({ concept: "Sofa", visualObjective: "Make the sofa feel like an invitation", visualPrompt: "A quiet café corner with one long green sofa and a sleeping cat in warm window light", motionDirection: "Slow push in towards the cat as it opens one eye", durationSeconds: 6, overlayCopy: { hook: "One seat left", message: "Come and sit", value: "Quiet corner", cta: "Visit us" }, cta }) },
  }).planMedia({ ownerId: OWNER, draftId: id, generationId: null, concept, script: "", brief: "", contentType: "reel", hasSourceImage: false });
  const outcome = (run) => run.then(() => "ok", (reason) => reason.message);
  const good = await outcome(plan("Visit us")); assert.equal(good, "ok");
  assert.equal(await outcome(plan("Join us on Boxing Day")), "mistimed_content"); assert.equal(await outcome(plan("Join us on Boxing Day", "Boxing Day sofa")), "ok");
});
