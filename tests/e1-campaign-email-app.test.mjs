/**
 * E1 campaign-email safety — application behaviour (offline).
 *
 * Real modules, no network: every unexpected `fetch` throws. Covers the
 * exact-byte provider transport, conservative outcome classification, the
 * Resend tag shape, the canonical approval render (one placeholder, no
 * personalization, deterministic render hash) and the removal of the legacy
 * campaign dispatch / approval paths.
 */

import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const OWNER = "11111111-1111-4111-8111-111111111111";

const ENV = {
  EMAIL_PROVIDER_API_KEY: "re_test_placeholder",
  EMAIL_FROM_ADDRESS: "hello@voommanaged.example",
  EMAIL_FROM_NAME: "Voom",
  EMAIL_WEBHOOK_SECRET: "whsec_test",
  EMAIL_UNSUBSCRIBE_SECRET: "e1_test_secret",
  NEXT_PUBLIC_SITE_URL: "https://app.voom.example",
};
const saved = {};
test.before(() => {
  globalThis.fetch = async () => { throw new Error("network call attempted"); };
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
});
test.after(() => {
  delete globalThis.fetch;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const envelope = await import("../lib/email/providers/resend-envelope.ts");
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

function fakeFetch(status, body) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  fn.calls = calls;
  return fn;
}

// ─── Exact-byte transport ───────────────────────────────────────────────────

test("transport sends the stored UTF-8 bytes verbatim with the envelope key", async () => {
  const requestBody = '{"from":"Café <hi@x.test>","html":"<p>Ünïcødé ✓</p>","to":["a@b.test"]}';
  const f = fakeFetch(200, { id: "em_123" });
  const r = await envelope.sendCampaignEnvelope(
    { requestBody, requestSha256: sha(requestBody), idempotencyKey: "voom-env-abc", secondsRemaining: 60 },
    { fetch: f, apiKey: "k", apiBaseUrl: "https://api.resend.test" },
  );
  assert.deepEqual(r, { outcome: "accepted", providerEmailId: "em_123", httpStatus: 200, errorCode: null });
  assert.equal(f.calls.length, 1);
  const { init, url } = f.calls[0];
  assert.equal(url, "https://api.resend.test/emails");
  assert.ok(Buffer.isBuffer(init.body), "body is raw bytes, never a re-serialised string");
  assert.equal(Buffer.compare(init.body, Buffer.from(requestBody, "utf8")), 0);
  assert.equal(init.headers["Idempotency-Key"], "voom-env-abc");
});

test("a hash mismatch or a closed transport window never reaches the provider", async () => {
  const f = fakeFetch(200, { id: "em_1" });
  const bad = await envelope.sendCampaignEnvelope({ requestBody: "{}", requestSha256: "0".repeat(64), idempotencyKey: "k-1234567890123456", secondsRemaining: 60 }, { fetch: f, apiKey: "k" });
  assert.deepEqual(bad, { outcome: "not_sent", reason: "envelope_hash_mismatch" });
  const closed = await envelope.sendCampaignEnvelope({ requestBody: "{}", requestSha256: sha("{}"), idempotencyKey: "k-1234567890123456", secondsRemaining: 5 }, { fetch: f, apiKey: "k" });
  assert.deepEqual(closed, { outcome: "not_sent", reason: "transport_window_closed" });
  assert.equal(f.calls.length, 0);
});

test("outcome classification is conservative (only documented refusals are provider_refused)", async () => {
  const cases = [
    [200, { id: "em_9" }, "accepted", null],
    [200, {}, "unknown", "accepted_without_id"],
    [409, { name: "invalid_idempotent_request" }, "unknown", "idempotency_payload_mismatch"],
    [409, { name: "concurrent_idempotent_requests" }, "unknown", "idempotency_in_progress"],
    [429, { name: "rate_limit_exceeded" }, "unknown", "HTTP_429:rate_limit_exceeded"],
    [500, { name: "application_error" }, "unknown", "HTTP_500:application_error"],
    [503, undefined, "unknown", "HTTP_503"],
    [403, { name: "validation_error" }, "provider_refused", "HTTP_403:validation_error"],
    [422, { name: "missing_required_field" }, "provider_refused", "HTTP_422:missing_required_field"],
    [400, { name: "invalid_idempotency_key" }, "unknown", "HTTP_400:invalid_idempotency_key"],
  ];
  for (const [status, body, outcome, code] of cases) {
    const r = await envelope.sendCampaignEnvelope({ requestBody: "{}", requestSha256: sha("{}"), idempotencyKey: "k-1234567890123456", secondsRemaining: 60 }, { fetch: fakeFetch(status, body), apiKey: "k" });
    assert.equal(r.outcome, outcome, `${status} ${JSON.stringify(body)}`);
    if (code) assert.equal(r.errorCode, code);
  }
  const net = await envelope.sendCampaignEnvelope({ requestBody: "{}", requestSha256: sha("{}"), idempotencyKey: "k-1234567890123456", secondsRemaining: 60 }, { fetch: async () => { throw new Error("socket hang up"); }, apiKey: "k" });
  assert.deepEqual([net.outcome, net.errorCode], ["unknown", "network_or_timeout"]);
});

test("webhook envelope tags are read from Resend's object map (and the {name,value} form)", () => {
  const id = "8a94caa0-5b34-4b53-a258-603edb9104db";
  assert.equal(envelope.envelopeTagFromWebhook({ data: { tags: { voom_envelope_id: id, voom_campaign_id: "x" } } }), id);
  assert.equal(envelope.envelopeTagFromWebhook({ data: { tags: [{ name: "voom_envelope_id", value: id }] } }), id);
  assert.equal(envelope.envelopeTagFromWebhook({ data: { tags: { voom_envelope_id: "not-a-uuid'; drop" } } }), null);
  assert.equal(envelope.envelopeTagFromWebhook({ data: {} }), null);
});

// ─── Canonical approval render ──────────────────────────────────────────────

function fakeAdmin(tables) {
  return {
    from(table) {
      const filters = [];
      const q = {
        select() { return q; },
        eq(c, v) { filters.push([c, v]); return q; },
        order() { return q; },
        limit() { return q; },
        rows() { return (tables[table] ?? []).filter((r) => filters.every(([c, v]) => String(r[c]) === String(v))); },
        async maybeSingle() { return { data: q.rows()[0] ?? null, error: null }; },
        then(resolve, reject) { return Promise.resolve({ data: q.rows(), error: null }).then(resolve, reject); },
      };
      return q;
    },
    rpc() { throw new Error("no rpc expected"); },
  };
}

const tables = {
  businesses: [{ id: "biz", owner_user_id: OWNER, brand_name: "Synra Cafe", brand_description: "", industry: "food", brand_personality: ["warm"] }],
  voom_email_brands: [{ id: "b", owner_user_id: OWNER, business_id: "biz", logo_asset_id: null, primary_color: "#112233", secondary_color: null, website: "https://synra.example", footer_line: null }],
  voom_email_assets: [],
  voom_email_identities: [],
};

test("approval render: exactly one placeholder, no personalization, deterministic hash", async () => {
  const dispatch = await import("../lib/email/branded/dispatch.ts");
  const e1 = await import("../lib/voom/campaign-email-e1.ts");
  const admin = fakeAdmin(tables);
  const input = { admin, ownerId: OWNER, subject: "Hello {firstName}", previewText: "Pre", body: "Hi {firstName}, new menu.", cta: "Learn more", ctaUrl: "https://synra.example/menu", campaignObjective: "announce", campaignName: "Menu" };
  const deps = { providerDomains: new Map(), siteUrl: ENV.NEXT_PUBLIC_SITE_URL };
  const a = await dispatch.renderCampaignApprovalTemplate(input, deps);
  const b = await dispatch.renderCampaignApprovalTemplate(input, deps);
  assert.equal(a.ok, true, a.message);
  const t = a.template;
  const count = (s) => s.split(dispatch.CAMPAIGN_UNSUBSCRIBE_PLACEHOLDER).length - 1;
  assert.equal(count(t.htmlTemplate), 1);
  assert.equal(count(t.textTemplate), 1);
  assert.equal(t.unsubscribeBase, "https://app.voom.example/unsubscribe?token=");
  assert.ok(!/\{firstName\}|Ada/.test(t.htmlTemplate + t.textTemplate), "no raw token and no sample name");
  assert.match(t.fromHeader, /<hello@voommanaged\.example>/);
  assert.equal(e1.renderSha256(t), e1.renderSha256(b.template));
  // A branding change changes the reviewed render hash.
  const changed = await dispatch.renderCampaignApprovalTemplate(input, deps);
  tables.voom_email_brands[0].primary_color = "#445566";
  const recolored = await dispatch.renderCampaignApprovalTemplate(input, deps);
  assert.notEqual(e1.renderSha256(changed.template), e1.renderSha256(recolored.template));
});

test("signed unsubscribe link = base + token, verifiable and bound to owner+email", async () => {
  const unsub = await import("../lib/email/branded/unsubscribe.ts");
  const token = unsub.mintUnsubscribeToken(OWNER, "Guest@Example.com");
  const viaHelper = unsub.unsubscribeUrl(ENV.NEXT_PUBLIC_SITE_URL, token);
  assert.equal(viaHelper, `https://app.voom.example/unsubscribe?token=${token}`);
  const check = unsub.verifyUnsubscribeToken(token);
  assert.deepEqual(check, { ok: true, ownerId: OWNER, email: "guest@example.com" });
  assert.equal(Buffer.from(token.split(".")[0], "base64url").toString("utf8"), `v1:${OWNER}:guest@example.com`);
});

// ─── Legacy paths removed / fail closed in the application ─────────────────

test("no legacy campaign dispatch or unversioned approval path remains in the app", async () => {
  const [delivery, route, deliveryRoute, internal, server, actionRoute] = await Promise.all([
    read("lib/voom/campaign-delivery.ts"),
    read("app/api/voom/campaigns/[id]/route.ts"),
    read("app/api/voom/campaigns/[id]/delivery/route.ts"),
    read("lib/mara/internal-data.ts"),
    read("lib/campaign/server.ts"),
    read("app/api/voom/campaigns/[id]/actions/[actionId]/route.ts"),
  ]);
  assert.doesNotMatch(delivery, /export async function sendEmailCampaign|createCampaignSendAttemptKey|dispatchBrandedEmail/);
  assert.doesNotMatch(deliveryRoute, /claim_campaign_send"|record_campaign_send_provider_result|sendEmailCampaign/);
  assert.match(deliveryRoute, /sendCampaignEmailToRecipient/);
  assert.doesNotMatch(route, /approveCampaign|tryAdminCampaignApproval|set_voom_campaign_approval/);
  assert.match(route, /approveReviewedCampaignEmail/);
  assert.doesNotMatch(internal, /from\("voom_campaigns"\)\.(insert|update|upsert|delete)/);
  assert.doesNotMatch(internal, /export async function approveCampaign/);
  assert.match(server, /action\.autopilotSafe && action\.channel !== "email"/);
  assert.match(server, /safe && input\.channel !== "email"/);
  // P2-2: email edits do not force a review reset in the app; the database
  // decides (material change → invalidate; planned time → keep). Behaviour is
  // proven on real PostgreSQL in tests/e1-pg/e1-remediation.pg.test.mjs.
  assert.doesNotMatch(server, /writeActionContent\(admin, ownerId, action, patch, null, isEmail\)/);
  assert.match(actionRoute, /reviewed: reviewedToken\.optional\(\)/);
});

test("E1 orchestration never retries an ambiguous send or mints a second key", async () => {
  const src = await read("lib/voom/campaign-email-e1.ts");
  // Initial transport and owner Resolve are the only transport entry points.
  assert.equal((src.match(/sendCampaignEnvelope\(/g) ?? []).length, 1);
  assert.doesNotMatch(src, /randomUUID|idempotencyKey:\s*`/);
  assert.match(src, /p_kind: kind/);
  assert.doesNotMatch(src, /setTimeout|retry\(/i);
});

// ─── Remediation (independent audit) ────────────────────────────────────────

test("P1-2: every send request must name the displayed approval; recipient lists are never accepted", async () => {
  const { deliveryPayload } = await import("../lib/voom/campaign-delivery-payload.ts");
  const approval = "22222222-2222-4222-8222-222222222222";
  assert.equal(deliveryPayload.safeParse({ contact: "a@b.test" }).success, false, "single send without an approval id");
  assert.equal(deliveryPayload.safeParse({ audienceSend: true }).success, false, "audience send without an approval id");
  assert.equal(deliveryPayload.safeParse({ audienceSend: true, expectedApprovalId: null }).success, false);
  assert.equal(deliveryPayload.safeParse({ audienceSend: true, expectedApprovalId: "not-a-uuid" }).success, false);
  assert.equal(deliveryPayload.safeParse({ contact: "a@b.test", expectedApprovalId: approval }).success, true);
  assert.equal(deliveryPayload.safeParse({ audienceSend: true, expectedApprovalId: approval }).success, true);
  assert.equal(deliveryPayload.safeParse({ audienceSend: true, expectedApprovalId: approval, recipients: ["x@y.test"] }).success, false);
  assert.equal(deliveryPayload.safeParse({ resolveEnvelopeId: approval }).success, true);
});

test("P1-1: the review preview metadata comes from the SAME render as the approved template", async () => {
  const dispatch = await import("../lib/email/branded/dispatch.ts");
  const admin = fakeAdmin(tables);
  const input = { admin, ownerId: OWNER, subject: "Hello", previewText: "Pre", body: "Hi, new menu.", cta: "Learn more", ctaUrl: "https://synra.example/menu", campaignObjective: "announce", campaignName: "Menu" };
  const r = await dispatch.renderCampaignApprovalTemplate(input, { providerDomains: new Map(), siteUrl: ENV.NEXT_PUBLIC_SITE_URL });
  assert.equal(r.ok, true, r.message);
  assert.ok(r.template.fromHeader.includes(r.meta.fromAddress));
  assert.ok(r.template.fromHeader.startsWith(r.meta.fromName));
  assert.ok(r.meta.layout && r.meta.layoutReason);
  const previewRoute = await read("app/api/voom/campaigns/[id]/preview/route.ts");
  const getHandler = previewRoute.slice(previewRoute.indexOf("export async function GET"), previewRoute.indexOf("export async function POST"));
  assert.doesNotMatch(getHandler, /prepareEmailPreview\(/, "GET must not mix a second, separately rendered preview");
  assert.match(getHandler, /prepareApprovalPreview\(createAdminClient\(\), user\.id, id\)/);
});

test("P2-4: audience results count unknown separately and never as accepted or failed", async () => {
  const route = await read("app/api/voom/campaigns/[id]/delivery/route.ts");
  assert.match(route, /status: "unknown", detail: result\.detail/);
  assert.match(route, /accepted, unknown, failed, skipped/);
  assert.doesNotMatch(route, /failed: failed \+ unknown/);
});
