/**
 * Admin Phase 1 — Step 1: secure administrator access.
 *
 * WHAT THIS FILE PINS
 *   - the REAL `evaluateAdminAccess` boundary (lib/admin/authorization.ts)
 *     denies anonymous, invalid, ordinary, inactive/revoked-admin, non-MFA,
 *     stale-MFA and unverifiable sessions, and fails closed on every lookup,
 *     Auth-server and audit failure;
 *   - checks run in a safe order (no membership read before MFA is proven;
 *     no data access before authorization);
 *   - the REAL guards (lib/admin/guards.ts) turn every denial into the same
 *     opaque 404 and never run a handler for a denied caller;
 *   - audit rows are sanitized to a fixed shape (no emails, free text or
 *     caller-supplied role);
 *   - the REAL migration 0119 against PGlite: RLS on, no browser access,
 *     service_role SELECT-only memberships, INSERT-only append-only audit log,
 *     immutable membership identity, one-way revocation;
 *   - privileged modules can never enter a client bundle.
 *
 * No network: every collaborator is injected.
 */

import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

// Bare ESM cannot resolve Next's extensionless subpath entries; point them at
// the REAL files so `notFound()` is Next's own implementation, not a double.
const NEXT_ENTRIES = { "next/navigation": "navigation.js", "next/headers": "headers.js" };
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in NEXT_ENTRIES) {
      return { url: new URL(`../node_modules/next/${NEXT_ENTRIES[specifier]}`, import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  evaluateAdminAccess,
  evaluateAdminEnrollmentAccess,
  requireAdminSession,
  AdminAccessDeniedError,
  ADMIN_MFA_MAX_AGE_SECONDS,
  ADMIN_ENROLLMENT_WINDOW_SECONDS,
} = await import("../lib/admin/authorization.ts");
const { sanitizeAdminAuditEvent, recordAdminAuditEvent, AdminAuditError } = await import("../lib/admin/audit.ts");
const { withAdminRoute, requireAdminPage, requireAdminAction, requireAdminConsole, requireAdminEnrollmentPage, requireAdminEnrollmentAction } =
  await import("../lib/admin/guards.ts");
const { startAdminTotpEnrollment, verifyAdminTotp } = await import("../lib/admin/mfa.ts");

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const NOW_MS = Date.UTC(2026, 9, 10, 12, 0, 0);
const NOW_S = NOW_MS / 1000;
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "req-0001";
const FACTOR_ID = "33333333-3333-4333-8333-333333333333";
const MEMBERSHIP_ID = "77777777-7777-4777-8777-777777777777";
const GRANTED_AT = new Date(NOW_MS - 10 * 86_400_000).toISOString();
const IN_WINDOW = new Date(NOW_MS - 9 * 86_400_000).toISOString();
const AFTER_WINDOW = new Date(Date.parse(GRANTED_AT) + ADMIN_ENROLLMENT_WINDOW_SECONDS * 1000 + 60_000).toISOString();

function claimsFor(userId, overrides = {}) {
  return {
    sub: userId,
    role: "authenticated",
    aal: "aal2",
    amr: [
      { method: "password", timestamp: NOW_S - 600 },
      { method: "totp", timestamp: NOW_S - 300 },
    ],
    exp: NOW_S + 3600,
    session_id: "session-abc",
    is_anonymous: false,
    email: "admin@example.com",
    ...overrides,
  };
}

function invitation(overrides = {}) {
  return {
    expires_at: new Date(NOW_MS + 6 * 3_600_000).toISOString(),
    failed_attempts: 0,
    claimed_at: null,
    claimed_session_id: null,
    ...overrides,
  };
}

function verifiedFactor(overrides = {}) {
  return { id: FACTOR_ID, factor_type: "totp", status: "verified", created_at: IN_WINDOW, ...overrides };
}

function membership(userId, overrides = {}) {
  return { id: MEMBERSHIP_ID, user_id: userId, role: "viewer", active: true, revoked_at: null, granted_at: GRANTED_AT, mfa_factor_id: FACTOR_ID, ...overrides };
}

/** Fake collaborators that record every call. Defaults describe a valid MFA admin. */
function fakeDeps(overrides = {}) {
  const calls = { getClaims: 0, getUser: 0, memberships: [], audit: [] };
  const userId = overrides.userId ?? ADMIN_ID;
  const auditWriter = {
    from(table) {
      assert.equal(table, "admin_audit_events");
      return {
        async insert(row) {
          calls.audit.push(row);
          if (overrides.auditFails) return { error: { message: "permission denied for table admin_audit_events" } };
          return { error: null };
        },
      };
    },
  };
  const deps = {
    async getClaims() {
      calls.getClaims += 1;
      if ("claims" in overrides) {
        if (overrides.claims instanceof Error) throw overrides.claims;
        return overrides.claims;
      }
      return claimsFor(userId);
    },
    async getUser() {
      calls.getUser += 1;
      if ("user" in overrides) {
        if (overrides.user instanceof Error) throw overrides.user;
        return overrides.user;
      }
      return { id: userId, is_anonymous: false, banned_until: null, factors: [verifiedFactor()] };
    },
    async findPendingInvitations(id) {
      calls.invitations = (calls.invitations ?? 0) + 1;
      assert.equal(id, userId);
      if ("invitations" in overrides) {
        if (overrides.invitations instanceof Error) throw overrides.invitations;
        return overrides.invitations;
      }
      return { rows: [] };
    },
    async findActiveMemberships(id) {
      calls.memberships.push(id);
      if ("memberships" in overrides) {
        if (overrides.memberships instanceof Error) throw overrides.memberships;
        return overrides.memberships;
      }
      return { rows: [membership(userId)] };
    },
    auditWriter() {
      if (overrides.noAuditWriter) return null;
      return auditWriter;
    },
    async recordDenial(row) {
      calls.denials = (calls.denials ?? 0) + 1;
      calls.audit.push(row);
      if (overrides.auditFails) throw new Error("admin_record_denial failed");
    },
    now: () => NOW_MS,
    requestId: () => REQUEST_ID,
  };
  return { deps, calls };
}

const VIEW = { action: "admin.overview.view" };

async function expectDenied(overrides, reason, request = VIEW) {
  const { deps, calls } = fakeDeps(overrides);
  const decision = await evaluateAdminAccess(request, deps);
  assert.equal(decision.ok, false, `expected denial (${reason})`);
  assert.equal(decision.reason, reason);
  assert.equal("session" in decision, false);
  return calls;
}

/* ──────────────────────────────────────────────────────────────
   Authorization boundary
   ────────────────────────────────────────────────────────────── */

test("a valid MFA admin with one active membership is granted and audited", async () => {
  const { deps, calls } = fakeDeps();
  const decision = await evaluateAdminAccess(
    { action: "admin.users.view", targetType: "business", targetId: "biz-1", metadata: { page: 2, email: "x@y.z", role: "superuser" } },
    deps,
  );
  assert.equal(decision.ok, true);
  assert.deepEqual(
    { ...decision.session, mfaVerifiedAt: decision.session.mfaVerifiedAt.toISOString() },
    {
      userId: ADMIN_ID,
      role: "viewer",
      aal: "aal2",
      sessionId: "session-abc",
      mfaVerifiedAt: new Date((NOW_S - 300) * 1000).toISOString(),
      requestId: REQUEST_ID,
    },
  );
  assert.deepEqual(calls.memberships, [ADMIN_ID]);
  assert.equal(calls.audit.length, 1);
  assert.deepEqual(calls.audit[0], {
    actor_user_id: ADMIN_ID,
    action: "admin.users.view",
    result: "granted",
    reason: null,
    target_type: "business",
    target_id: "biz-1",
    request_id: REQUEST_ID,
    // email dropped; caller-supplied role overridden by the membership role.
    metadata: { page: 2, role: "viewer", aal: "aal2" },
  });
});

test("anonymous / missing / unverifiable sessions are denied without any further lookup or audit", async () => {
  for (const claims of [null, undefined, "token", new Error("network")]) {
    const calls = await expectDenied({ claims }, "no_session");
    assert.equal(calls.getUser, 0);
    assert.deepEqual(calls.memberships, []);
    assert.deepEqual(calls.audit, []);
  }
});

test("malformed or non-user sessions are denied as invalid_session", async () => {
  const cases = [
    claimsFor("not-a-uuid"),
    claimsFor(ADMIN_ID, { sub: undefined }),
    claimsFor(ADMIN_ID, { role: "anon" }),
    claimsFor(ADMIN_ID, { role: "service_role" }),
    claimsFor(ADMIN_ID, { is_anonymous: true }),
    claimsFor(ADMIN_ID, { exp: NOW_S - 1 }),
    claimsFor(ADMIN_ID, { exp: "9999999999" }),
    claimsFor(ADMIN_ID, { session_id: "" }),
  ];
  for (const claims of cases) {
    const calls = await expectDenied({ claims }, "invalid_session");
    assert.deepEqual(calls.memberships, []);
    assert.deepEqual(calls.audit, [], "unidentified callers are not audited");
  }
});

test("a regular signed-in user (aal1) is denied before any membership read", async () => {
  const calls = await expectDenied(
    { userId: USER_ID, claims: claimsFor(USER_ID, { aal: "aal1", amr: [{ method: "password", timestamp: NOW_S - 60 }] }) },
    "mfa_required",
  );
  assert.deepEqual(calls.memberships, []);
  assert.equal(calls.getUser, 0);
  assert.equal(calls.audit.length, 1);
  assert.equal(calls.audit[0].result, "denied");
  assert.equal(calls.audit[0].reason, "mfa_required");
  assert.equal(calls.audit[0].actor_user_id, USER_ID);
});

test("a regular MFA user with no membership is denied as not_admin", async () => {
  const calls = await expectDenied({ userId: USER_ID, memberships: { rows: [] } }, "not_admin");
  assert.deepEqual(calls.memberships, [USER_ID]);
  assert.equal(calls.audit.at(-1).reason, "not_admin");
});

test("an admin without MFA is denied, even with an active membership", async () => {
  await expectDenied({ claims: claimsFor(ADMIN_ID, { aal: "aal1" }) }, "mfa_required");
  await expectDenied({ claims: claimsFor(ADMIN_ID, { aal: undefined }) }, "mfa_required");
});

test("AAL2 without provable, fresh second-factor evidence is denied", async () => {
  // String-form AMR has no timestamps; freshness cannot be proven.
  await expectDenied({ claims: claimsFor(ADMIN_ID, { amr: ["password", "totp"] }) }, "mfa_unverifiable");
  await expectDenied({ claims: claimsFor(ADMIN_ID, { amr: [{ method: "password", timestamp: NOW_S }] }) }, "mfa_unverifiable");
  await expectDenied({ claims: claimsFor(ADMIN_ID, { amr: undefined }) }, "mfa_unverifiable");
  await expectDenied(
    { claims: claimsFor(ADMIN_ID, { amr: [{ method: "totp", timestamp: NOW_S - ADMIN_MFA_MAX_AGE_SECONDS - 1 }] }) },
    "mfa_stale",
  );
  await expectDenied({ claims: claimsFor(ADMIN_ID, { amr: [{ method: "totp", timestamp: NOW_S + 3600 }] }) }, "mfa_stale");
});

test("the Auth server must confirm the same, unbanned user with a verified factor", async () => {
  await expectDenied({ user: null }, "session_unverified");
  await expectDenied({ user: new Error("auth down") }, "session_unverified");
  await expectDenied({ user: { id: USER_ID, factors: [verifiedFactor()] } }, "session_mismatch");
  await expectDenied({ user: { id: ADMIN_ID, is_anonymous: true, factors: [verifiedFactor()] } }, "invalid_session");
  await expectDenied(
    { user: { id: ADMIN_ID, banned_until: new Date(NOW_MS + 60_000).toISOString(), factors: [verifiedFactor()] } },
    "user_banned",
  );
  await expectDenied({ user: { id: ADMIN_ID, banned_until: "garbage", factors: [verifiedFactor()] } }, "user_banned");
  await expectDenied({ user: { id: ADMIN_ID, factors: [] } }, "mfa_factor_missing");
  await expectDenied({ user: { id: ADMIN_ID, factors: [verifiedFactor({ status: "unverified" })] } }, "mfa_factor_missing");
  await expectDenied({ user: { id: ADMIN_ID } }, "mfa_factor_missing");

  const { deps } = fakeDeps({
    user: { id: ADMIN_ID, banned_until: new Date(NOW_MS - 60_000).toISOString(), factors: [verifiedFactor()] },
  });
  assert.equal((await evaluateAdminAccess(VIEW, deps)).ok, true, "an expired ban does not block");
});

test("inactive, revoked, wrong-role or foreign membership rows never authorize", async () => {
  // The production query already filters these; the evaluator re-checks (defense in depth).
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { active: false, revoked_at: "2026-10-01T00:00:00Z" })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { active: false })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { active: "true" })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { revoked_at: "2026-10-01T00:00:00Z" })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { role: "owner" })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { role: "admin" })] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(USER_ID)] } }, "not_admin");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID), membership(ADMIN_ID)] } }, "membership_ambiguous");
});

