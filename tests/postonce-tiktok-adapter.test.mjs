/**
 * PostOnce TikTok adapter foundation — mocked contract tests.
 *
 * NOTHING here contacts PostOnce or TikTok. Every response comes from a fake
 * fetch shaped from PostOnce's public OpenAPI (v1.0.0-alpha) and from the
 * behaviour observed in the isolated POC on 2026-12-09:
 *   - GET /v1/accounts?external_user_id → { data: [{ id, platform, username, status, external_user_id }] }
 *   - creator-info for a PRIVATE creator → no PUBLIC_TO_EVERYONE option
 *   - POST /v1/drafts: 201 → identical replay 201 with the SAME id → changed body 409 idempotency_key_reused
 */
import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const configMod = await import("../lib/postonce/config.ts");
const tenantMod = await import("../lib/postonce/tenant.ts");
const clientMod = await import("../lib/postonce/client.ts");
const adapterMod = await import("../lib/postonce/tiktok-adapter.ts");

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

const API_KEY = "po_live_TESTONLY_not_a_real_key_0123456789";
const SECRET = "s".repeat(48);
const ENABLED_ENV = { POSTONCE_TIKTOK_ADAPTER_ENABLED: "true", POSTONCE_API_KEY: API_KEY, POSTONCE_EXTERNAL_ID_SECRET: SECRET };
const BUSINESS_A = "11111111-1111-4111-8111-111111111111";
const BUSINESS_B = "99999999-9999-4999-8999-999999999999";
const ACCOUNT_A = "596a712a-0000-4000-8000-00000000000a";
const ACCOUNT_B = "596a712a-0000-4000-8000-00000000000b";
const DRAFT_1 = "d1d1d1d1-0000-4000-8000-000000000001";
const DRAFT_2 = "d2d2d2d2-0000-4000-8000-000000000002";
const config = { apiKey: API_KEY, externalIdSecret: SECRET };
const extA = tenantMod.postOnceExternalUserId(BUSINESS_A, SECRET);
const extB = tenantMod.postOnceExternalUserId(BUSINESS_B, SECRET);

const json = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Fake PostOnce: two tenants, idempotent drafts, programmable failures. Records every call. */
function fakePostOnce({ accountsByExt = null, creatorInfo = null, failures = {} } = {}) {
  const calls = [];
  const drafts = new Map(); // idempotency key -> { id, content }
  let nextDraft = 1;
  const accounts = accountsByExt ?? {
    [extA]: [{ id: ACCOUNT_A, platform: "tiktok", username: "demostoremerch", status: "active", external_user_id: extA }],
    [extB]: [{ id: ACCOUNT_B, platform: "tiktok", username: "otherbrand", status: "active", external_user_id: extB }],
  };
  const infoFor = creatorInfo ?? {
    [ACCOUNT_A]: { account_id: ACCOUNT_A, creator_nickname: "demostoremerch", creator_username: "demostoremerch", privacy_level_options: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"], comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 3600 },
    [ACCOUNT_B]: { account_id: ACCOUNT_B, creator_nickname: "Other", creator_username: "otherbrand", privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: 600 },
  };
  async function fetchImpl(href, init) {
    const url = new URL(href);
    const call = { method: init.method, url: href, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined, redirect: init.redirect, signal: init.signal };
    calls.push(call);
    const op = url.pathname.endsWith("/creator-info") ? "creator" : url.pathname.endsWith("/v1/drafts") ? "draft" : url.pathname.endsWith("/v1/accounts") ? "accounts" : "other";
    const failure = failures[op]?.shift?.();
    if (failure === "timeout") {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    }
    if (failure === "network") throw new TypeError("fetch failed");
    if (failure === "garbage") return new Response("<html>oops</html>", { status: 200 });
    if (failure === "array") return json(200, [1, 2]);
    if (failure === "empty") return new Response("", { status: 201 });
    if (failure === "truncated") return new Response('{"data":{"id":"dra', { status: 201 });
    if (typeof failure === "object" && failure) return json(failure.status, failure.body);
    if (typeof failure === "number") return json(failure, { error: { code: failure === 409 ? "conflict_other" : "provider_error", message: "x" } });
    if (op === "accounts") return json(200, { data: accounts[url.searchParams.get("external_user_id")] ?? [] });
    if (op === "creator") {
      const id = decodeURIComponent(url.pathname.split("/").at(-3));
      return infoFor[id] ? json(200, { data: infoFor[id] }) : json(404, { error: { code: "account_not_found" } });
    }
    if (op === "draft") {
      const key = init.headers["Idempotency-Key"];
      if (failures.draftAfterCreate?.shift?.() === "interrupt") {
        if (!drafts.has(key)) drafts.set(key, { id: `draft-${nextDraft++}`, content: call.body.content });
        const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); controller.error(new Error("connection reset")); } });
        return new Response(body, { status: 201 });
      }
      const existing = drafts.get(key);
      if (existing && existing.content !== call.body.content) return json(409, { error: { code: "idempotency_key_reused", message: "Idempotency key reused with a different body." } });
      if (existing) return json(201, { data: { id: existing.id } });
      const id = `draft-${nextDraft++}`;
      drafts.set(key, { id, content: call.body.content });
      return json(201, { data: { id } });
    }
    return json(404, { error: { code: "not_found" } });
  }
  return { fetchImpl, calls, drafts };
}

