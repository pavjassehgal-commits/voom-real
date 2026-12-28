import "./helpers/fixed-clock.mjs?at=2026-12-28T12:00:00Z";
import "./helpers/server-only-shim.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const { loadPerformanceModel } = await import("../lib/performance/data.ts");
// The client uses TypeScript parameter properties, which Node cannot strip, so the real file is transpiled first.
async function loadInstagramClient() {
  const source = await readFile(new URL("../lib/instagram/client.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import "server-only";\n/m, "")
    .replace(/from "\.\/(scopes|granted-scopes)"/g, (_, name) => `from "${new URL(`../lib/instagram/${name}.ts`, import.meta.url).href}"`);
  const dir = await mkdtemp(join(tmpdir(), "voom-stats-client-"));
  try {
    await writeFile(join(dir, "client.mjs"), js);
    return await import(pathToFileURL(join(dir, "client.mjs")).href);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const { InstagramClient } = await loadInstagramClient();
const { INSIGHTS_METRICS_BY_KIND } = await import("../lib/instagram/metrics.ts");
const { trendRejectionCode, recordTrendRejection } = await import("../lib/voom/workflow/trend-rejection.ts");
const { generateWorkflowPlannedContent, buildWorkflowPorts } = await import("../lib/voom/workflow/service.ts");

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-28T12:00:00Z");
const REAL = { reach: 7, views: 9, replies: 0, shares: 0, total_interactions: 0 };

/** A small in-memory table store with the query verbs the read model uses. */
function memory(tables) {
  const from = (table) => {
    const filters = []; let sort = null; let cap = Infinity; let patch = null;
    const q = {
      select: () => q, update: (value) => { patch = value; return q; },
      eq: (c, v) => (filters.push((r) => r[c] === v), q),
      is: (c, v) => (filters.push((r) => (r[c] ?? null) === v), q),
      in: (c, v) => (filters.push((r) => v.includes(r[c])), q),
      not: (c) => (filters.push((r) => r[c] != null), q),
      gte: (c, v) => (filters.push((r) => Date.parse(r[c]) >= Date.parse(v)), q),
      order: (c, o) => (sort = [c, o?.ascending === false ? -1 : 1], q),
      limit: (n) => (cap = n, q),
      rows() {
        let rows = (tables[table] ??= []).filter((r) => filters.every((f) => f(r)));
        if (sort) rows = [...rows].sort((a, b) => (Date.parse(a[sort[0]]) - Date.parse(b[sort[0]])) * sort[1]);
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        return rows.slice(0, cap);
      },
      maybeSingle: async () => ({ data: q.rows()[0] ?? null, error: null }),
      then: (ok, bad) => Promise.resolve({ data: q.rows(), error: null }).then(ok, bad),
    };
    return q;
  };
  return { from, tables };
}
const snapshot = (id, type, at, metrics, published = "2026-12-25T09:00:00Z") => ({
  owner_user_id: OWNER, instagram_media_id: id, draft_id: null, content_type: type, published_at: published, collected_at: at, metrics, metric_sources: {},
});

test("a reel is read with one accepted request, because the retired metric is no longer named", async () => {
  const original = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url) => {
    const names = decodeURIComponent(new URL(String(url)).searchParams.get("metric") ?? "").split(",");
    seen.push(names);
    if (names.includes("plays")) return new Response(JSON.stringify({ error: { code: 100, message: "(#100) metric" } }), { status: 400 });
    return new Response(JSON.stringify({ data: names.map((name) => ({ name, values: [{ value: 1 }] })) }), { status: 200 });
  };
  try {
    const client = new InstagramClient({ appId: "a", appSecret: "s", graphVersion: "v22.0", redirectUri: "https://example.invalid", encryptionKey: Buffer.alloc(32), legacyEncryptionKeys: [] });
    const read = await client.getMediaInsights({ accessToken: "t", mediaId: "1", metrics: INSIGHTS_METRICS_BY_KIND.reel });
    assert.equal(seen.length, 1);
    assert.equal(read.entries.length, 7);
    assert.deepEqual(read.unavailable, []);
    // The same provider with the old list shows what the change removes.
    seen.length = 0;
    await client.getMediaInsights({ accessToken: "t", mediaId: "1", metrics: ["plays", ...INSIGHTS_METRICS_BY_KIND.reel] });
    assert.equal(seen.length, 9);
  } finally { globalThis.fetch = original; }
});

test("a Story keeps its last real statistics even behind newer zero snapshots", async () => {
  const later = Array.from({ length: 6 }, (_, i) => snapshot("story", "story", `2026-12-2${7 + Math.floor(i / 4)}T0${i % 4}:00:00Z`, { likes: 0, comments: 0 }));
  const db = memory({ instagram_performance_snapshots: [
    snapshot("story", "story", "2026-12-25T12:00:00Z", { ...REAL, reach: 0, views: 4 }),
    snapshot("story", "story", "2026-12-26T06:00:00Z", REAL), ...later,
    snapshot("post", "post", "2026-12-28T06:00:00Z", { likes: 3 }),
  ] });
  const { measurements } = await loadPerformanceModel(db, OWNER, { now: NOW });
  const story = measurements.find((m) => m.instagramMediaId === "story");
  assert.deepEqual(story.metrics, REAL);
  assert.equal(story.collectedAt, "2026-12-26T06:00:00Z", "the age of the numbers stays honest");
  assert.deepEqual(measurements.find((m) => m.instagramMediaId === "post").metrics, { likes: 3 }, "posts still use their newest snapshot");
});

test("a busy account's newer post snapshots cannot push a Story's real numbers out of the read", async () => {
  const busy = Array.from({ length: 700 }, (_, i) => snapshot(`p${i % 14}`, "post", new Date(Date.UTC(2026, 11, 27) + i * 60_000).toISOString(), { reach: 5 }));
  const db = memory({ instagram_performance_snapshots: [snapshot("story", "story", "2026-12-26T06:00:00Z", REAL), ...busy] });
  const { measurements } = await loadPerformanceModel(db, OWNER, { now: NOW });
  assert.deepEqual(measurements.find((m) => m.instagramMediaId === "story")?.metrics, REAL);
});

test("a Story that never had real statistics is counted as unmeasured, never shown as zero", async () => {
  const db = memory({
    instagram_performance_snapshots: [snapshot("story", "story", "2026-12-27T06:00:00Z", { likes: 0, comments: 0 })],
    instagram_publish_queue: [{ owner_user_id: OWNER, status: "published", instagram_media_id: "story", published_at: "2026-12-25T09:00:00Z" }],
  });
  const model = await loadPerformanceModel(db, OWNER, { now: NOW });
  assert.equal(model.measurements.length, 0);
  assert.equal(model.publishedWithoutMetrics, 1);
});

const TOPIC = "Secret Film (2026 film)";
const trend = { topic: TOPIC, market: { country: "ZZ", language: "en" }, eventWindow: null, facts: [{ statement: "A listed film.", sources: ["Wikidata"] }], observedAt: "2026-12-28T00:00:00Z", confidence: "medium", caveats: [] };
const slot = { date: "2026-12-30", slotKey: "2026-12-30|instagram_post", channel: "instagram", format: "post", contentType: "post", publishAt: "2026-12-30T12:00:00Z" };
const good = { concept: "A useful idea", hook: "", caption: "A practical update", cta: "", hashtags: [], description: "", script: [], visualBrief: "A clean image" };

test("the stored reason holds only fixed words, whatever the draft contained", () => {
  const code = trendRejectionCode({ topicNamed: false, topic: TOPIC, findings: [
    { kind: "unsupported_number", field: "caption", text: "+971 50 123 4567" }, { kind: "unsupported_number", field: "caption", text: "9" },
    { kind: "link", field: "cta", text: "private.example.com" }, { kind: "Private Name", field: "their words" },
  ] });
  assert.equal(code, "trend_rejected:topic_not_named_bracketed_title,unsupported_number@caption,link@cta,other@other");
  assert.equal(trendRejectionCode({ topicNamed: true, topic: "Christmas", findings: [{ kind: "price_or_discount", field: "caption" }] }), "trend_rejected:price_or_discount@caption");
});

test("a rejected trend draft still becomes one normal idea, and only its own paid call gets the reason", async () => {
  process.env.VOOM_TREND_CONTEXT_ENABLED = "true";
  try {
    const tables = { mara_conversations: [{ id: "c", owner_user_id: OWNER, title: "Voom marketing workflow" }], businesses: [{ id: "b", owner_user_id: OWNER, automation_plan_channel_opt_outs: [] }], ai_usage_operations: [], ai_provider_attempts: [] };
    const requests = [];
    const provider = { async structured(request) {
      const id = `op-${requests.length + 1}`; requests.push(request);
      tables.ai_usage_operations.push({ id, owner_user_id: OWNER, operation_key: request.usage.operationKey.slice(0, 160) });
      tables.ai_provider_attempts.push({ operation_id: id, owner_user_id: OWNER, status: "succeeded", error_code: null, estimated_cost_usd: 0.001 });
      return request.parse(JSON.parse(request.messages[1].content).trendOpportunity ? { ...good, caption: "Call 0501234567 at private.example.com" } : good);
    } };
    const ports = await buildWorkflowPorts(memory(tables), { ownerId: OWNER, businessId: "b", business: { brand_name: "Private Brand" }, timeZone: "UTC", cadence: "weekly", goal: "g", now: NOW, mode: "assisted", trigger: "replenish", requestedStage: "planning_only",
      planningDeps: { provider, performanceContext: async () => null, trendContext: async () => null, trendIdeas: async () => [trend] } });
    const content = await ports.generateContent(slot);
    assert.equal(content.caption, good.caption);
    assert.deepEqual(content.ideaBasis, { kind: "evergreen" });
    assert.equal(requests.length, 2, "validation and the single replacement are unchanged");
    const [rejected, kept] = tables.ai_provider_attempts;
    assert.equal(rejected.error_code, "trend_rejected:topic_not_named_bracketed_title,unsupported_number@caption,link@caption");
    assert.deepEqual([rejected.status, rejected.estimated_cost_usd, kept.error_code], ["succeeded", 0.001, null]);
    assert.doesNotMatch(JSON.stringify(rejected), /Secret|Private|050|example/);
  } finally { delete process.env.VOOM_TREND_CONTEXT_ENABLED; }
});

test("validation is unchanged: naming the topic within the evidence passes, and either failure alone rejects", async () => {
  const run = (answer) => generateWorkflowPlannedContent({ business: { brand_name: "B" }, goal: "g", cadence: "weekly", timeZone: "UTC", slot, plannedConcepts: [], trendOpportunity: trend,
    provider: { structured: async (request) => request.parse({ ...good, ...answer }) } });
  assert.equal((await run({ caption: "Ideas for Secret Film (2026 film) night" })).visualBrief, good.visualBrief);
  await assert.rejects(run({ caption: "A generic film night" }), { reasonCode: "trend_rejected:topic_not_named_bracketed_title" });
  await assert.rejects(run({ caption: "Secret Film (2026 film), 9 seats" }), { reasonCode: "trend_rejected:unsupported_number@caption" });
});

test("a reason that cannot be saved never affects planning, and logs no private text", async (t) => {
  const lines = []; t.mock.method(console, "error", (...args) => lines.push(args.join(" ")));
  await recordTrendRejection({ from() { throw new Error("private detail"); } }, { ownerId: OWNER, operationKey: "k", code: "trend_rejected:link@cta" });
  assert.deepEqual(lines, ["[trend-rejection] reason not saved trend_rejected:link@cta"]);
});