test("membership lookup failures fail closed and are audited as errors", async () => {
  for (const memberships of [{ error: true }, new Error("db down"), null, { rows: "nope" }]) {
    const calls = await expectDenied({ memberships }, "membership_lookup_failed");
    assert.equal(calls.audit.at(-1).result, "error");
  }
});

test("a grant whose audit row cannot be written is denied", async () => {
  await expectDenied({ auditFails: true }, "audit_unavailable");
  const calls = await expectDenied({ noAuditWriter: true }, "audit_unavailable");
  assert.deepEqual(calls.audit, []);
});

test("denials are still returned when denial auditing fails", async () => {
  await expectDenied({ auditFails: true, memberships: { rows: [] } }, "not_admin");
});

test("malformed audit identifiers are rejected before the session is read", async () => {
  for (const request of [
    { action: "Admin Overview" },
    { action: "" },
    { action: "admin.users.view", targetId: "biz-1" },
    { action: "admin.users.view", targetType: "business", targetId: "user@example.com" },
    { action: "admin.users.view", targetType: "Business!", targetId: "x" },
  ]) {
    const calls = await expectDenied({}, "invalid_request", request);
    assert.equal(calls.getClaims, 0);
  }
});

test("requireAdminSession throws a generic error that hides the reason", async () => {
  const { deps } = fakeDeps({ memberships: { rows: [] } });
  await assert.rejects(requireAdminSession(VIEW, deps), (error) => {
    assert.ok(error instanceof AdminAccessDeniedError);
    assert.equal(error.message, "admin_access_denied");
    assert.equal(error.reason, "not_admin");
    return true;
  });
  const ok = fakeDeps();
  assert.equal((await requireAdminSession(VIEW, ok.deps)).userId, ADMIN_ID);
});