function build(options = {}, clientOptions = {}) {
  const fake = fakePostOnce(options);
  const client = clientMod.createPostOnceClient({ apiKey: API_KEY, fetchImpl: fake.fetchImpl, ...clientOptions });
  return { fake, client, adapter: adapterMod.createPostOnceTikTokAdapter({ config, client }) };
}

async function rejectsWith(promise, check) {
  let caught = null;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught, "expected a rejection");
  check(caught);
  return caught;
}

// ---------------------------------------------------------------- config
test("config: disabled by default and fails closed on anything but an explicit, complete setup", () => {
  assert.equal(configMod.readPostOnceConfig({}), null);
  assert.equal(configMod.isPostOnceAdapterEnabled({}), false);
  for (const flag of ["TRUE", "1", "yes", "on", " true x", ""]) {
    assert.equal(configMod.readPostOnceConfig({ ...ENABLED_ENV, POSTONCE_TIKTOK_ADAPTER_ENABLED: flag }), null, `flag ${flag}`);
  }
  assert.equal(configMod.readPostOnceConfig({ ...ENABLED_ENV, POSTONCE_API_KEY: "sk_live_wrong" }), null);
  assert.equal(configMod.readPostOnceConfig({ ...ENABLED_ENV, POSTONCE_API_KEY: "" }), null);
  assert.equal(configMod.readPostOnceConfig({ ...ENABLED_ENV, POSTONCE_EXTERNAL_ID_SECRET: "short" }), null);
  assert.equal(configMod.readPostOnceConfig({ ...ENABLED_ENV, POSTONCE_EXTERNAL_ID_SECRET: API_KEY }), null);
  assert.deepEqual(configMod.readPostOnceConfig(ENABLED_ENV), { apiKey: API_KEY, externalIdSecret: SECRET });
  assert.equal(configMod.POSTONCE_API_BASE, "https://postonce.to/api/public");
});

test("config: the env factory returns no adapter unless explicitly enabled", () => {
  assert.equal(adapterMod.createPostOnceTikTokAdapterFromEnv({}), null);
  assert.equal(adapterMod.createPostOnceTikTokAdapterFromEnv({ POSTONCE_API_KEY: API_KEY, POSTONCE_EXTERNAL_ID_SECRET: SECRET }), null);
  assert.ok(adapterMod.createPostOnceTikTokAdapterFromEnv(ENABLED_ENV, async () => { throw new Error("must not be called"); }));
});

// ---------------------------------------------------------------- tenant ids
test("tenant: external ids are deterministic, opaque, per-business and per-secret", () => {
  assert.equal(tenantMod.postOnceExternalUserId(BUSINESS_A, SECRET), extA);
  assert.equal(tenantMod.postOnceExternalUserId(BUSINESS_A.toUpperCase(), SECRET), extA);
  assert.notEqual(extA, extB);
  assert.notEqual(tenantMod.postOnceExternalUserId(BUSINESS_A, "t".repeat(48)), extA);
  assert.match(extA, /^voom-b-[A-Za-z0-9_-]{32}$/);
  assert.ok(!extA.includes(BUSINESS_A.slice(0, 8)), "must not leak the business id");
  assert.throws(() => tenantMod.postOnceExternalUserId("not-a-uuid", SECRET), /invalid_business_id/);
  assert.throws(() => tenantMod.postOnceExternalUserId("", SECRET), /invalid_business_id/);
});

test("tenant: draft keys bind business + immutable draft id + exact approved_content_version", () => {
  const key = (businessId, draftId, approvedContentVersion, secret = SECRET) => tenantMod.postOnceDraftIdempotencyKey({ businessId, draftId, approvedContentVersion }, secret);
  const k1 = key(BUSINESS_A, DRAFT_1, 3);
  assert.equal(key(BUSINESS_A, DRAFT_1, 3), k1, "deterministic");
  assert.equal(key(BUSINESS_A, DRAFT_1, 3n), k1, "bigint form");
  assert.equal(key(BUSINESS_A, DRAFT_1, "3"), k1, "PostgREST string form");
  assert.equal(key(BUSINESS_A.toUpperCase(), DRAFT_1.toUpperCase(), 3), k1, "uuid case-insensitive");
  assert.notEqual(key(BUSINESS_A, DRAFT_2, 3), k1, "two drafts at the same version never collide");
  assert.notEqual(key(BUSINESS_A, DRAFT_1, 4), k1, "a new approved version is a new key");
  assert.notEqual(key(BUSINESS_B, DRAFT_1, 3), k1, "other business");
  assert.notEqual(key(BUSINESS_A, DRAFT_1, 3, "t".repeat(48)), k1, "other secret");
  assert.match(k1, /^voom-draft-[A-Za-z0-9_-]{32}$/);
  assert.ok(k1.length <= 200);
  assert.equal(key(BUSINESS_A, DRAFT_1, "9223372036854775807").length, k1.length, "bigint max accepted");
});

