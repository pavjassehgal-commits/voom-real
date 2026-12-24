import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { importApp } from "./helpers/rendered-surface.mjs";

const { TemporaryFailure, isTemporaryFailure } = await importApp("lib/voom/temporary-failure.ts");
const { YouTubeApiError } = await importApp("lib/youtube/client.ts"), { TikTokApiError } = await importApp("lib/tiktok/client.ts");
const { readAgain } = await importApp("lib/supabase/read-again.ts"), privacy = await importApp("lib/youtube/privacy.ts");
const NOW = Date.parse("2026-12-24T10:00:00Z");
/** Answers every read the same way; the real client reports a failure in `error`, it doesn't throw. */
const database = (answer) => { const q = new Proxy({}, { get: (_, k) => k === "then" ? (ok) => Promise.resolve(answer).then(ok) : k === "maybeSingle" ? async () => answer : () => q }); return { from: () => q, rpc: () => q }; };
const BROKEN = database({ data: null, error: { code: "PGRST303", message: "JWT expired" } }), EMPTY = database({ data: null, error: null });
const code = async (p) => p.then(() => null, (e) => e);

const CHANNELS = {
  instagram: { flow: "runPublishFlow", build: "buildPorts", missing: "instagram_not_connected", scopes: ["instagram_business_basic", "instagram_business_content_publish"], item: { mediaKind: "image", caption: "c", containerId: null, instagramMediaId: null } },
  tiktok: { flow: "runTikTokPublishFlow", build: "buildTikTokFlowPorts", missing: "tiktok_not_connected", scopes: ["user.info.basic", "video.publish", "video.upload"], item: { title: "t", privacyLevel: "SELF_ONLY", publishId: null, uploadUrl: null, status: "uploading", contentLength: null, bytesSent: 0 } },
  youtube: { flow: "runYouTubePublishFlow", build: "buildYouTubeFlowPorts", missing: "youtube_not_connected", scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"], item: { title: "t", description: "", categoryId: "22", privacyStatus: "private", madeForKids: false, videoId: null, sessionUrl: null, contentLength: null, bytesSent: 0 } },
};
async function publish(channel, ports, item = {}) {
  const { flow, scopes, item: base } = CHANNELS[channel], failures = [], provider = [];
  const forbidden = new Proxy({ loadDraft: async () => ({ status: "approved", content: "c", publishAt: new Date(NOW).toISOString() }), loadConnection: async () => ({ status: "connected", scopes, tokenExpiresAt: null }), now: () => NOW, sleep: async () => {}, markFailed: async (_, input) => { failures.push(input); }, ...ports },
    { get: (t, k) => k in t || typeof k !== "string" ? t[k] : /^(remaining|appAudited|timeline)/.test(k) ? undefined : async () => { provider.push(k); throw new Error(`unexpected ${k}`); } });
  const run = (await importApp(`lib/${channel}/publish-flow.ts`))[flow];
  const result = await run({ id: "q", ownerUserId: "o", draftId: "d", attempts: 1, lastAttemptAt: new Date(NOW).toISOString(), ...base, ...item }, forbidden);
  return { result, failures, provider };
}
const realPorts = async (channel, db) => (await importApp(`lib/${channel}/publish-worker.ts`))[CHANNELS[channel].build](db, {}, {}, {});

test("an unreadable connection keeps a scheduled post for another try; a missing one still stops it", async () => {
  for (const channel of Object.keys(CHANNELS)) {
    const { loadConnection } = await realPorts(channel, BROKEN);
    for (const ports of [{ loadConnection }, { loadCredentials: async () => { throw new TemporaryFailure("x"); } }]) {
      const { result, failures, provider } = await publish(channel, ports);
      assert.equal(result.outcome, "retrying", channel); assert.equal(failures.length, 1);
      assert.equal(failures[0].status, "scheduled"); assert.equal(failures[0].code, "connection_unavailable"); assert.ok(Date.parse(failures[0].retryAt) > NOW || Number(failures[0].retryAt) > NOW, channel);
      assert.match(failures[0].message, /could not check .* It will retry/); assert.deepEqual(provider, [], "nothing reached the provider");
    }
    const gone = await publish(channel, { loadConnection: (await realPorts(channel, EMPTY)).loadConnection });
    assert.equal(gone.failures[0].code, CHANNELS[channel].missing); assert.equal(gone.failures[0].status, "failed");
    const lost = await publish(channel, { loadCredentials: async () => { throw new Error("revoked"); } });
    assert.equal(lost.failures[0].code, CHANNELS[channel].missing);
  }
});

test("it doesn't retry for ever: the last try stops and says so", async () => {
  for (const channel of Object.keys(CHANNELS)) {
    const { failures } = await publish(channel, { loadConnection: async () => { throw new TemporaryFailure("x"); } }, { attempts: 5 });
    assert.equal(failures[0].status, "failed"); assert.match(failures[0].message, /tried 5 times and has stopped/); assert.equal(failures[0].retryAt, null);
  }
});

test("a post already with the provider is left exactly as it is, never failed or sent again", async () => {
  for (const [channel, item] of [["youtube", { videoId: "dQw4w9WgXcQ", status: "provider_processing" }], ["tiktok", { publishId: "7364580667079849990", status: "provider_processing", contentLength: 10, bytesSent: 10 }]]) {
    const { result, failures, provider } = await publish(channel, { loadCredentials: async () => { throw new TemporaryFailure("x"); } }, item);
    assert.deepEqual([result.outcome, result.code], ["retrying", "evidence_read_failed"]); assert.deepEqual(failures, []); assert.deepEqual(provider, []);
  }
});

test("saved sign-ins: unreadable is temporary, absent is not", async () => {
  for (const [file, name] of [["instagram", "getInstagramServerCredentials"], ["tiktok", "getTikTokServerCredentials"], ["youtube", "getYouTubeServerCredentials"]]) {
    const read = (await importApp(`lib/${file}/data.ts`))[name];
    assert.equal(isTemporaryFailure(await code(read(BROKEN, "o", {}, {}))), true, file);
    const absent = await code(read(EMPTY, "o", {}, {})); assert.ok(absent instanceof Error); assert.equal(isTemporaryFailure(absent), false, file);
  }
  assert.equal(isTemporaryFailure(new TikTokApiError("server", "token_refresh")), true); assert.equal(isTemporaryFailure(new YouTubeApiError("auth", "token_refresh")), false); assert.equal(isTemporaryFailure(null), false);
});

test("an unreadable YouTube permission still blocks the call, but is never taken as the owner withdrawing it", async () => {
  const unread = await code(privacy.assertYouTubeGrant(BROKEN, "o"));
  assert.equal(unread.kind, "network"); assert.equal(privacy.confirmedYouTubeAuthorizationLoss(unread), false);
  const withdrawn = await code(privacy.assertYouTubeGrant(database({ data: { blocked: true, status: "connected" }, error: null }), "o"));
  assert.equal(withdrawn.kind, "auth"); assert.equal(privacy.confirmedYouTubeAuthorizationLoss(withdrawn), true);
});

const { resolveAudienceChannelEligibility } = await importApp("lib/contacts/server-data.ts");
test("nobody is emailed while the opt-out list can't be read, and every address in a long list is checked", async () => {
  const people = Array.from({ length: 730 }, (_, i) => ({ id: `c${i}`, email: `p${i}@example.com`, email_status: "subscribed" })), optedOut = "p729@example.com", asked = [];
  const db = (failure) => ({ from: (table) => { let list = null; const q = { select: () => q, eq: () => q, not: () => q, order: () => q, range: () => q, in: (_, v) => { list = v; asked.push(...v); return q; }, single: async () => ({ data: { id: "a", type: "all_email_subscribers" }, error: null }), maybeSingle: async () => ({ data: { id: "a", type: "all_email_subscribers" }, error: null }),
    then: (ok) => Promise.resolve(table === "contacts" ? { data: people, error: null } : failure ? { data: null, error: failure } : { data: list.filter((e) => e === optedOut).map((email) => ({ email })), error: null }).then(ok) }; return q; } });
  const good = await resolveAudienceChannelEligibility(db(null), "o", "a", "email");
  assert.equal(good.data.eligibleCount, 729); assert.ok(!good.data.eligible.some((e) => e.destination === optedOut)); assert.equal(new Set(asked).size, 730);
  assert.equal((await resolveAudienceChannelEligibility(db({ code: "57014", message: "timeout" }), "o", "a", "email")).ok, false);
  assert.equal((await resolveAudienceChannelEligibility(db({ code: "42P01", message: "missing" }), "o", "a", "email")).data.eligibleCount, 730, "a database without the list keeps working");
  const route = readFileSync(new URL("../app/api/voom/campaigns/[id]/delivery/route.ts", import.meta.url), "utf8");
  assert.match(route, /error: suppressionError \} = await db\.from\("voom_email_suppressions"\)[\s\S]{0,200}if \(suppressionError\) \{\s*return Response\.json\([^\n]+status: 503/);
});

test("an existing customer is never sent back to setup because their business couldn't be read", async () => {
  const js = ts.transpileModule(readFileSync(new URL("../lib/voom/server-data.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const load = (answers) => { const exports = {}; let reads = 0; const table = { select: () => table, eq: () => table, maybeSingle: async () => answers[Math.min(reads++, answers.length - 1)] };
    vm.runInNewContext(js, { exports, Error, require: (n) => n === "react" ? { cache: (f) => f } : n.endsWith("read-again") ? { readAgain } : n.endsWith("supabase/server") ? { createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "u" } }, error: null }) }, from: () => table }) } : { createAdminClient: () => ({}), loadStarterCreditState: async () => ({ eligible: false }) } });
    return { read: exports.getBusinessRecord, count: () => reads }; };
  const bad = { data: null, error: { message: "timeout" } }, business = { data: { id: "b", plan: "pro" }, error: null };
  const down = load([bad]); await assert.rejects(down.read(), /business_unavailable/); assert.equal(down.count(), 2);
  assert.equal((await load([bad, business]).read()).id, "b"); assert.equal(await load([{ data: null, error: null }]).read(), null, "a new customer still goes to setup");
  assert.match(readFileSync(new URL("../app/error.tsx", import.meta.url), "utf8"), /"use client";[\s\S]*export \{ default \} from "\.\/app\/error"/);
});

test("a plan that can't be read is never shown as no plan", async () => {
  const { readActivePlanRow } = await importApp("lib/voom/workflow/read.ts");
  await assert.rejects(readActivePlanRow(BROKEN, "o"), /active_plan_unavailable/); assert.deepEqual(await readActivePlanRow(EMPTY, "o"), { data: null });
  const source = readFileSync(new URL("../lib/voom/workflow/read.ts", import.meta.url), "utf8"); assert.match(source, /readAgain\(\(\) => admin\.from\("mara_drafts"\)[\s\S]{0,600}"plan_posts_unavailable"\)/);
  let tries = 0; assert.equal((await readAgain(async () => (++tries === 1 ? { error: { message: "x" }, data: null } : { error: null, data: 7 }), "f")).data, 7); assert.equal(tries, 2);
});