test("client-controlled signals cannot grant access", async () => {
  // app_metadata / user_metadata / email claims that look privileged change nothing.
  const claims = claimsFor(USER_ID, {
    app_metadata: { role: "admin", admin: true },
    user_metadata: { role: "admin" },
    email: "owner@voom.today",
  });
  await expectDenied({ userId: USER_ID, claims, memberships: { rows: [] } }, "not_admin");
});

/* ──────────────────────────────────────────────────────────────
   Guards
   ────────────────────────────────────────────────────────────── */

test("withAdminRoute returns one opaque 404 for every denial and never runs the handler", async () => {
  const denials = [
    { claims: null },
    { userId: USER_ID, claims: claimsFor(USER_ID, { aal: "aal1" }) },
    { userId: USER_ID, memberships: { rows: [] } },
    { memberships: { rows: [membership(ADMIN_ID, { active: false, revoked_at: "2026-01-01T00:00:00Z" })] } },
    { claims: claimsFor(ADMIN_ID, { aal: "aal1" }) },
    { memberships: new Error("db") },
    { auditFails: true },
  ];
  const bodies = new Set();
  for (const overrides of denials) {
    let ran = 0;
    const route = withAdminRoute(
      VIEW,
      async () => {
        ran += 1;
        return Response.json({ secret: true });
      },
      () => fakeDeps(overrides).deps,
    );
    const response = await route(new Request("https://voom.test/api/admin/x"), {});
    assert.equal(ran, 0);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    bodies.add(await response.text());
  }
  assert.deepEqual([...bodies], [JSON.stringify({ error: "Not found." })], "denials are indistinguishable");
});

test("withAdminRoute runs the handler for an admin, forces no-store and hides handler errors", async () => {
  const ok = withAdminRoute(
    VIEW,
    async (_req, admin) => Response.json({ who: admin.role }, { headers: { "Cache-Control": "public, max-age=600" } }),
    () => fakeDeps().deps,
  );
  const response = await ok(new Request("https://voom.test/api/admin/x"), {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { who: "viewer" });

  const failing = withAdminRoute(
    VIEW,
    async () => {
      throw new Error('relation "admin_memberships" leaked SUPABASE_SECRET_KEY=abc');
    },
    () => fakeDeps().deps,
  );
  const failed = await failing(new Request("https://voom.test/api/admin/x"), {});
  assert.equal(failed.status, 500);
  const text = await failed.text();
  assert.doesNotMatch(text, /admin_memberships|SECRET|abc/);
});

test("withAdminRoute re-authorizes on every call", async () => {
  let n = 0;
  const route = withAdminRoute(VIEW, async () => new Response("ok"), () => {
    n += 1;
    return fakeDeps(n === 1 ? {} : { memberships: { rows: [] } }).deps;
  });
  assert.equal((await route(new Request("https://voom.test/a"), {})).status, 200);
  assert.equal((await route(new Request("https://voom.test/a"), {})).status, 404, "a revoked admin is denied on the next request");
});

test("requireAdminPage renders not-found on denial; requireAdminAction throws generically", async () => {
  await assert.rejects(requireAdminPage(VIEW, fakeDeps({ claims: null }).deps), (error) => {
    assert.match(String(error?.digest ?? error?.message), /NEXT_HTTP_ERROR_FALLBACK;404/);
    return true;
  });
  assert.equal((await requireAdminPage(VIEW, fakeDeps().deps)).role, "viewer");

  await assert.rejects(requireAdminAction(VIEW, fakeDeps({ claims: claimsFor(ADMIN_ID, { aal: "aal1" }) }).deps), {
    message: "admin_access_denied",
  });
  assert.equal((await requireAdminAction(VIEW, fakeDeps().deps)).userId, ADMIN_ID);
});

/* ──────────────────────────────────────────────────────────────
   Audit sanitization
   ────────────────────────────────────────────────────────────── */

test("audit metadata is an allowlist of short safe scalars", () => {
  const row = sanitizeAdminAuditEvent({
    actorUserId: ADMIN_ID,
    action: "admin.users.view",
    result: "granted",
    metadata: {
      page: 3,
      page_size: 50,
      section: "users",
      provider: "instagram",
      email: "a@b.c",
      prompt: "write me a caption",
      access_token: "EAAB...",
      route: "x".repeat(65),
      window: "7d with spaces",
      count: Number.NaN,
      status_filter: { nested: true },
    },
  });
  assert.deepEqual(row.metadata, { page: 3, page_size: 50, section: "users", provider: "instagram" });
});

test("audit events with unsafe identifiers are refused", async () => {
  for (const event of [
    { actorUserId: "admin@example.com", action: "admin.x", result: "granted" },
    { actorUserId: ADMIN_ID, action: "admin.x", result: "ok" },
    { actorUserId: ADMIN_ID, action: "admin.x", result: "denied", reason: "Not Admin" },
    { actorUserId: ADMIN_ID, action: "admin.x", result: "granted", requestId: "has spaces" },
  ]) {
    assert.throws(() => sanitizeAdminAuditEvent(event), AdminAuditError);
  }
  const writer = { from: () => ({ insert: async () => ({ error: { message: "boom" } }) }) };
  await assert.rejects(recordAdminAuditEvent(writer, { actorUserId: ADMIN_ID, action: "admin.x", result: "granted" }), {
    message: "admin_audit_write_failed",
  });
});

/* ──────────────────────────────────────────────────────────────
   Migration 0119 against real PostgreSQL (PGlite)
   ────────────────────────────────────────────────────────────── */

async function asRole(db, role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
}

async function rejectsWith(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.match(String(error?.message), pattern);
    return true;
  });
}