test("tenant: missing or invalid draft identity fields are refused", () => {
  const key = (identity) => () => tenantMod.postOnceDraftIdempotencyKey(identity, SECRET);
  assert.throws(key({ draftId: DRAFT_1, approvedContentVersion: 1 }), /invalid_business_id/);
  assert.throws(key({ businessId: BUSINESS_A, approvedContentVersion: 1 }), /invalid_draft_id/);
  assert.throws(key({ businessId: BUSINESS_A, draftId: "v-1", approvedContentVersion: 1 }), /invalid_draft_id/);
  assert.throws(key({ businessId: BUSINESS_A, draftId: DRAFT_1 }), /invalid_approved_content_version/);
  for (const bad of [0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 0n, -2n, 9223372036854775808n, "0", "03", "-1", "1e3", " 3", "3.0", "abc", "", null, true, {}]) {
    assert.throws(key({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: bad }), /invalid_approved_content_version/, `version ${String(bad)}`);
  }
  assert.throws(() => tenantMod.postOnceDraftIdempotencyKey(undefined, SECRET), /invalid_business_id/);
  assert.equal(tenantMod.canonicalApprovedContentVersion(7n), "7");
});

// ---------------------------------------------------------------- client
test("client: credentials travel only in the Authorization header; requests are pinned and non-redirecting", async () => {
  const { fake, client } = build();
  await client.listAccounts(extA);
  const [call] = fake.calls;
  assert.equal(call.method, "GET");
  assert.equal(call.url, `https://postonce.to/api/public/v1/accounts?external_user_id=${extA}`);
  assert.equal(call.headers.Authorization, `Bearer ${API_KEY}`);
  assert.equal(call.redirect, "error");
  assert.ok(call.signal, "every request has a timeout signal");
  assert.ok(!call.url.includes(API_KEY));
});

test("client: internal draft body is caption-only with the Idempotency-Key header", async () => {
  const { fake, client } = build();
  const draft = await client.createInternalDraft({ content: "[VOOM] caption", idempotencyKey: "voom-draft-abc" });
  assert.deepEqual(draft, { id: "draft-1" });
  const [call] = fake.calls;
  assert.equal(call.method, "POST");
  assert.equal(new URL(call.url).pathname, "/api/public/v1/drafts");
  assert.deepEqual(call.body, { content: "[VOOM] caption" });
  assert.equal(call.headers["Idempotency-Key"], "voom-draft-abc");
  await rejectsWith(client.createInternalDraft({ content: "x", idempotencyKey: "" }), (e) => assert.equal(e.kind, "validation"));
  assert.equal(fake.calls.length, 1, "no request without an idempotency key");
});

test("client: HTTP failures map to a sanitized, typed taxonomy", async () => {
  const cases = [
    [401, "auth", false], [403, "forbidden", false], [404, "not_found", false], [409, "conflict", false],
    [422, "validation", false], [400, "validation", false], [429, "rate_limited", true], [500, "provider_unavailable", true], [503, "provider_unavailable", true],
  ];
  for (const [status, kind, retryable] of cases) {
    const { client } = build({ failures: { accounts: [status] } });
    const error = await rejectsWith(client.listAccounts(extA), (e) => {
      assert.equal(e.name, "PostOnceApiError");
      assert.equal(e.kind, kind, `status ${status}`);
      assert.equal(e.status, status);
      assert.equal(e.retryable, retryable, `retryable for ${status}`);
    });
    assert.ok(!JSON.stringify({ ...error, message: error.message, stack: error.stack }).includes(API_KEY));
  }
});

test("client: timeout, network failure and malformed responses are distinct", async () => {
  {
    const { client } = build({ failures: { accounts: ["timeout"] } }, { timeoutMs: 10 });
    await rejectsWith(client.listAccounts(extA), (e) => { assert.equal(e.kind, "timeout"); assert.equal(e.retryable, true); assert.equal(e.status, null); });
  }
  {
    const { client } = build({ failures: { accounts: ["network"] } });
    await rejectsWith(client.listAccounts(extA), (e) => { assert.equal(e.kind, "network"); assert.equal(e.retryable, true); });
  }
  {
    const { client } = build({ failures: { accounts: ["garbage"] } });
    await rejectsWith(client.listAccounts(extA), (e) => { assert.equal(e.kind, "response_interrupted"); assert.equal(e.retryable, true); });
  }
  {
    const { client } = build({ failures: { accounts: ["array"] } });
    await rejectsWith(client.listAccounts(extA), (e) => { assert.equal(e.kind, "invalid_response"); assert.equal(e.retryable, false); });
  }
  {
    const fetchImpl = async () => json(200, { data: [{ platform: "tiktok" }] });
    const client = clientMod.createPostOnceClient({ apiKey: API_KEY, fetchImpl });
    await rejectsWith(client.listAccounts(extA), (e) => assert.equal(e.kind, "invalid_response"));
  }
  {
    const fetchImpl = async () => json(201, { data: {} });
    const client = clientMod.createPostOnceClient({ apiKey: API_KEY, fetchImpl });
    await rejectsWith(client.createInternalDraft({ content: "x", idempotencyKey: "k" }), (e) => assert.equal(e.kind, "invalid_response"));
  }
});

