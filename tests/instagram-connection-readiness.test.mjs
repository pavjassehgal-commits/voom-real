import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

/**
 * lib/instagram/client.ts uses TypeScript parameter properties, which Node's type stripping cannot
 * load. Transpile that one module with the project's TypeScript into a temporary file whose relative
 * imports point back at the real sources, import it, then delete the file.
 */
async function loadInstagramClient() {
  const ts = (await import("typescript")).default;
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const source = await read("lib/instagram/client.ts");
  const real = (name) => new URL(`../lib/instagram/${name}.ts`, import.meta.url).href;
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import "server-only";\n/m, "")
    .replace(/from "\.\/(scopes|granted-scopes)"/g, (_, name) => `from "${real(name)}"`);
  const dir = await mkdtemp(join(tmpdir(), "voom-ig-client-"));
  try {
    const file = join(dir, "client.mjs");
    await writeFile(file, js);
    return await import(new URL(`file://${file}`).href);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const scopes = await import("../lib/instagram/granted-scopes.ts");
const { instagramConnectionNotice } = await import("../lib/instagram/connection-notice.ts");
const { instagramPublishReadiness } = await import("../lib/instagram/publish-readiness.ts");
const { InstagramClient } = await loadInstagramClient();
const { postApprovalMessage } = await import("../lib/post/approval-message.ts");

const ALL = ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"];
const NOW = new Date("2026-12-13T12:00:00Z");
const FUTURE = "2027-02-01T00:00:00Z";
const SECRET_TOKEN = "IGAA-synthetic-secret-token-should-never-appear";

// ---------------------------------------------------------------------------
// Granted-permission parsing (Meta's code-exchange `permissions` value)
// ---------------------------------------------------------------------------

test("granted permissions parse from Meta's comma string and from an array", () => {
  assert.deepEqual(scopes.parseGrantedPermissions(ALL.join(",")), ALL);
  assert.deepEqual(scopes.parseGrantedPermissions(" instagram_business_basic , instagram_business_content_publish "), ALL.slice(0, 2));
  assert.deepEqual(scopes.parseGrantedPermissions(ALL), ALL);
  assert.deepEqual(scopes.parseGrantedPermissions([...ALL, ALL[0], "instagram_business_manage_messages", 7]), ALL, "duplicates, unrequested scopes and non-strings are dropped");
});

test("absent, malformed or unrecognisable permissions are unverified, never a confirmed or refused grant", () => {
  for (const value of [undefined, null, "", ",,", [], {}, 42, "instagram_content_publish", ["user_profile"]]) {
    assert.equal(scopes.parseGrantedPermissions(value), null, JSON.stringify(value));
    assert.equal(scopes.grantedScopeProvenance(scopes.parseGrantedPermissions(value)), "unverified");
  }
});

test("provenance is confirmed only when Meta lists every requested scope; partial names what is missing", () => {
  assert.equal(scopes.grantedScopeProvenance(ALL), "confirmed");
  assert.deepEqual(scopes.missingGrantedScopes(ALL), []);
  const noPublish = ["instagram_business_basic", "instagram_business_manage_insights"];
  assert.equal(scopes.grantedScopeProvenance(noPublish), "partial");
  assert.deepEqual(scopes.missingGrantedScopes(noPublish), ["instagram_business_content_publish"]);
  assert.equal(scopes.grantedScopeProvenance(["instagram_business_basic"]), "partial");
  assert.deepEqual(scopes.missingGrantedScopes(null), [], "unverified never claims anything is missing");
});

test("the scope evidence log line has fixed keys, counts and flags only", () => {
  assert.equal(scopes.scopeEvidenceLogLine(ALL), "instagram_scope_evidence source=meta provenance=confirmed granted=3 publish=yes");
  assert.equal(scopes.scopeEvidenceLogLine(["instagram_business_basic"]), "instagram_scope_evidence source=meta provenance=partial granted=1 publish=no");
  assert.equal(scopes.scopeEvidenceLogLine(null), "instagram_scope_evidence source=requested_only provenance=unverified granted=0 publish=unknown");
  for (const line of [scopes.scopeEvidenceLogLine(ALL), scopes.scopeEvidenceLogLine(null)]) assert.match(line, /^[a-z_]+( [a-z_]+=[a-z0-9_]+)+$/);
});

// ---------------------------------------------------------------------------
// Token exchange: granted scopes surfaced, token handling unchanged
// ---------------------------------------------------------------------------

const config = { appId: "app-1", appSecret: "secret-1", redirectUri: "https://voom.example/callback", graphVersion: "v23.0" };
function fakeMeta(short) {
  const calls = [];
  const request = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.startsWith("https://api.instagram.com/oauth/access_token")) return Response.json(short);
    if (url.startsWith("https://graph.instagram.com/access_token")) return Response.json({ access_token: SECRET_TOKEN, token_type: "bearer", expires_in: 5_183_944 });
    throw new Error(`unexpected request ${url}`);
  };
  return { calls, client: new InstagramClient(config, request) };
}