test("migration 0119: RLS on, no policies, browser roles have no access", async () => {
  const { db, applied } = await createSupabaseLite();
  assert.ok(applied.includes("0119_admin_control_plane.sql"));

  const rls = await db.query(
    `select relname, relrowsecurity from pg_class where relname in ('admin_memberships','admin_audit_events') order by relname`,
  );
  assert.deepEqual(rls.rows, [
    { relname: "admin_audit_events", relrowsecurity: true },
    { relname: "admin_memberships", relrowsecurity: true },
  ]);
  const policies = await db.query(`select count(*)::int as n from pg_policies where tablename in ('admin_memberships','admin_audit_events')`);
  assert.equal(policies.rows[0].n, 0);

  for (const role of ["anon", "authenticated"]) {
    for (const table of ["admin_memberships", "admin_audit_events"]) {
      await rejectsWith(asRole(db, role, `select * from public.${table}`), /permission denied/);
    }
    await rejectsWith(
      asRole(db, role, `insert into public.admin_audit_events (action, result) values ('admin.x', 'granted')`),
      /permission denied/,
    );
    await rejectsWith(
      asRole(db, role, `insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'me')`, [USER_ID]),
      /permission denied/,
    );
  }
  await db.close();
});

test("migration 0119: service_role can read memberships but never mutate them", async () => {
  const { db } = await createSupabaseLite();
  await db.query(`insert into auth.users (id, email) values ($1, 'a@example.com'), ($2, 'b@example.com')`, [ADMIN_ID, USER_ID]);
  await db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'owner')`, [ADMIN_ID]);

  const read = await asRole(
    db,
    "service_role",
    `select user_id, role, active, revoked_at from public.admin_memberships where user_id = $1 and active and revoked_at is null`,
    [ADMIN_ID],
  );
  assert.deepEqual(read.rows, [{ user_id: ADMIN_ID, role: "viewer", active: true, revoked_at: null }]);

  await rejectsWith(
    asRole(db, "service_role", `insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'app')`, [USER_ID]),
    /permission denied/,
  );
  await rejectsWith(asRole(db, "service_role", `update public.admin_memberships set active = false`), /permission denied/);
  await rejectsWith(asRole(db, "service_role", `delete from public.admin_memberships`), /permission denied/);
  await db.close();
});

test("migration 0119: membership identity is immutable and revocation is one-way", async () => {
  const { db } = await createSupabaseLite();
  await db.query(`insert into auth.users (id) values ($1), ($2)`, [ADMIN_ID, USER_ID]);

  await rejectsWith(
    db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'owner', 'x')`, [ADMIN_ID]),
    /check constraint/,
  );
  await rejectsWith(
    db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', '  ')`, [ADMIN_ID]),
    /check constraint/,
  );
  await rejectsWith(
    db.query(
      `insert into public.admin_memberships (user_id, role, granted_by, active, revoked_at, revoked_by) values ($1, 'viewer', 'x', false, now(), 'x')`,
      [ADMIN_ID],
    ),
    /admin_membership_must_start_active/,
  );

  const { rows: [first] } = await db.query(
    `insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'owner') returning id`,
    [ADMIN_ID],
  );
  await rejectsWith(
    db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'owner')`, [ADMIN_ID]),
    /duplicate key|admin_memberships_one_active_per_user/,
  );
  await rejectsWith(db.query(`update public.admin_memberships set user_id = $1 where id = $2`, [USER_ID, first.id]), /admin_membership_immutable/);
  await rejectsWith(db.query(`update public.admin_memberships set granted_by = 'other' where id = $1`, [first.id]), /admin_membership_immutable/);
  await rejectsWith(db.query(`update public.admin_memberships set grant_reason = 'x' where id = $1`, [first.id]), /admin_membership_immutable/);
  await rejectsWith(
    db.query(`update public.admin_memberships set revoke_reason = 'noop' where id = $1`, [first.id]),
    /admin_membership_update_must_revoke/,
  );
  await rejectsWith(db.query(`update public.admin_memberships set active = false where id = $1`, [first.id]), /check constraint/);

  await db.query(
    `update public.admin_memberships set active = false, revoked_at = now(), revoked_by = 'owner', revoke_reason = 'rotation' where id = $1`,
    [first.id],
  );
  await rejectsWith(
    db.query(`update public.admin_memberships set active = true, revoked_at = null, revoked_by = null where id = $1`, [first.id]),
    /admin_membership_already_revoked/,
  );

  // Re-granting creates a new row; the revoked one remains as history.
  await db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'owner')`, [ADMIN_ID]);
  const history = await db.query(`select active from public.admin_memberships where user_id = $1 order by granted_at, active`, [ADMIN_ID]);
  assert.deepEqual(history.rows.map((r) => r.active).sort(), [false, true]);
  await db.close();
});

test("migration 0119: the audit log is INSERT-only for service_role and append-only for everyone", async () => {
  const { db } = await createSupabaseLite();
  await asRole(
    db,
    "service_role",
    `insert into public.admin_audit_events (actor_user_id, action, result, reason, request_id, metadata)
     values ($1, 'admin.overview.view', 'granted', null, 'req-1', '{"role":"viewer"}'::jsonb)`,
    [ADMIN_ID],
  );
  await rejectsWith(asRole(db, "service_role", `select * from public.admin_audit_events`), /permission denied/);
  await rejectsWith(asRole(db, "service_role", `update public.admin_audit_events set result = 'denied'`), /permission denied/);
  await rejectsWith(asRole(db, "service_role", `delete from public.admin_audit_events`), /permission denied/);

  // Even the owner cannot rewrite history.
  await rejectsWith(db.query(`update public.admin_audit_events set result = 'denied'`), /admin_audit_events_append_only/);
  await rejectsWith(db.query(`delete from public.admin_audit_events`), /admin_audit_events_append_only/);
  await rejectsWith(db.query(`truncate public.admin_audit_events`), /admin_audit_events_append_only/);

  for (const sql of [
    `insert into public.admin_audit_events (action, result) values ('Admin View', 'granted')`,
    `insert into public.admin_audit_events (action, result) values ('admin.x', 'ok')`,
    `insert into public.admin_audit_events (action, result, reason) values ('admin.x', 'denied', 'has space')`,
    `insert into public.admin_audit_events (action, result, metadata) values ('admin.x', 'granted', '[]'::jsonb)`,
    `insert into public.admin_audit_events (action, result, metadata) values ('admin.x', 'granted', jsonb_build_object('k', repeat('x', 5000)))`,
  ]) {
    await rejectsWith(db.query(sql), /check constraint/);
  }

  const count = await db.query(`select count(*)::int as n from public.admin_audit_events`);
  assert.equal(count.rows[0].n, 1);
  await db.close();
});