// ---------------------------------------------------------------- adapter: ownership
test("adapter: verifies ownership for the business's own account", async () => {
  const { adapter, fake } = build();
  assert.deepEqual(await adapter.verifyTikTokOwnership({ businessId: BUSINESS_A, accountId: ACCOUNT_A }), { accountId: ACCOUNT_A, username: "demostoremerch" });
  assert.equal(fake.calls[0].query.external_user_id, extA);
});

test("adapter: refuses another business's account and never calls creator-info for it", async () => {
  const { adapter, fake } = build();
  await rejectsWith(adapter.verifyTikTokOwnership({ businessId: BUSINESS_A, accountId: ACCOUNT_B }), (e) => { assert.equal(e.code, "account_not_owned"); assert.equal(e.retryable, false); });
  await rejectsWith(adapter.getTikTokCreatorCapabilities({ businessId: BUSINESS_A, accountId: ACCOUNT_B }), (e) => assert.equal(e.code, "account_not_owned"));
  assert.ok(fake.calls.every((call) => call.path.endsWith("/v1/accounts")), "no creator-info call for a foreign account");
  assert.ok(fake.calls.every((call) => call.query.external_user_id === extA), "only business A's own tenant id is queried");
});

test("adapter: refuses foreign-tagged, non-TikTok and inactive accounts", async () => {
  const cases = [
    [{ [extA]: [{ id: ACCOUNT_A, platform: "tiktok", username: "demostoremerch", status: "active", external_user_id: extB }] }, "foreign_account_returned"],
    [{ [extA]: [{ id: ACCOUNT_A, platform: "tiktok", username: "demostoremerch", status: "active", external_user_id: extA }, { id: ACCOUNT_B, platform: "tiktok", username: "x", status: "active", external_user_id: null }] }, "foreign_account_returned"],
    [{ [extA]: [{ id: ACCOUNT_A, platform: "instagram", username: "demostoremerch", status: "active", external_user_id: extA }] }, "not_a_tiktok_account"],
    [{ [extA]: [{ id: ACCOUNT_A, platform: "tiktok", username: "demostoremerch", status: "reconnect_required", external_user_id: extA }] }, "account_inactive"],
    [{ [extA]: [] }, "account_not_owned"],
  ];
  for (const [accountsByExt, code] of cases) {
    const { adapter } = build({ accountsByExt });
    await rejectsWith(adapter.verifyTikTokOwnership({ businessId: BUSINESS_A, accountId: ACCOUNT_A }), (e) => assert.equal(e.code, code));
  }
});

test("adapter: invalid business ids are refused before any request", async () => {
  const { adapter, fake } = build();
  await rejectsWith(adapter.verifyTikTokOwnership({ businessId: "../other", accountId: ACCOUNT_A }), (e) => assert.equal(e.code, "invalid_business_id"));
  assert.equal(fake.calls.length, 0);
});

// ---------------------------------------------------------------- adapter: creator-info
test("adapter: creator capabilities for a private creator match the POC (no public option)", async () => {
  const { adapter, fake } = build();
  const caps = await adapter.getTikTokCreatorCapabilities({ businessId: BUSINESS_A, accountId: ACCOUNT_A });
  assert.deepEqual(caps, {
    accountId: ACCOUNT_A,
    creatorNickname: "demostoremerch",
    creatorUsername: "demostoremerch",
    privacyOptions: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
    unrecognisedPrivacyOptions: [],
    publicPostingOffered: false,
    commentDisabled: false,
    duetDisabled: true,
    stitchDisabled: true,
    maxVideoPostDurationSec: 3600,
  });
  assert.deepEqual(fake.calls.map((c) => c.path), ["/api/public/v1/accounts", `/api/public/v1/accounts/${ACCOUNT_A}/tiktok/creator-info`], "ownership is verified BEFORE creator-info");
});