test("exchangeCode returns Meta's granted scopes from the flat and the wrapped response shapes", async () => {
  const flat = fakeMeta({ access_token: "short", user_id: 1784140000001, permissions: ALL.join(",") });
  const result = await flat.client.exchangeCode("code-1");
  assert.deepEqual(result.grantedScopes, ALL);
  assert.equal(result.userId, "1784140000001");
  assert.equal(result.accessToken, SECRET_TOKEN);
  assert.equal(result.expiresIn, 5_183_944);
  assert.deepEqual(flat.calls.map((call) => call.method), ["POST", "GET"], "no extra Meta call is made to read permissions");

  const wrapped = fakeMeta({ data: [{ access_token: "short", user_id: "17841400000000002", permissions: ["instagram_business_basic"] }] });
  const partial = await wrapped.client.exchangeCode("code-2");
  assert.deepEqual(partial.grantedScopes, ["instagram_business_basic"]);
  assert.equal(partial.userId, "17841400000000002");
});

test("exchangeCode without a permissions field keeps working and reports nothing as granted", async () => {
  const { client } = fakeMeta({ access_token: "short", user_id: "17841400000000003" });
  const result = await client.exchangeCode("code-3");
  assert.equal(result.grantedScopes, null);
  assert.equal(scopes.grantedScopeProvenance(result.grantedScopes), "unverified");
});

// ---------------------------------------------------------------------------
// Cause-specific notices; readiness decisions unchanged
// ---------------------------------------------------------------------------

const row = (over) => ({ status: "connected", scopes: ALL, tokenExpiresAt: FUTURE, ...over });

test("each connection state gets exactly one cause-specific notice", () => {
  const cases = [
    [row({}), null],
    [null, "not_connected"],
    [row({ status: "expired", tokenExpiresAt: "2026-10-25T21:33:19Z" }), "expired"],
    [row({ tokenExpiresAt: "2026-10-29T19:05:47Z" }), "expired"],
    [row({ status: "revoked" }), "revoked"],
    [row({ status: "error" }), "reconnect"],
    [row({ status: "disconnected" }), "not_connected"],
    [row({ scopes: ["instagram_business_basic", "instagram_business_manage_insights"] }), "permission_required"],
  ];
  for (const [connection, kind] of cases) assert.equal(instagramConnectionNotice(connection, NOW)?.kind ?? null, kind, JSON.stringify(connection));
});

test("an expired sign-in is never described as a permission problem, even when old scopes lack publishing", () => {
  // An expired row connected before insights was requested (the reported "Needs attention" case).
  const expired = { status: "expired", scopes: ALL.slice(0, 2), tokenExpiresAt: "2026-10-25T21:33:19.492Z" };
  const notice = instagramConnectionNotice(expired, NOW);
  assert.equal(notice.message, "Instagram sign-in expired on 25 Oct 2026. Reconnect Instagram to resume scheduled publishing.");
  assert.doesNotMatch(notice.message, /permission/i);
  const oldScopes = instagramConnectionNotice({ status: "expired", scopes: ["instagram_business_basic"], tokenExpiresAt: null }, NOW);
  assert.equal(oldScopes.kind, "expired");
  assert.equal(oldScopes.message, "Instagram sign-in expired. Reconnect Instagram to resume scheduled publishing.");
  for (const connection of [row({ status: "revoked" }), row({ status: "error" }), row({ status: "disconnected" }), null]) {
    assert.doesNotMatch(instagramConnectionNotice(connection, NOW).message, /permission/i);
  }
  assert.match(instagramConnectionNotice(row({ scopes: ["instagram_business_basic"] }), NOW).message, /permission to publish/);
});

test("notices never change the publish-readiness decision", () => {
  for (const connection of [row({}), null, row({ status: "expired" }), row({ status: "revoked" }), row({ scopes: [] }), row({ tokenExpiresAt: "not-a-date" })]) {
    const before = instagramPublishReadiness(connection, NOW);
    instagramConnectionNotice(connection, NOW);
    assert.equal(instagramPublishReadiness(connection, NOW), before);
    assert.equal(instagramConnectionNotice(connection, NOW) === null, before === "ready");
  }
});

// ---------------------------------------------------------------------------
// Approval message: same notice, owner-scoped reads
// ---------------------------------------------------------------------------

function fakeAdmin(connections, queueStatus = null) {
  const reads = [];
  return {
    reads,
    from(table) {
      const filters = {};
      const chain = {
        select() { return chain; },
        eq(column, value) { filters[column] = value; return chain; },
        async maybeSingle() {
          reads.push({ table, filters: { ...filters } });
          if (table === "instagram_connections") return { data: connections[filters.owner_user_id] ?? null, error: null };
          return { data: queueStatus ? { status: queueStatus } : null, error: null };
        },
      };
      return chain;
    },
  };
}
const dbRow = (over) => ({ username: "fictional_shop", display_name: null, account_type: null, profile_picture_url: null, scopes: ALL, status: "connected", token_expires_at: FUTURE, last_synced_at: null, connected_at: null, ...over });
const post = { id: "draft-1", status: "approved", visualReady: true };