test("migration 0119 is additive: it only creates admin objects", () => {
  const sql = readFileSync(path.join(ROOT, "supabase/migrations/0119_admin_control_plane.sql"), "utf8").toLowerCase();
  const touched = [...sql.matchAll(/(?:alter|drop|create)\s+(?:table|policy|index|trigger|function)\s+(?:if\s+(?:not\s+)?exists\s+|or\s+replace\s+)?(?:public\.)?([a-z_]+)/g)].map(
    (m) => m[1],
  );
  for (const name of touched) assert.match(name, /^admin_/, `unexpected object ${name}`);
  assert.doesNotMatch(sql, /grant\s+[^;]*\bto\s+(anon|authenticated|public)\b/);
  assert.doesNotMatch(sql, /create\s+policy/);
});

/* ──────────────────────────────────────────────────────────────
   Client-bundle boundary
   ────────────────────────────────────────────────────────────── */

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

test("every admin module is server-only and holds no public secret", () => {
  const files = sourceFiles(path.join(ROOT, "lib/admin"));
  assert.ok(files.length >= 3);
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    assert.match(src, /^import "server-only";/, `${path.relative(ROOT, file)} must start with import "server-only"`);
    assert.doesNotMatch(src, /^["']use client["']/m);
    assert.doesNotMatch(src, /NEXT_PUBLIC_[A-Z_]*(SECRET|SERVICE)/);
    assert.doesNotMatch(src, /process\.env\.SUPABASE_SECRET_KEY/, "secrets are read only inside utils/supabase/admin.ts");
  }
});

test("no client module imports the admin boundary or the service-role client", () => {
  const roots = ["app", "components", "lib", "utils"].map((d) => path.join(ROOT, d));
  for (const file of roots.flatMap(sourceFiles)) {
    const src = readFileSync(file, "utf8");
    if (!/^\s*["']use client["']/.test(src)) continue;
    // Type-only imports are erased at compile time and never reach a bundle.
    const valueImports = src.replace(/^import\s+type\s[^;]*;$/gm, "");
    assert.doesNotMatch(
      valueImports,
      /from\s+["'](@\/lib\/admin[^"']*|@\/utils\/supabase\/admin|@\/utils\/supabase\/server)["']/,
      `${path.relative(ROOT, file)} is a client module importing a privileged server module`,
    );
  }
});

/* ──────────────────────────────────────────────────────────────
   Step 2 — factor trust (enrollment window)
   ────────────────────────────────────────────────────────────── */

test("a verified factor enrolled after the enrollment window blocks full access", async () => {
  await expectDenied({ user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: AFTER_WINDOW })] } }, "mfa_factor_untrusted");
  // One trusted + one late (possibly attacker-enrolled) factor: AMR cannot say which was used, so deny.
  await expectDenied(
    { user: { id: ADMIN_ID, factors: [verifiedFactor(), verifiedFactor({ id: USER_ID, created_at: AFTER_WINDOW })] } },
    "mfa_factor_untrusted",
  );
  await expectDenied({ user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: null })] } }, "mfa_factor_untrusted");
  await expectDenied({ user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: "not a date" })] } }, "mfa_factor_untrusted");
  // An abandoned UNVERIFIED late factor is not a second factor and does not block.
  const { deps } = fakeDeps({ user: { id: ADMIN_ID, factors: [verifiedFactor(), verifiedFactor({ id: USER_ID, status: "unverified", created_at: AFTER_WINDOW })] } });
  assert.equal((await evaluateAdminAccess(VIEW, deps)).ok, true);
  // A factor enrolled BEFORE the grant is trusted.
  const before = fakeDeps({ user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: "2025-01-01T00:00:00Z" })] } });
  assert.equal((await evaluateAdminAccess(VIEW, before.deps)).ok, true);
});

test("a membership without a parseable grant time fails closed", async () => {
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { granted_at: null })] } }, "membership_lookup_failed");
  await expectDenied({ memberships: { rows: [membership(ADMIN_ID, { granted_at: "soon" })] } }, "membership_lookup_failed");
});

/* ──────────────────────────────────────────────────────────────
   Step 2 — the /admin/mfa enrollment gate
   ────────────────────────────────────────────────────────────── */

const ENROLL_VIEW = { action: "admin.mfa.view" };

async function enrollmentStatus(overrides) {
  const { deps, calls } = fakeDeps(overrides);
  const decision = await evaluateAdminEnrollmentAccess(ENROLL_VIEW, deps);
  return { decision, calls, status: decision.ok ? decision.context.status : null };
}

test("the enrollment gate admits only active administrators and never requires MFA", async () => {
  for (const [overrides, reason] of [
    [{ claims: null }, "no_session"],
    [{ claims: claimsFor(ADMIN_ID, { role: "anon" }) }, "invalid_session"],
    [{ userId: USER_ID, claims: claimsFor(USER_ID, { aal: "aal1" }), memberships: { rows: [] } }, "not_admin"],
    [{ claims: claimsFor(ADMIN_ID, { aal: "aal1" }), memberships: { rows: [membership(ADMIN_ID, { active: false, revoked_at: "2026-01-01T00:00:00Z" })] } }, "not_admin"],
    [{ user: { id: USER_ID, factors: [] } }, "session_mismatch"],
    [{ user: { id: ADMIN_ID, banned_until: "2099-01-01T00:00:00Z", factors: [] } }, "user_banned"],
    [{ memberships: new Error("db") }, "membership_lookup_failed"],
    [{ auditFails: true }, "audit_unavailable"],
  ]) {
    const { decision, calls } = await enrollmentStatus(overrides);
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, reason);
    assert.equal("context" in decision, false);
    if (reason === "no_session" || reason === "invalid_session") assert.deepEqual(calls.memberships, []);
  }
});

test("the enrollment gate reports the administrator's MFA state truthfully", async () => {
  const recentGrant = new Date(NOW_MS - 3_600_000).toISOString();
  const aal1 = claimsFor(ADMIN_ID, { aal: "aal1", amr: [{ method: "password", timestamp: NOW_S - 60 }] });
  const unbound = { rows: [membership(ADMIN_ID, { granted_at: recentGrant, mfa_factor_id: null })] };
  const claimedHere = { rows: [invitation({ claimed_at: new Date(NOW_MS - 60_000).toISOString(), claimed_session_id: "session-abc" })] };
  const cases = [
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [] }, memberships: unbound, invitations: claimedHere }, "enroll"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [] }, memberships: unbound, invitations: { rows: [invitation()] } }, "invite_required"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [] }, memberships: unbound }, "invite_missing"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [] }, memberships: { rows: [membership(ADMIN_ID, { mfa_factor_id: null })] } }, "window_closed"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [] } }, "recovery_required"],
    [{ claims: aal1 }, "verify"],
    [{ claims: claimsFor(ADMIN_ID, { amr: [{ method: "totp", timestamp: NOW_S - ADMIN_MFA_MAX_AGE_SECONDS - 5 }] }) }, "reverify"],
    [{ claims: claimsFor(ADMIN_ID, { amr: ["password", "totp"] }) }, "unverifiable"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [verifiedFactor({ factor_type: "phone" })] } }, "unsupported"],
    [{ claims: aal1, user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: AFTER_WINDOW })] } }, "untrusted"],
    [{}, "ready"],
  ];
  for (const [overrides, expected] of cases) {
    const { status, calls } = await enrollmentStatus(overrides);
    assert.equal(status, expected);
    assert.equal(calls.audit.at(-1).result, "granted");
    assert.equal(calls.audit.at(-1).action, "admin.mfa.view");
  }
  const { decision } = await enrollmentStatus({ claims: aal1 });
  assert.deepEqual(decision.context.verifiedTotpFactorIds, [FACTOR_ID]);
});