test("adapter: public is offered only when TikTok returns it; unknown options are never offered", async () => {
  const creatorInfo = { [ACCOUNT_A]: { creator_username: "@DemoStoreMerch", creator_nickname: "V", privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY", "SOMETHING_NEW", 7], comment_disabled: true, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: "60" } };
  const { adapter } = build({ creatorInfo });
  const caps = await adapter.getTikTokCreatorCapabilities({ businessId: BUSINESS_A, accountId: ACCOUNT_A });
  assert.deepEqual(caps.privacyOptions, ["PUBLIC_TO_EVERYONE", "SELF_ONLY"]);
  assert.deepEqual(caps.unrecognisedPrivacyOptions, ["SOMETHING_NEW"]);
  assert.equal(caps.publicPostingOffered, true);
  assert.equal(caps.maxVideoPostDurationSec, null, "non-numeric limits are not trusted");
});

test("adapter: refuses creator-info that belongs to a different TikTok user", async () => {
  for (const creator_username of ["someoneelse", null]) {
    const creatorInfo = { [ACCOUNT_A]: { creator_username, privacy_level_options: ["SELF_ONLY"] } };
    const { adapter } = build({ creatorInfo });
    await rejectsWith(adapter.getTikTokCreatorCapabilities({ businessId: BUSINESS_A, accountId: ACCOUNT_A }), (e) => assert.equal(e.code, "creator_mismatch"));
  }
});

// ---------------------------------------------------------------- adapter: internal drafts + idempotency
test("adapter: identical retry replays the same draft (201 + same id); changed content is a non-retryable 409", async () => {
  const { adapter, fake } = build();
  const first = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content: "Launch caption" });
  const replay = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content: "Launch caption", knownDraftId: first.draftId });
  assert.equal(replay.draftId, first.draftId);
  assert.equal(replay.idempotencyKey, first.idempotencyKey);
  assert.equal(fake.drafts.size, 1, "exactly one draft exists");

  const before = fake.calls.length;
  await rejectsWith(adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content: "Edited caption" }), (e) => {
    assert.equal(e.name, "PostOnceApiError");
    assert.equal(e.kind, "idempotency_conflict");
    assert.equal(e.status, 409);
    assert.equal(e.providerCode, "idempotency_key_reused");
    assert.equal(e.retryable, false);
  });
  assert.equal(fake.calls.length, before + 1, "the adapter never retries a 409 by itself");
  assert.equal(fake.drafts.size, 1);
});

test("adapter: a replay returning a different id is refused", async () => {
  const { adapter } = build();
  await rejectsWith(adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_2, approvedContentVersion: 9, content: "c", knownDraftId: "draft-from-before" }), (e) => assert.equal(e.code, "draft_replay_mismatch"));
});

test("adapter: a timed-out draft is retryable and the retry with the same key cannot duplicate", async () => {
  const { adapter, fake } = build({ failures: { draft: ["timeout"] } }, { timeoutMs: 10 });
  await rejectsWith(adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 2, content: "c" }), (e) => { assert.equal(e.kind, "timeout"); assert.equal(e.retryable, true); });
  const retry = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 2, content: "c" });
  const again = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 2, content: "c", knownDraftId: retry.draftId });
  assert.equal(again.draftId, retry.draftId);
  assert.equal(fake.drafts.size, 1);
  const keys = new Set(fake.calls.map((c) => c.headers["Idempotency-Key"]));
  assert.equal(keys.size, 1, "every attempt reuses the same version-bound key");
});

test("adapter: different businesses never share a draft key", async () => {
  const { adapter, fake } = build();
  const a = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content: "same" });
  const b = await adapter.createInternalDraft({ businessId: BUSINESS_B, draftId: DRAFT_1, approvedContentVersion: 1, content: "same" });
  assert.notEqual(a.idempotencyKey, b.idempotencyKey);
  assert.notEqual(a.draftId, b.draftId);
  assert.equal(fake.drafts.size, 2);
});

test("adapter: invalid draft content is refused before any request", async () => {
  const { adapter, fake } = build();
  for (const content of ["", "   ", "x".repeat(adapterMod.POSTONCE_INTERNAL_DRAFT_MAX_CHARS + 1), null]) {
    await rejectsWith(adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content }), (e) => assert.equal(e.code, "draft_content_invalid"));
  }
  assert.equal(fake.calls.length, 0);
});

// ---------------------------------------------------------------- corrections: draft identity
test("adapter: two different drafts at the same approved version and content get two PostOnce drafts", async () => {
  const { adapter, fake } = build();
  const a = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 3, content: "Same words" });
  const b = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_2, approvedContentVersion: 3, content: "Same words" });
  assert.notEqual(a.idempotencyKey, b.idempotencyKey);
  assert.notEqual(a.draftId, b.draftId, "draft 2 must not silently reuse draft 1's PostOnce draft");
  assert.equal(fake.drafts.size, 2);
});

test("adapter: a re-approved draft (new approved_content_version) gets a new key, not a 409", async () => {
  const { adapter, fake } = build();
  const v1 = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 1, content: "First" });
  const v2 = await adapter.createInternalDraft({ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 2, content: "Edited and re-approved" });
  assert.notEqual(v1.draftId, v2.draftId);
  assert.equal(fake.drafts.size, 2);
});