test("approval message uses the cause-specific notice and reads only the caller's connection", async () => {
  const admin = fakeAdmin({
    "owner-A": dbRow({ status: "revoked" }),
    "owner-B": dbRow({}),
  });
  const message = await postApprovalMessage(admin, "owner-A", post, NOW);
  assert.equal(message, "Approved inside Voom, but publishing is blocked. Voom's access was removed in Instagram. Reconnect Instagram to resume scheduled publishing.");
  assert.ok(admin.reads.length > 0 && admin.reads.every((read) => read.filters.owner_user_id === "owner-A"), "every read is filtered to the caller");

  const permission = await postApprovalMessage(fakeAdmin({ "owner-A": dbRow({ scopes: ["instagram_business_basic"] }) }), "owner-A", post, NOW);
  assert.match(permission, /publishing is blocked\. Instagram hasn't granted Voom permission to publish\./);
  const expired = await postApprovalMessage(fakeAdmin({ "owner-A": dbRow({ status: "expired" }) }), "owner-A", post, NOW);
  assert.match(expired, /Instagram authorization has expired/, "the existing expired wording is kept");
  const other = await postApprovalMessage(fakeAdmin({ "owner-B": dbRow({ status: "revoked" }) }), "owner-A", post, NOW);
  assert.match(other, /Instagram isn't connected/, "another workspace's connection is never used");
});

// ---------------------------------------------------------------------------
// Wiring, storage and safety (source shape)
// ---------------------------------------------------------------------------

test("the callback logs only the evidence line, after saving, and keeps the stored scopes unchanged", async () => {
  const callback = await read("app/api/integrations/instagram/callback/route.ts");
  const save = callback.indexOf("await saveInstagramConnection(");
  const log = callback.indexOf("console.info(scopeEvidenceLogLine(token.grantedScopes))");
  assert.ok(save > 0 && log > save, "evidence is logged only after a successful save");
  assert.equal((callback.match(/console\./g) ?? []).length, 1, "no other logging in the callback");
  assert.match(callback, /ownerId: user\.id/, "the connection is saved for the signed-in user only");
  assert.match(callback, /saveInstagramConnection\(admin, \{[^;]*grantedScopes: token\.grantedScopes \}\)/, "Meta's grants are saved in the same RPC call as the connection");
  assert.doesNotMatch(callback, /scopes: token\.grantedScopes/, "granted scopes never replace the requested scopes");
  assert.match(callback, /instagram_missing", missingGrantedScopes\(token\.grantedScopes\)\.map\(missingKey\)/, "the redirect carries fixed keys only");

  const data = await read("lib/instagram/data.ts");
  assert.match(data, /p_scopes: \[\.\.\.INSTAGRAM_SCOPES\]/, "requested scopes (which drive readiness) are stored exactly as before");
  assert.match(data, /\.\.\.\(input\.grantedScopes\?\.length \? \{ p_granted_scopes: \[\.\.\.input\.grantedScopes\] \} : \{\}\)/, "unverified saves send the exact pre-0102 argument set");
  const client = await read("lib/instagram/client.ts");
  assert.doesNotMatch(client, /console\./, "the client never logs provider bodies or tokens");
});

test("Connections, the publishing queue and approval all use the shared notice; readiness wiring is unchanged", async () => {
  const page = await read("app/app/(shell)/connections/page.tsx");
  assert.match(page, /const igNotice = instagramConnectionNotice\(instagram\)/);
  assert.match(page, /igNeedsReconnect \? igNotice\?\.message \?\?/);
  assert.doesNotMatch(page, /Reconnect Instagram with publishing permission/);
  assert.match(page, /const instagramConnected = igReadiness === "ready"/, "the connected decision (and F4 count) is unchanged");

  const route = await read("app/api/instagram/publishing-queue/route.ts");
  assert.match(route, /notice: notice\?\.message \?\? null/);
  assert.match(route, /const canPublish = readiness === "ready"/);
  const ui = await read("components/voom/PublishingQueue.tsx");
  assert.match(ui, /state\.notice \?\?/);
  assert.doesNotMatch(ui, /after the permission is approved on the Meta app/, "stale review-era wording removed");

  const approval = await read("lib/post/approval-message.ts");
  assert.match(approval, /instagramConnectionNotice\(connection, now\)/);
  assert.doesNotMatch(approval, /Connect Instagram with publishing permission/);

  const instagramPage = await read("app/app/(shell)/instagram/page.tsx");
  assert.match(instagramPage, /key === "publish" \|\| key === "insights" \|\| key === "basic"/, "only fixed redirect keys are displayed");
});

test("new Instagram helpers stay free of tokens, ids and secret configuration", async () => {
  for (const path of ["lib/instagram/granted-scopes.ts", "lib/instagram/connection-notice.ts"]) {
    const source = await read(path);
    assert.doesNotMatch(source, /access_token|accessToken|appSecret|ENCRYPTION|process\.env|console\./, path);
  }
});