test("requireAdminConsole: 404 for everyone except an administrator who only needs MFA", async () => {
  const is404 = (error) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(String(error?.digest ?? error?.message));
  const isMfaRedirect = (error) => /NEXT_REDIRECT;[^;]*;\/admin\/mfa;/.test(String(error?.digest));

  // Ordinary users, anonymous callers and revoked admins: identical 404.
  for (const overrides of [
    { claims: null },
    { userId: USER_ID, claims: claimsFor(USER_ID, { aal: "aal1" }), memberships: { rows: [] } },
    { userId: USER_ID, memberships: { rows: [] } },
    { claims: claimsFor(ADMIN_ID, { aal: "aal1" }), memberships: { rows: [membership(ADMIN_ID, { active: false, revoked_at: "2026-01-01T00:00:00Z" })] } },
    { memberships: new Error("db") },
  ]) {
    await assert.rejects(requireAdminConsole(VIEW, fakeDeps(overrides).deps), is404);
  }
  // Active admin lacking usable MFA: sent to /admin/mfa.
  for (const overrides of [
    { claims: claimsFor(ADMIN_ID, { aal: "aal1" }) },
    { claims: claimsFor(ADMIN_ID, { amr: [{ method: "totp", timestamp: NOW_S - ADMIN_MFA_MAX_AGE_SECONDS - 5 }] }) },
    { user: { id: ADMIN_ID, factors: [verifiedFactor({ created_at: AFTER_WINDOW })] } },
    { claims: claimsFor(ADMIN_ID, { aal: "aal1" }), user: { id: ADMIN_ID, factors: [] } },
    { memberships: { rows: [membership(ADMIN_ID, { mfa_factor_id: null })] } },
  ]) {
    await assert.rejects(requireAdminConsole(VIEW, fakeDeps(overrides).deps), isMfaRedirect);
  }
  assert.equal((await requireAdminConsole(VIEW, fakeDeps().deps)).role, "viewer");
});

test("enrollment page/action guards deny non-administrators", async () => {
  await assert.rejects(requireAdminEnrollmentPage(ENROLL_VIEW, fakeDeps({ userId: USER_ID, memberships: { rows: [] } }).deps), (error) =>
    /NEXT_HTTP_ERROR_FALLBACK;404/.test(String(error?.digest)),
  );
  await assert.rejects(requireAdminEnrollmentAction(ENROLL_VIEW, fakeDeps({ claims: null }).deps), { message: "admin_access_denied" });
  assert.equal((await requireAdminEnrollmentAction(ENROLL_VIEW, fakeDeps().deps)).status, "ready");
});

/* ──────────────────────────────────────────────────────────────
   Step 2 — MFA operations
   ────────────────────────────────────────────────────────────── */

const NEW_FACTOR = "44444444-4444-4444-8444-444444444444";
const STALE_FACTOR = "55555555-5555-4555-8555-555555555555";

function mfaHarness({ factors = [], enrollResult, verifyResult = true, allow = true, rateLimitThrows = false, claimResult = "claimed", bindResult = "bound" } = {}) {
  const calls = { list: 0, enroll: [], unenroll: [], verify: [], rate: [], audit: [] };
  const client = {
    async listFactors() {
      calls.list += 1;
      return factors;
    },
    async enrollTotp(name) {
      calls.enroll.push(name);
      return enrollResult === undefined ? { id: NEW_FACTOR, qrCode: "data:image/svg+xml;utf-8,<svg/>", secret: "JBSWY3DPEHPK3PXP" } : enrollResult;
    },
    async unenroll(id) {
      calls.unenroll.push(id);
      return true;
    },
    async challengeAndVerify(id, code) {
      calls.verify.push([id, code]);
      return verifyResult;
    },
  };
  calls.claim = [];
  calls.bind = [];
  const deps = {
    mfa: async () => client,
    async claimInvitation(userId, codeHash, sessionId) {
      calls.claim.push([userId, codeHash, sessionId]);
      if (claimResult instanceof Error) throw claimResult;
      return claimResult;
    },
    async bindInvitation(userId, sessionId, factorId) {
      calls.bind.push([userId, sessionId, factorId]);
      if (bindResult instanceof Error) throw bindResult;
      return bindResult;
    },
    async consumeRateLimit(userId, bucket) {
      calls.rate.push([userId, bucket]);
      if (rateLimitThrows) throw new Error("limiter down");
      return allow;
    },
    auditWriter: () => ({ from: () => ({ insert: async (row) => (calls.audit.push(row), { error: null }) }) }),
    now: () => NOW_MS,
  };
  return { deps, calls };
}

const ctx = (status, overrides = {}) => ({
  userId: ADMIN_ID,
  role: "viewer",
  sessionId: "session-abc",
  status,
  verifiedTotpFactorIds: [FACTOR_ID],
  requestId: REQUEST_ID,
  ...overrides,
});

test("enrollment only starts in the enroll state and clears only the caller's unverified TOTP factors", async () => {
  const { deps, calls } = mfaHarness({
    factors: [
      { id: STALE_FACTOR, factorType: "totp", status: "unverified" },
      { id: "66666666-6666-4666-8666-666666666666", factorType: "phone", status: "unverified" },
    ],
  });
  const result = await startAdminTotpEnrollment(ctx("enroll"), deps);
  assert.deepEqual(result, { ok: true, factorId: NEW_FACTOR, qrCode: "data:image/svg+xml;utf-8,<svg/>", secret: "JBSWY3DPEHPK3PXP" });
  assert.deepEqual(calls.unenroll, [STALE_FACTOR]);
  assert.deepEqual(calls.rate, [[ADMIN_ID, "admin_mfa_enroll"]]);
  assert.equal(calls.audit.length, 1);
  assert.doesNotMatch(JSON.stringify(calls.audit), /JBSWY3DPEHPK3PXP|svg/, "the secret and QR code are never audited");

  for (const status of ["verify", "reverify", "window_closed", "untrusted", "unverifiable", "unsupported", "ready"]) {
    const blocked = mfaHarness();
    assert.deepEqual(await startAdminTotpEnrollment(ctx(status), blocked.deps), { ok: false, error: "not_allowed" });
    assert.deepEqual(blocked.calls.enroll, []);
  }

  const already = mfaHarness({ factors: [{ id: FACTOR_ID, factorType: "totp", status: "verified" }] });
  assert.deepEqual(await startAdminTotpEnrollment(ctx("enroll"), already.deps), { ok: false, error: "not_allowed" });
  assert.deepEqual(already.calls.unenroll, [], "a verified factor is never removed");

  const nonSvg = mfaHarness({ enrollResult: { id: NEW_FACTOR, qrCode: "javascript:alert(1)", secret: "S" } });
  assert.equal((await startAdminTotpEnrollment(ctx("enroll"), nonSvg.deps)).qrCode, null, "only an SVG data URI is passed to <img>");
});