test("adapter: missing or invalid draft identity is refused before any request", async () => {
  const { adapter, fake } = build();
  const cases = [
    [{ businessId: BUSINESS_A, approvedContentVersion: 1 }, "invalid_draft_id"],
    [{ businessId: BUSINESS_A, draftId: "draft-1", approvedContentVersion: 1 }, "invalid_draft_id"],
    [{ businessId: BUSINESS_A, draftId: DRAFT_1 }, "invalid_approved_content_version"],
    [{ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: null }, "invalid_approved_content_version"],
    [{ businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: "v-1" }, "invalid_approved_content_version"],
    [{ draftId: DRAFT_1, approvedContentVersion: 1 }, "invalid_business_id"],
  ];
  for (const [identity, code] of cases) {
    await rejectsWith(adapter.createInternalDraft({ ...identity, content: "c" }), (e) => { assert.equal(e.code, code); assert.equal(e.retryable, false); });
  }
  assert.equal(fake.calls.length, 0);
});

// ---------------------------------------------------------------- corrections: interrupted responses
test("adapter: a 201 whose body is cut off is uncertain + retryable, and the retry replays the same draft", async () => {
  const { adapter, fake } = build({ failures: { draftAfterCreate: ["interrupt"] } });
  const identity = { businessId: BUSINESS_A, draftId: DRAFT_1, approvedContentVersion: 5, content: "Caption" };
  await rejectsWith(adapter.createInternalDraft(identity), (e) => {
    assert.equal(e.name, "PostOnceApiError");
    assert.equal(e.kind, "response_interrupted");
    assert.equal(e.status, 201);
    assert.equal(e.retryable, true);
  });
  assert.equal(fake.drafts.size, 1, "PostOnce did create the draft before the body was lost");
  const retry = await adapter.createInternalDraft(identity);
  assert.equal(retry.draftId, [...fake.drafts.values()][0].id, "retry replays the original draft");
  assert.equal(fake.drafts.size, 1, "no duplicate");
  assert.equal(new Set(fake.calls.map((c) => c.headers["Idempotency-Key"])).size, 1, "same key on retry");
});

test("client: truncated or empty success bodies are uncertain; complete wrong-shape bodies are not", async () => {
  for (const failure of ["truncated", "empty"]) {
    const { client } = build({ failures: { draft: [failure] } });
    await rejectsWith(client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => { assert.equal(e.kind, "response_interrupted", failure); assert.equal(e.retryable, true); });
  }
  const { client } = build({ failures: { draft: [{ status: 201, body: { data: { name: "no id" } } }] } });
  await rejectsWith(client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => { assert.equal(e.kind, "invalid_response"); assert.equal(e.retryable, false); });
});

test("client: an error response with an unreadable body still classifies by status", async () => {
  const fetchImpl = async () => new Response(new ReadableStream({ start(c) { c.error(new Error("reset")); } }), { status: 503 });
  const client = clientMod.createPostOnceClient({ apiKey: API_KEY, fetchImpl });
  await rejectsWith(client.listAccounts(extA), (e) => { assert.equal(e.kind, "provider_unavailable"); assert.equal(e.providerCode, null); assert.equal(e.retryable, true); });
});

// ---------------------------------------------------------------- corrections: bounded provider codes
test("client: provider error codes are kept only when they are short snake_case identifiers", async () => {
  assert.equal(clientMod.safeProviderCode("idempotency_key_reused"), "idempotency_key_reused");
  assert.equal(clientMod.safeProviderCode("a".repeat(64)), "a".repeat(64));
  for (const bad of ["a".repeat(65), "Idempotency_Key", "has space", "bad-dash", "x\ny", `Bearer ${API_KEY}`, "<script>", "", "_lead", "9lead", 42, null, undefined, {}]) {
    assert.equal(clientMod.safeProviderCode(bad), null, `code ${String(bad)}`);
  }
  const unsafe = [`leak ${API_KEY}`, "x".repeat(500), "idempotency_key_reused\nextra"];
  for (const code of unsafe) {
    const { client } = build({ failures: { draft: [{ status: 409, body: { error: { code } } }] } });
    const error = await rejectsWith(client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => {
      assert.equal(e.providerCode, null);
      assert.equal(e.kind, "conflict", "an unrecognised 409 is never treated as the idempotency replay signal");
      assert.equal(e.retryable, false);
    });
    assert.ok(!JSON.stringify({ ...error, message: error.message }).includes(API_KEY));
  }
  const { client } = build({ failures: { draft: [{ status: 409, body: { error: { code: "idempotency_key_reused" } } }] } });
  await rejectsWith(client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => { assert.equal(e.kind, "idempotency_conflict"); assert.equal(e.providerCode, "idempotency_key_reused"); assert.equal(e.retryable, false); });
  // Same key still being processed by PostOnce: retryable with the SAME key; any other 409 stays a plain conflict.
  const inProgress = build({ failures: { draft: [{ status: 409, body: { error: { code: "idempotency_request_in_progress" } } }] } });
  await rejectsWith(inProgress.client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => { assert.equal(e.kind, "idempotency_in_progress"); assert.equal(e.retryable, true); });
  const other = build({ failures: { draft: [{ status: 409, body: { error: { code: "something_else" } } }] } });
  await rejectsWith(other.client.createInternalDraft({ content: "c", idempotencyKey: "k" }), (e) => { assert.equal(e.kind, "conflict"); assert.equal(e.retryable, false); });
});