test("MFA attempts are rate limited and the limiter fails closed", async () => {
  for (const harness of [mfaHarness({ allow: false }), mfaHarness({ rateLimitThrows: true })]) {
    assert.deepEqual(await startAdminTotpEnrollment(ctx("enroll"), harness.deps), { ok: false, error: "rate_limited" });
    assert.deepEqual(await verifyAdminTotp(ctx("verify"), { factorId: FACTOR_ID, code: "123456" }, harness.deps), {
      ok: false,
      error: "rate_limited",
    });
    assert.deepEqual(harness.calls.enroll, []);
    assert.deepEqual(harness.calls.verify, []);
  }
});

test("verification accepts only a 6-digit code for the caller's own factor in the expected state", async () => {
  const own = { id: FACTOR_ID, factorType: "totp", status: "verified" };
  for (const input of [
    { factorId: FACTOR_ID, code: "12345" },
    { factorId: FACTOR_ID, code: "abcdef" },
    { factorId: FACTOR_ID, code: 123456 },
    { factorId: "not-a-uuid", code: "123456" },
  ]) {
    const harness = mfaHarness({ factors: [own] });
    assert.deepEqual(await verifyAdminTotp(ctx("verify"), input, harness.deps), { ok: false, error: "invalid_code" });
    assert.deepEqual(harness.calls.rate, [], "malformed input does not even consume a rate-limit unit");
  }

  // A factor that is not the caller's own (not in their factor list) is refused.
  const foreign = mfaHarness({ factors: [own] });
  assert.deepEqual(await verifyAdminTotp(ctx("verify"), { factorId: USER_ID, code: "123456" }, foreign.deps), { ok: false, error: "not_allowed" });
  assert.deepEqual(foreign.calls.verify, []);

  // Enrollment verifies an UNVERIFIED factor; step-up verifies a VERIFIED one.
  const wrongState = mfaHarness({ factors: [own] });
  assert.deepEqual(await verifyAdminTotp(ctx("enroll"), { factorId: FACTOR_ID, code: "123456" }, wrongState.deps), { ok: false, error: "not_allowed" });

  for (const status of ["window_closed", "untrusted", "unverifiable", "unsupported", "ready"]) {
    const blocked = mfaHarness({ factors: [own] });
    assert.deepEqual(await verifyAdminTotp(ctx(status), { factorId: FACTOR_ID, code: "123456" }, blocked.deps), { ok: false, error: "not_allowed" });
    assert.deepEqual(blocked.calls.verify, []);
  }

  const rejected = mfaHarness({ factors: [own], verifyResult: false });
  assert.deepEqual(await verifyAdminTotp(ctx("verify"), { factorId: FACTOR_ID, code: "123 456" }, rejected.deps), { ok: false, error: "rejected" });
  assert.deepEqual(rejected.calls.verify, [[FACTOR_ID, "123456"]]);
  assert.equal(rejected.calls.audit.at(-1).reason, "code_rejected");

  const ok = mfaHarness({ factors: [{ id: NEW_FACTOR, factorType: "totp", status: "unverified" }] });
  assert.deepEqual(await verifyAdminTotp(ctx("enroll"), { factorId: NEW_FACTOR, code: "654321" }, ok.deps), { ok: true });
  assert.deepEqual(ok.calls.rate, [[ADMIN_ID, "admin_mfa_verify"]]);
  assert.doesNotMatch(JSON.stringify(ok.calls.audit), /654321/, "submitted codes are never audited");
});

/* ──────────────────────────────────────────────────────────────
   Step 2 — audit-log maintenance (migration 0119)
   ────────────────────────────────────────────────────────────── */

test("migration 0119: owner-only, retention-floored purge records itself; app roles cannot purge", async () => {
  const { db } = await createSupabaseLite();
  await db.exec(`
    insert into public.admin_audit_events (occurred_at, action, result) values
      (now() - interval '500 days', 'admin.overview.view', 'granted'),
      (now() - interval '450 days', 'admin.users.view', 'denied'),
      (now() - interval '10 days', 'admin.mara.view', 'granted');
  `);

  for (const role of ["anon", "authenticated", "service_role"]) {
    await rejectsWith(
      asRole(db, role, `select public.admin_audit_events_purge_before(now() - interval '420 days', 'x', 'y')`),
      /permission denied/,
    );
    // Setting the maintenance flag by hand grants nothing without DELETE privilege.
    await db.query(`select set_config('voom.admin_audit_maintenance', 'retention_purge', false)`);
    await rejectsWith(asRole(db, role, `delete from public.admin_audit_events`), /permission denied/);
    await db.query(`select set_config('voom.admin_audit_maintenance', '', false)`);
  }

  await rejectsWith(db.query(`select public.admin_audit_events_purge_before(now() - interval '30 days', 'owner', 'too soon')`), /admin_audit_retention_floor/);
  await rejectsWith(db.query(`select public.admin_audit_events_purge_before(now() - interval '420 days', ' ', 'r')`), /requires_operator_and_reason/);
  await rejectsWith(db.query(`select public.admin_audit_events_purge_before(now() - interval '420 days', 'owner', '')`), /requires_operator_and_reason/);

  // Even the owner cannot delete recent rows by setting the flag directly.
  await rejectsWith(
    db.exec(`begin; select set_config('voom.admin_audit_maintenance', 'retention_purge', true); delete from public.admin_audit_events where action = 'admin.mara.view'; commit;`),
    /admin_audit_events_append_only/,
  );
  await db.exec("rollback").catch(() => {});

  const purged = await db.query(`select public.admin_audit_events_purge_before(now() - interval '420 days', 'owner', 'annual retention') as n`);
  assert.equal(Number(purged.rows[0].n), 2);
  const remaining = await db.query(`select action, reason, metadata from public.admin_audit_events order by id`);
  assert.deepEqual(remaining.rows.map((row) => row.action), ["admin.mara.view", "admin.audit.purge"]);
  const purgeEvent = remaining.rows[1];
  assert.equal(purgeEvent.reason, "retention");
  assert.equal(purgeEvent.metadata.count, 2);
  assert.equal(purgeEvent.metadata.operator, "owner");

  // The flag is cleared after the purge; UPDATE and TRUNCATE stay forbidden.
  await rejectsWith(db.query(`delete from public.admin_audit_events`), /admin_audit_events_append_only/);
  await rejectsWith(db.query(`update public.admin_audit_events set reason = null`), /admin_audit_events_append_only/);
  await rejectsWith(db.query(`truncate public.admin_audit_events`), /admin_audit_events_append_only/);
  await db.close();
});