test("docs: rotating the external-id secret requires a controlled identity migration", async () => {
  const doc = await read("docs/postonce-tiktok-adapter.md");
  assert.match(doc, /POSTONCE_EXTERNAL_ID_SECRET/);
  assert.match(doc, /account-identity migration/i);
  assert.match(await read("lib/postonce/tenant.ts"), /SECRET ROTATION/);
});

// ---------------------------------------------------------------- integration boundary (source guards)
async function sourceFiles(dir) {
  const out = [];
  for (const entry of await readdir(new URL(dir, root), { withFileTypes: true })) {
    const rel = `${dir}${entry.name}`;
    if (entry.isDirectory()) { if (entry.name !== "node_modules" && !entry.name.startsWith(".")) out.push(...await sourceFiles(`${rel}/`)); }
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

test("boundary: every PostOnce module is server-only", async () => {
  for (const name of ["config.ts", "tenant.ts", "client.ts", "tiktok-adapter.ts"]) {
    assert.match(await read(`lib/postonce/${name}`), /^import "server-only";/m, name);
  }
});

test("boundary: the client exposes connect, ONE post lookup and ONE create-post call, but no disconnect, media, schedule, publish-now, cancel or edit endpoint", async () => {
  const source = await read("lib/postonce/client.ts");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const forbidden of ["/v1/media", "/disconnect", "publish_mode", "schedule", "upload"]) {
    assert.ok(!code.includes(forbidden), `client must not reference ${forbidden}`);
  }
  // The only posts references: GET of one post by id, and the create-post POST (no /publish, /cancel, PATCH or DELETE).
  assert.deepEqual([...code.matchAll(/\/v1\/posts[^\n]*/g)].map((m) => m[0]),
    ['/v1/posts", { rawBody: body, idempotencyKey, beforeDispatch });', "/v1/posts/${encodeURIComponent(postId)}`);"]);
  assert.match(code, /request\("get_post", "GET", `\/v1\/posts\/\$\{encodeURIComponent\(postId\)\}`\)/);
  assert.match(code, /requestWithHeaders\("create_post", "POST", "\/v1\/posts", \{ rawBody: body, idempotencyKey, beforeDispatch \}\)/);
  assert.ok(!/"(PATCH|DELETE|PUT)"/.test(code), "no edit, delete or upload verbs");
  assert.deepEqual([...code.matchAll(/"(\/v1\/[^"`]*)"/g)].map((m) => m[1]).sort(), ["/v1/", "/v1/accounts", "/v1/accounts/connect/tiktok", "/v1/drafts", "/v1/posts"]);
});

test("boundary: only reviewed files import PostOnce modules, and no public env var exists", async () => {
  const files = [
    ...await sourceFiles("app/"), ...await sourceFiles("components/"),
    ...(await sourceFiles("lib/")).filter((f) => !f.startsWith("lib/postonce/")),
  ];
  // Every importer outside lib/postonce and exactly which PostOnce modules it may use.
  // The worker is imported by nothing; the unregistered webhook route uses only
  // the post-reader factory from tiktok-sender (which returns null) and webhook.ts.
  const ALLOWED = {
    "app/api/integrations/postonce/webhook/route.ts": ["tiktok-adapter", "tiktok-sender", "webhook"],
    "lib/social/server-drafts.ts": ["config", "in-flight", "tiktok-routing"],
    // 0097: asset cleanup keeps objects a PostOnce send may still fetch.
    "lib/post/server-data.ts": ["in-flight"],
    // 0097 corrections: plan cards, plan reconcile and campaigns lock on PostOnce sends (read-only).
    "lib/voom/workflow/read.ts": ["in-flight"],
    "lib/voom/workflow/service.ts": ["in-flight"],
    // "New idea from MARA" refuses a post while a PostOnce send exists for it (read-only).
    "lib/voom/workflow/new-idea.ts": ["in-flight"],
    // Plan channel eligibility: read-only configuration flag and connection/release summary (no sending).
    "lib/voom/workflow/channel-readiness.ts": ["config", "in-flight"],
    "lib/campaign/server.ts": ["in-flight"],
    // Deleting a campaign refuses while a PostOnce send may be under way (read-only).
    "lib/campaign/delete.ts": ["in-flight"],
    // Counts what waits for review; only reads whether a send may have reached TikTok.
    "lib/campaign/review-counts.ts": ["in-flight"],
    // From pilot, these four customer routes take only the read-only "is this owner allowed" checks (asserted below).
    "app/api/integrations/postonce/connect/route.ts": ["config", "connect", "pilot", "tiktok-adapter"],
    "app/api/integrations/postonce/callback/route.ts": ["config", "connect", "pilot", "tiktok-adapter"],
    "app/api/integrations/postonce/status/route.ts": ["config", "connect", "pilot"],
    "app/api/social-drafts/[id]/tiktok-post/route.ts": ["config", "pilot", "post-sheet", "tiktok-adapter"],
    // Draft screens: read-only PostOnce summary/release replaces "TikTok isn't connected" only when active.
    "app/app/(shell)/content/[id]/page.tsx": ["config", "connection-notice", "failure-copy", "in-flight"],
    "lib/voom/create-draft.ts": ["config", "connection-notice", "in-flight"],
    "components/voom/create/CreatePreview.tsx": ["connection-notice"],
    // Phase 4: read-only PostOnce connection/queue summaries and client-safe failure/label copy (no sending, no secrets).
    "app/app/(shell)/connections/page.tsx": ["config", "in-flight"],
    "app/app/(shell)/today/page.tsx": ["config", "in-flight"],
    "app/app/(shell)/plan/page.tsx": ["config", "in-flight"],
    "app/app/(shell)/tiktok/page.tsx": ["failure-copy"],
    "app/api/integrations/tiktok/queue/route.ts": ["config", "failure-copy", "in-flight"],
    "lib/voom/today-schedule.ts": ["config", "in-flight"],
    "components/voom/postonce/PostOnceConnectCard.tsx": ["failure-copy"],
    "components/voom/content/ContentLibrary.tsx": ["failure-copy"],
    // Single-account pilot: the ONE (unscheduled, CRON_SECRET) route that reaches
    // the worker, only through lib/postonce/pilot's fail-closed gates.
    "app/api/cron/postonce-tiktok-publish/route.ts": ["pilot"],
  };
  // The staging-only single private test send (route, runner, runbook and its
  // POSTONCE_SINGLE_SEND_* configuration) is not part of the Production candidate.
  for (const gone of ["app/api/integrations/postonce/single-send/route.ts", "lib/postonce/single-send.ts", "docs/postonce-single-send-runbook.md"]) {
    await assert.rejects(read(gone), { code: "ENOENT" }, `${gone} must not exist`);
  }
  for (const file of [...files, ...await sourceFiles("lib/postonce/")]) {
    const text = await read(file);
    assert.ok(!/POSTONCE_(TIKTOK_)?SINGLE_SEND|claim_authorized_postonce_tiktok_send|grant_postonce_tiktok_send_authorization/.test(text),
      `${file} must not reach the single-send path`);
  }
  const seen = {};
  for (const file of files) {
    const text = await read(file);
    const modules = [...text.matchAll(/from\s+["'][^"']*lib\/postonce\/([a-z-]+)["']/g)].map((m) => m[1]).sort();
    if (modules.length) seen[file] = modules;
    assert.ok(!text.includes("NEXT_PUBLIC_POSTONCE"), `${file} must not expose PostOnce config`);
  }
  assert.deepEqual(seen, ALLOWED);
  for (const [file, modules] of Object.entries(ALLOWED)) {
    if (!modules.includes("pilot") || file === "app/api/cron/postonce-tiktok-publish/route.ts") continue;
    const names = [...(await read(file)).matchAll(/import\s*\{([^}]*)\}\s*from "@\/lib\/postonce\/pilot"/g)].flatMap((m) => m[1].split(",").map((n) => n.trim()).filter(Boolean));
    assert.ok(names.length > 0 && names.every((n) => ["isPostOncePilotOwnerAllowed", "isPostOnceAppStopReleased"].includes(n)), `${file} takes only permission checks from pilot, not: ${names}`);
  }
  const vercel = JSON.parse(await read("vercel.json"));
  assert.ok(!/postonce/i.test(JSON.stringify(vercel.crons ?? [])), "no PostOnce cron");
  const { git = {}, ...rest } = vercel;
  const { deploymentEnabled = {}, ...gitRest } = git;
  assert.ok(!/postonce/i.test(JSON.stringify({ ...rest, crons: undefined, git: gitRest })), "no other PostOnce config");
  const guarded = Object.entries(deploymentEnabled).filter(([branch]) => /postonce/i.test(branch));
  assert.deepEqual(guarded, [["feature/postonce-tiktok-adapter", false], ["feature/postonce-prod-integration", false], ["integration/postonce-publishing-off", false], ["feature/postonce-pilot-safeguards", false], ["release/postonce-customer-activation", false]],
    "the PostOnce branches are opted out of automatic deployments");
});