/* ──────────────────────────────────────────────────────────────
   Step 2 — every admin entry point is guarded
   ────────────────────────────────────────────────────────────── */

function adminRouteFiles() {
  return sourceFiles(path.join(ROOT, "app/admin")).map((file) => path.relative(ROOT, file));
}

test("every admin page and layout authorizes before rendering anything", () => {
  const files = adminRouteFiles().filter((file) => /\/(page|layout)\.tsx$/.test(file));
  const consoleFiles = files.filter((file) => file.includes("(console)"));
  assert.equal(consoleFiles.filter((file) => file.endsWith("page.tsx")).length, 10, "six console sections, the account page, and the operators-only team and Creative Studio pages");
  for (const file of files) {
    const src = readFileSync(path.join(ROOT, file), "utf8");
    const body = src.slice(src.indexOf("export default async function"));
    assert.ok(body.length > 0, `${file} must be an async server component`);
    const firstAwait = body.match(/await\s+([A-Za-z]+)\(/);
    const expected = file.includes("(console)") ? "requireAdminConsole" : "requireAdminEnrollmentPage";
    assert.equal(firstAwait?.[1], expected, `${file}: the first awaited call must be ${expected}`);
    assert.doesNotMatch(src, /^["']use client["']/m, `${file} must be a server component`);
    assert.doesNotMatch(src, /createAdminClient|utils\/supabase\/admin|\.from\(/, `${file} must not read data directly`);
    if (src.includes("defaultReportSource(")) {
      assert.ok(src.indexOf(`${expected}(`) < src.indexOf("defaultReportSource("), `${file}: authorization must precede any data source`);
      assert.ok(src.indexOf(`${expected}(`) < src.indexOf("getBusinessDirectory(") || !src.includes("getBusinessDirectory("), file);
    }
  }
  const sectionPages = consoleFiles.filter((file) => file.endsWith("page.tsx"));
  const actions = sectionPages.map((file) => readFileSync(path.join(ROOT, file), "utf8").match(/adminSection\("([a-z]+)"\)\.action|action: "admin\.(account|team|creative_studio|creative_studio\.film)(?:\.view)?"/)?.slice(1).find(Boolean));
  assert.deepEqual(actions.sort(), ["account", "creative_studio", "creative_studio.film", "health", "mara", "overview", "plans", "publishing", "team", "users"], "each page audits its own section action");
  const team = readFileSync(path.join(ROOT, consoleFiles.find((file) => file.endsWith("team/page.tsx"))), "utf8");
  assert.match(team, /await requireAdminConsole\(\{ action: "admin\.team\.view", operatorOnly: true \}\)/, "who the administrators are is for operators only");
  for (const file of consoleFiles.filter((name) => /creative-studio.*page\.tsx$/.test(name))) {
    const lab = readFileSync(path.join(ROOT, file), "utf8"), gate = file.includes("[productionId]") ? "!creativeLabAvailable()" : "!studioAvailable()"; // Staff films never exist in Production.
    assert.match(lab, /await requireAdminConsole\(\{ action: "[a-z_.]+", operatorOnly: true/, `${file}: operators only`);
    assert.ok(lab.indexOf(gate) > 0 && lab.indexOf(gate) < lab.search(/await (?:loadStudioHome|loadFilmView)\(|\{await loadStudioHome\(/), `${file}: absent unless switched on`);
  }
});

test("every admin Server Action re-authorizes as its first step", () => {
  const files = adminRouteFiles().filter((file) => /actions\.ts$/.test(file));
  assert.ok(files.length >= 1);
  for (const file of files) {
    const src = readFileSync(path.join(ROOT, file), "utf8");
    assert.match(src, /^"use server";/);
    const fns = src.split(/export async function /).slice(1);
    assert.ok(fns.length >= 2);
    for (const fn of fns) {
      const firstAwait = fn.match(/await\s+([A-Za-z]+)\(/);
      const guard = file.includes("(console)") ? "requireAdminAction" : "requireAdminEnrollmentAction";
      assert.equal(firstAwait?.[1], guard, `${file}: ${fn.slice(0, 40)} must authorize first`);
      if (!file.includes("(console)")) continue;
      const [call] = fn.match(/requireAdminAction\(\{[^;]*\}\);/) ?? [""];
      assert.match(call, /operator: true/, `${file}: a change needs the operator role, not just console access`);
      assert.match(call, /metadata: \{ stage: "requested" \}/, `${file}: the attempt is recorded before anything changes`);
      const access = file.includes("creative-studio") ? "defaultStudioDeps(" : "defaultOperationDeps(";
      assert.ok(fn.includes(access) && fn.indexOf("requireAdminAction(") < fn.indexOf(access), `${file}: no database access before authorization`);
    }
  }
});

test("there are no admin route handlers, and the only actions are MFA, the operator's account changes and the Creative Studio", () => {
  const files = adminRouteFiles();
  assert.deepEqual(files.filter((file) => /route\.ts$/.test(file)), [], "no /admin route handlers yet");
  assert.deepEqual(files.filter((file) => /actions\.ts$/.test(file)), ["app/admin/(console)/creative-studio/actions.ts", "app/admin/(console)/users/[businessId]/actions.ts", "app/admin/mfa/actions.ts"], "no other action surface");
  const changes = readFileSync(path.join(ROOT, "app/admin/(console)/users/[businessId]/actions.ts"), "utf8");
  assert.deepEqual([...changes.matchAll(/export (?:async function|const) (\w+)/g)].map((match) => match[1]), ["changeAccountBilling", "recoverAccountJob"]);
  const studio = readFileSync(path.join(ROOT, "app/admin/(console)/creative-studio/actions.ts"), "utf8");
  assert.deepEqual([...studio.matchAll(/export (?:async function|const) (\w+)/g)].map((match) => match[1]), ["startFilm", "continueFilm", "approvePlan", "resumeFilm", "recutFilm", "copyFilm", "handInFilm", "stopStudio", "restartStudio", "giveFilms", "takeFilms", "openBudget", "closeBudget"]);
  for (const file of sourceFiles(path.join(ROOT, "components/admin"))) {
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /\b(insert|update|upsert|delete)\(/, `${path.relative(ROOT, file)} contains no data mutation`);
  }
});
