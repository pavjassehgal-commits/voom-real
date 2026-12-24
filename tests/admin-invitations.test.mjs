/**
 * Admin Phase 1 — Step 4: invitations, authenticator binding and attacks.
 *
 * WHAT THIS FILE PINS
 *   App layer (lib/admin/authorization.ts, lib/admin/mfa.ts):
 *     - membership alone never allows MFA enrollment: an invitation must be
 *       claimed by THIS session first;
 *     - an authenticator the person added themselves (outside the invitation
 *       flow) never authorizes, and any extra verified factor blocks access;
 *     - invitation codes are normalized, rate limited (fail-closed), hashed
 *       before leaving the app, and never audited;
 *     - a verified-but-unbindable factor is removed and refused.
 *   Database layer (REAL migration 0120 on PGlite, with a stand-in for
 *   Supabase's auth.mfa_factors):
 *     - only a hash is stored; the app role cannot read it;
 *     - issuing never creates a membership; it is owner-only;
 *     - expired, replayed, brute-forced, cross-session and revoked
 *       invitations fail; binding happens once and can never be changed;
 *     - recovery is owner-only revoke + re-grant + new invitation;
 *     - customer RLS is unchanged: a customer still sees only their business.
 */

import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

// Bare ESM cannot resolve Next's extensionless subpath entries.
const NEXT_ENTRIES = { "next/navigation": "navigation.js", "next/headers": "headers.js" };
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in NEXT_ENTRIES) return { url: new URL(`../node_modules/next/${NEXT_ENTRIES[specifier]}`, import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { evaluateAdminAccess, evaluateAdminEnrollmentAccess } = await import("../lib/admin/authorization.ts");
const { claimAdminInvitation, startAdminTotpEnrollment, verifyAdminTotp, normalizeInvitationCode, hashInvitationCode } = await import(
  "../lib/admin/mfa.ts"
);

const NOW_MS = Date.UTC(2026, 9, 10, 12, 0, 0);
const NOW_S = NOW_MS / 1000;
const ADMIN = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const BOUND = "33333333-3333-4333-8333-333333333333";
const ROGUE = "44444444-4444-4444-8444-444444444444";
const SESSION = "session-abc";
const recent = (ms) => new Date(NOW_MS - ms).toISOString();

/* ──────────────────────────────────────────────────────────────
   App layer
   ────────────────────────────────────────────────────────────── */

function deps({ aal = "aal2", factors, membership = {}, invitations = { rows: [] }, sessionId = SESSION } = {}) {
  const audit = [];
  return {
    audit,
    deps: {
      getClaims: async () => ({
        sub: ADMIN,
        role: "authenticated",
        aal,
        amr: aal === "aal2" ? [{ method: "totp", timestamp: NOW_S - 60 }] : [{ method: "password", timestamp: NOW_S - 60 }],
        exp: NOW_S + 3600,
        session_id: sessionId,
      }),
      getUser: async () => ({ id: ADMIN, factors: factors ?? [{ id: BOUND, factor_type: "totp", status: "verified", created_at: recent(9 * 86_400_000) }] }),
      findActiveMemberships: async () => ({
        rows: [{ id: "m-1", user_id: ADMIN, role: "viewer", active: true, revoked_at: null, granted_at: recent(10 * 86_400_000), mfa_factor_id: BOUND, ...membership }],
      }),
      findPendingInvitations: async () => invitations,
      auditWriter: () => ({ from: () => ({ insert: async (row) => (audit.push(row), { error: null }) }) }),
      recordDenial: async (row) => void audit.push(row),
      now: () => NOW_MS,
      requestId: () => "req-1",
    },
  };
}

const VIEW = { action: "admin.overview.view" };

test("an authenticator the person enrolled outside the invitation flow never authorizes", async () => {
  // Membership granted, Supabase MFA enrolled directly via the Auth API (AAL2), but nothing bound.
  const { deps: d } = deps({ membership: { mfa_factor_id: null }, factors: [{ id: ROGUE, factor_type: "totp", status: "verified", created_at: recent(3_600_000) }] });
  const decision = await evaluateAdminAccess(VIEW, d);
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, "mfa_not_bound");
});

test("authenticator replacement: any extra or substitute verified factor blocks access", async () => {
  const bound = { id: BOUND, factor_type: "totp", status: "verified", created_at: recent(9 * 86_400_000) };
  const rogue = { id: ROGUE, factor_type: "totp", status: "verified", created_at: recent(3_600_000) };
  for (const [factors, reason] of [
    [[bound, rogue], "mfa_factor_untrusted"],
    [[rogue], "mfa_factor_untrusted"],
    [[{ ...bound, status: "unverified" }], "mfa_factor_missing"],
  ]) {
    const decision = await evaluateAdminAccess(VIEW, deps({ factors }).deps);
    assert.equal(decision.reason, reason);
  }
  // The bound factor alone is the only path in.
  assert.equal((await evaluateAdminAccess(VIEW, deps().deps)).ok, true);
  // A corrupt binding fails closed.
  assert.equal((await evaluateAdminAccess(VIEW, deps({ membership: { mfa_factor_id: "not-a-uuid" } }).deps)).reason, "membership_lookup_failed");
});

test("enrollment state follows the invitation; a claim belongs to one session for 15 minutes", async () => {
  const unbound = { mfa_factor_id: null, granted_at: recent(3_600_000) };
  const status = async (invitations, sessionId = SESSION) =>
    (await evaluateAdminEnrollmentAccess({ action: "admin.mfa.view" }, deps({ aal: "aal1", factors: [], membership: unbound, invitations, sessionId }).deps)).context?.status;
  const inv = (overrides = {}) => ({ rows: [{ expires_at: new Date(NOW_MS + 3_600_000).toISOString(), failed_attempts: 0, claimed_at: null, claimed_session_id: null, ...overrides }] });

  assert.equal(await status({ rows: [] }), "invite_missing");
  assert.equal(await status(inv()), "invite_required");
  assert.equal(await status(inv({ claimed_at: recent(60_000), claimed_session_id: SESSION })), "enroll");
  assert.equal(await status(inv({ claimed_at: recent(60_000), claimed_session_id: "someone-elses-session" })), "invite_required", "a claim cannot be used from another session");
  assert.equal(await status(inv({ claimed_at: recent(16 * 60_000), claimed_session_id: SESSION })), "invite_required", "claims expire after 15 minutes");
  assert.equal(await status(inv({ expires_at: recent(1) })), "invite_missing", "expired invitation");
  assert.equal(await status(inv({ failed_attempts: 5 })), "invite_locked");
  const broken = await evaluateAdminEnrollmentAccess({ action: "admin.mfa.view" }, deps({ aal: "aal1", factors: [], membership: unbound, invitations: { error: true } }).deps);
  assert.equal(broken.ok, false, "an invitation lookup failure fails closed");
});

function harness({ claimResult = "claimed", bindResult = "bound", allow = true, verify = true } = {}) {
  const calls = { claim: [], bind: [], enroll: [], unenroll: [], audit: [], rate: [] };
  return {
    calls,
    deps: {
      mfa: async () => ({
        listFactors: async () => [{ id: BOUND, factorType: "totp", status: "unverified" }],
        enrollTotp: async (name) => (calls.enroll.push(name), { id: BOUND, qrCode: "data:image/svg+xml;utf-8,<svg/>", secret: "S" }),
        unenroll: async (id) => (calls.unenroll.push(id), true),
        challengeAndVerify: async () => verify,
      }),
      claimInvitation: async (...args) => (calls.claim.push(args), claimResult),
      bindInvitation: async (...args) => {
        calls.bind.push(args);
        if (bindResult instanceof Error) throw bindResult;
        return bindResult;
      },
      consumeRateLimit: async (...args) => (calls.rate.push(args), allow),
      auditWriter: () => ({ from: () => ({ insert: async (row) => (calls.audit.push(row), { error: null }) }) }),
      now: () => NOW_MS,
    },
  };
}
const ctx = (status) => ({ userId: ADMIN, role: "viewer", sessionId: SESSION, status, verifiedTotpFactorIds: [], requestId: "req-1" });
const CODE = "0123456789abcdef".repeat(4);

test("membership alone cannot start MFA enrollment", async () => {
  for (const status of ["invite_required", "invite_missing", "invite_locked", "window_closed", "recovery_required", "untrusted"]) {
    const h = harness();
    assert.deepEqual(await startAdminTotpEnrollment(ctx(status), h.deps), { ok: false, error: "not_allowed" }, status);
    assert.deepEqual(h.calls.enroll, []);
  }
});

test("invitation codes are normalized, hashed before leaving the app and never audited", async () => {
  assert.equal(normalizeInvitationCode(CODE.toUpperCase().replace(/(.{4})/g, "$1-")), CODE);
  assert.equal(normalizeInvitationCode(` ${CODE} `), CODE);
  for (const bad of [CODE.slice(1), `${CODE}0`, "z".repeat(64), 42, null, "x".repeat(500)]) assert.equal(normalizeInvitationCode(bad), null);

  const h = harness();
  assert.deepEqual(await claimAdminInvitation(ctx("invite_required"), { code: CODE }, h.deps), { ok: true });
  assert.deepEqual(h.calls.claim, [[ADMIN, createHash("sha256").update(CODE).digest("hex"), SESSION]]);
  assert.equal(hashInvitationCode(CODE), h.calls.claim[0][1]);
  assert.ok(!JSON.stringify(h.calls.audit).includes(CODE), "the code is never audited");
  assert.ok(!JSON.stringify(h.calls.audit).includes(h.calls.claim[0][1]), "nor is its hash");
});

test("claims are refused outside invite_required, rate limited fail-closed, and map DB outcomes", async () => {
  const notClaimable = harness();
  assert.deepEqual(await claimAdminInvitation(ctx("enroll"), { code: CODE }, notClaimable.deps), { ok: false, error: "not_allowed" });
  assert.deepEqual(notClaimable.calls.claim, []);

  const limited = harness({ allow: false });
  assert.deepEqual(await claimAdminInvitation(ctx("invite_required"), { code: CODE }, limited.deps), { ok: false, error: "rate_limited" });
  assert.deepEqual(limited.calls.claim, []);

  const malformed = harness();
  assert.deepEqual(await claimAdminInvitation(ctx("invite_required"), { code: "guess" }, malformed.deps), { ok: false, error: "invalid_invitation_format" });
  assert.deepEqual(malformed.calls.rate, [], "malformed input never reaches the limiter or database");

  for (const [db, error] of [
    ["invalid_code", "invalid_invitation"],
    ["expired", "invitation_expired"],
    ["locked", "invitation_locked"],
    ["no_invitation", "invitation_missing"],
    ["not_eligible", "not_allowed"],
    ["something_new", "unavailable"],
  ]) {
    assert.deepEqual(await claimAdminInvitation(ctx("invite_required"), { code: CODE }, harness({ claimResult: db }).deps), { ok: false, error });
  }
});

test("a verified authenticator that cannot be bound is removed and refused", async () => {
  for (const bindResult of ["other_factor_present", "claim_expired", "factor_not_eligible", new Error("db down")]) {
    const h = harness({ bindResult });
    assert.deepEqual(await verifyAdminTotp(ctx("enroll"), { factorId: BOUND, code: "123456" }, h.deps), { ok: false, error: "binding_failed" });
    assert.deepEqual(h.calls.unenroll, [BOUND]);
  }
  const ok = harness();
  assert.deepEqual(await verifyAdminTotp(ctx("enroll"), { factorId: BOUND, code: "123456" }, ok.deps), { ok: true });
  assert.deepEqual(ok.calls.bind, [[ADMIN, SESSION, BOUND]]);
  assert.deepEqual(ok.calls.unenroll, []);
});

/* ──────────────────────────────────────────────────────────────
   Database layer — migration 0120
   ────────────────────────────────────────────────────────────── */

const sha = (code) => createHash("sha256").update(code).digest("hex");

async function rejects(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.match(String(error?.message), pattern);
    return true;
  });
}

async function as(db, role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
}

async function database() {
  const { db } = await createSupabaseLite();
  // Stand-in for Supabase Auth's factor table (same columns the function reads).
  await db.exec(`create table if not exists auth.mfa_factors (
    id uuid primary key, user_id uuid not null, factor_type text not null, status text not null, created_at timestamptz not null default now())`);
  await db.query("insert into auth.users (id, email) values ($1, 'admin@example.com'), ($2, 'other@example.com')", [ADMIN, OTHER]);
  return db;
}

const grant = (db, userId = ADMIN) => db.query(`insert into public.admin_memberships (user_id, role, granted_by) values ($1, 'viewer', 'owner') returning id`, [userId]);
const issue = async (db, userId = ADMIN, ttl = 24) =>
  (await db.query(`select * from public.admin_issue_invitation($1, 'owner', 'first admin', $2)`, [userId, ttl])).rows[0];
const claim = async (db, code, session = SESSION, userId = ADMIN) =>
  (await as(db, "service_role", `select public.admin_claim_invitation($1, $2, $3) as r`, [userId, sha(code), session])).rows[0].r;
const bind = async (db, factor, session = SESSION, userId = ADMIN) =>
  (await as(db, "service_role", `select public.admin_bind_invitation($1, $2, $3) as r`, [userId, session, factor])).rows[0].r;
const addFactor = (db, id, { userId = ADMIN, status = "verified", type = "totp", created = "now()" } = {}) =>
  db.query(`insert into auth.mfa_factors (id, user_id, factor_type, status, created_at) values ($1, $2, $3, $4, ${created})`, [id, userId, type, status]);

test("0120: issuing is owner-only, never creates a membership, and stores only a hash", async () => {
  const db = await database();
  await rejects(issue(db), /admin_invitation_requires_active_membership/);
  assert.equal((await db.query("select count(*)::int n from public.admin_memberships")).rows[0].n, 0, "no automatic grant");

  await grant(db);
  for (const role of ["anon", "authenticated", "service_role"]) {
    await rejects(as(db, role, `select * from public.admin_issue_invitation($1, 'x', 'y', 24)`, [ADMIN]), /permission denied/);
  }
  await rejects(issue(db, ADMIN, 0), /ttl_out_of_range/);
  await rejects(issue(db, ADMIN, 73), /ttl_out_of_range/);

  const first = await issue(db);
  assert.match(first.invitation_code, /^[0-9a-f]{64}$/);
  const stored = (await db.query("select row_to_json(i)::text as j, code_hash from public.admin_invitations i")).rows[0];
  assert.equal(stored.code_hash, sha(first.invitation_code));
  assert.ok(!stored.j.includes(first.invitation_code), "the plaintext code is stored nowhere");

  const second = await issue(db);
  const rows = (await db.query("select id, revoked_at is not null as revoked, revoke_reason from public.admin_invitations order by created_at, revoked_at nulls last")).rows;
  assert.equal(rows.filter((row) => !row.revoked).length, 1, "issuing again supersedes the previous invitation");
  assert.equal(await claim(db, first.invitation_code), "invalid_code", "a superseded code is dead");
  assert.equal(await claim(db, second.invitation_code), "claimed");
  await db.close();
});

test("0120: the app role reads invitation state but never the hash, and cannot write", async () => {
  const db = await database();
  await grant(db);
  await issue(db);
  const visible = await as(db, "service_role", "select id, expires_at, failed_attempts, claimed_at, claimed_session_id from public.admin_invitations where user_id = $1", [ADMIN]);
  assert.equal(visible.rows.length, 1);
  await rejects(as(db, "service_role", "select code_hash from public.admin_invitations"), /permission denied/);
  await rejects(as(db, "service_role", "update public.admin_invitations set failed_attempts = 0"), /permission denied/);
  await rejects(as(db, "service_role", "delete from public.admin_invitations"), /permission denied/);
  await rejects(as(db, "service_role", "update public.admin_memberships set mfa_factor_id = $1", [ROGUE]), /permission denied/);
  for (const role of ["anon", "authenticated"]) {
    await rejects(as(db, role, "select id from public.admin_invitations"), /permission denied/);
    await rejects(as(db, role, `select public.admin_claim_invitation($1, $2, 's')`, [ADMIN, sha("x")]), /permission denied/);
    await rejects(as(db, role, `select public.admin_bind_invitation($1, 's', $2)`, [ADMIN, BOUND]), /permission denied/);
  }
  await db.exec("grant usage on sequence public.admin_audit_events_id_seq to anon"); // simulate Supabase default privileges…
  await db.exec(readFileSync(new URL("../supabase/migrations/0120_admin_invitations.sql", import.meta.url), "utf8").match(/revoke all on sequence[^;]*;/)[0]); // …then 0120's revoke
  await rejects(as(db, "anon", "select nextval('public.admin_audit_events_id_seq')"), /permission denied/);
  for (const fn of ["admin_revoke_membership($1, 'x', 'y')", "admin_revoke_invitation($1, 'x', 'y')"]) {
    await rejects(as(db, "service_role", `select public.${fn}`, [ADMIN]), /permission denied/);
  }
  await db.close();
});

test("0120: brute force locks the invitation; expired invitations cannot be claimed", async () => {
  const db = await database();
  await grant(db);
  const { invitation_code: code } = await issue(db);
  for (let i = 1; i <= 4; i += 1) assert.equal(await claim(db, `wrong-${i}`), "invalid_code");
  assert.equal(await claim(db, "wrong-5"), "locked");
  assert.equal(await claim(db, code), "locked", "even the right code is refused once locked");

  const db2 = await database();
  const membership = (await grant(db2)).rows[0].id;
  const code2 = "f".repeat(64);
  await db2.query(
    `insert into public.admin_invitations (membership_id, user_id, code_hash, issued_by, created_at, expires_at) values ($1, $2, $3, 'owner', now() - interval '2 hours', now() - interval '1 hour')`,
    [membership, ADMIN, sha(code2)],
  );
  assert.equal(await claim(db2, code2), "expired");
  await db.close();
  await db2.close();
});

test("0120: binding requires this session's fresh claim and a verified TOTP factor that is the only one", async () => {
  const db = await database();
  await grant(db);
  const { invitation_code: code } = await issue(db);

  await addFactor(db, BOUND, { created: "now() - interval '1 minute'" });
  assert.equal(await bind(db, BOUND), "no_claim", "no claim yet");
  assert.equal(await claim(db, code), "claimed");
  assert.equal(await bind(db, BOUND, "another-session"), "no_claim", "a claim is bound to its session");
  assert.equal(await bind(db, BOUND), "factor_not_eligible", "factor created before the claim");

  await db.query("delete from auth.mfa_factors");
  await addFactor(db, BOUND, { status: "unverified" });
  assert.equal(await bind(db, BOUND), "factor_not_eligible", "unverified factor");
  await db.query("update auth.mfa_factors set status = 'verified', user_id = $1", [OTHER]);
  assert.equal(await bind(db, BOUND), "factor_not_eligible", "someone else's factor");
  await db.query("update auth.mfa_factors set user_id = $1, factor_type = 'phone'", [ADMIN]);
  assert.equal(await bind(db, BOUND), "factor_not_eligible", "non-TOTP factor");
  await db.query("update auth.mfa_factors set factor_type = 'totp'");
  await addFactor(db, ROGUE);
  assert.equal(await bind(db, BOUND), "other_factor_present", "a second verified factor blocks binding");
  await db.query("delete from auth.mfa_factors where id = $1", [ROGUE]);

  await db.query("update public.admin_invitations set claimed_at = now() - interval '20 minutes'");
  assert.equal(await bind(db, BOUND), "claim_expired");
  await db.query("update public.admin_invitations set claimed_at = now()");

  assert.equal(await bind(db, BOUND), "bound");
  const m = (await db.query("select mfa_factor_id, mfa_bound_at is not null as bound from public.admin_memberships")).rows[0];
  assert.deepEqual(m, { mfa_factor_id: BOUND, bound: true });
  assert.equal((await db.query("select count(*)::int n from public.admin_audit_events where action = 'admin.invitation.redeem'")).rows[0].n, 1);
  await db.close();
});

test("0120: a redeemed invitation cannot be replayed and a binding can never change", async () => {
  const db = await database();
  await grant(db);
  const { invitation_code: code } = await issue(db);
  assert.equal(await claim(db, code), "claimed");
  await addFactor(db, BOUND);
  assert.equal(await bind(db, BOUND), "bound");

  assert.equal(await claim(db, code), "not_eligible", "replay after redemption");
  assert.equal(await bind(db, BOUND), "not_eligible", "second binding");
  await rejects(issue(db), /already_bound/);
  await rejects(db.query("update public.admin_memberships set mfa_factor_id = $1", [ROGUE]), /binding_immutable/);
  await rejects(db.query("update public.admin_memberships set mfa_factor_id = null, mfa_bound_at = null"), /binding_immutable/);
  await rejects(db.query("update public.admin_invitations set redeemed_at = null, redeemed_factor_id = null"), /admin_invitation_closed/);
  await db.close();
});

test("0120: direct writes cannot bypass the invitation flow", async () => {
  const db = await database();
  await rejects(db.query(`insert into public.admin_memberships (user_id, role, granted_by, mfa_factor_id, mfa_bound_at) values ($1, 'viewer', 'o', $2, now())`, [ADMIN, BOUND]), /must_start_unbound/);
  await grant(db);
  await rejects(db.query("update public.admin_memberships set mfa_factor_id = $1, mfa_bound_at = now()", [BOUND]), /binding_requires_invitation/);
  const { invitation_code: code } = await issue(db);
  await rejects(db.query("update public.admin_invitations set code_hash = $1", [sha("mine")]), /admin_invitation_immutable/);
  await rejects(db.query("update public.admin_invitations set expires_at = now() + interval '30 days'"), /admin_invitation_immutable/);
  await db.query("update public.admin_invitations set failed_attempts = 2");
  await rejects(db.query("update public.admin_invitations set failed_attempts = 0"), /attempts_monotonic/);
  assert.equal(await claim(db, code), "claimed");
  await db.close();
});

test("0120: revocation and recovery are owner-only and close every pending invitation", async () => {
  const db = await database();
  await grant(db);
  const { invitation_code: code } = await issue(db);
  assert.equal((await db.query("select public.admin_revoke_membership($1, 'owner', 'lost device') as r", [ADMIN])).rows[0].r, true);
  assert.equal(await claim(db, code), "not_eligible", "a revoked admin's invitation is dead");
  assert.equal((await db.query("select count(*)::int n from public.admin_invitations where revoked_at is null")).rows[0].n, 0);
  assert.equal((await db.query("select public.admin_revoke_membership($1, 'owner', 'again') as r", [ADMIN])).rows[0].r, false);

  // Recovery: a NEW membership (fresh window) and a new invitation.
  await grant(db);
  const { invitation_code: fresh } = await issue(db);
  assert.equal(await claim(db, fresh), "claimed");
  const actions = (await db.query("select action from public.admin_audit_events order by id")).rows.map((r) => r.action);
  assert.deepEqual(actions, ["admin.invitation.issue", "admin.membership.revoke", "admin.invitation.issue"]);

  const pending = (await db.query("select id from public.admin_invitations where revoked_at is null")).rows[0].id;
  assert.equal((await db.query("select public.admin_revoke_invitation($1, 'owner', 'sent to wrong channel') as r", [pending])).rows[0].r, true);
  assert.equal(await claim(db, fresh), "no_invitation");
  await db.close();
});

test("0120: the enrollment window is enforced at issue time", async () => {
  const db = await database();
  await db.query("set session_replication_role = replica"); // allow a back-dated grant for the test
  await db.query(`insert into public.admin_memberships (user_id, role, granted_by, granted_at) values ($1, 'viewer', 'owner', now() - interval '73 hours')`, [ADMIN]);
  await db.query("set session_replication_role = origin");
  await rejects(issue(db), /enrollment_window_closed/);
  await db.close();
});

test("customer RLS is unchanged: a signed-in customer sees only their own business and no admin data", async () => {
  const db = await database();
  await db.query(`insert into public.businesses (owner_user_id, brand_name) values ($1, 'Admin Co'), ($2, 'Other Co')`, [ADMIN, OTHER]);
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OTHER]);
  try {
    const own = await db.query("select brand_name from public.businesses");
    assert.deepEqual(own.rows.map((r) => r.brand_name), ["Other Co"]);
    for (const table of ["admin_memberships", "admin_audit_events", "admin_invitations"]) {
      await rejects(db.query(`select 1 from public.${table}`), /permission denied/);
    }
  } finally {
    await db.exec("reset role");
  }
  await db.close();
});

test("0120 is additive and admin-scoped", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0120_admin_invitations.sql", import.meta.url), "utf8").toLowerCase().replace(/^\s*--.*$/gm, "");
  const touched = [...sql.matchAll(/(?:alter|drop|create)\s+(?:table|policy|index|trigger|function)\s+(?:if\s+(?:not\s+)?exists\s+|or\s+replace\s+)?(?:public\.)?([a-z_]+)/g)].map((m) => m[1]);
  for (const name of touched) assert.match(name, /^admin_/, `unexpected object ${name}`);
  assert.doesNotMatch(sql, /grant\s+[^;]*\bto\s+(anon|authenticated|public)\b/);
  assert.doesNotMatch(sql, /create\s+policy|drop\s+table|drop\s+column|truncate\s/);
  assert.match(sql, /security definer\s+set search_path = public, pg_temp/);
});

test("the documented rollback runs cleanly, revokes access first, and the migrations re-apply", async () => {
  const db = await database();
  await grant(db);
  const { invitation_code: code } = await issue(db);
  assert.equal(await claim(db, code), "claimed");
  await addFactor(db, BOUND);
  assert.equal(await bind(db, BOUND), "bound");

  const doc = readFileSync(new URL("../docs/admin-panel/MIGRATION-REVIEW.md", import.meta.url), "utf8");
  const block = (heading) => doc.slice(doc.indexOf(heading)).match(/```sql\n([\s\S]*?)```/)[1];
  const guard0119 = readFileSync(new URL("../supabase/migrations/0119_admin_control_plane.sql", import.meta.url), "utf8").match(
    /create or replace function public\.admin_memberships_guard\(\)[\s\S]*?\n\$\$;/,
  )[0];

  await db.exec(block("### Undo 0121"));
  assert.equal((await db.query("select to_regclass('public.admin_audit_denial_counters') as t")).rows[0].t, null);
  assert.equal((await db.query("select count(*)::int n from pg_proc where proname = 'admin_record_denial'")).rows[0].n, 0);

  await db.exec(block("### Undo 0120").replace(/commit;\s*$/, () => `${guard0119}\ncommit;`));
  const after = (await db.query("select active, revoked_by from public.admin_memberships")).rows[0];
  assert.deepEqual(after, { active: false, revoked_by: "rollback" }, "access is revoked before 0120 objects are dropped");
  assert.equal((await db.query("select to_regclass('public.admin_invitations') as t")).rows[0].t, null);
  const cols = (await db.query("select column_name from information_schema.columns where table_name = 'admin_memberships' and column_name like 'mfa_%'")).rows;
  assert.deepEqual(cols, []);

  await db.exec(block("### Undo 0119"));
  for (const table of ["admin_memberships", "admin_audit_events"]) {
    assert.equal((await db.query("select to_regclass($1) as t", [`public.${table}`])).rows[0].t, null);
  }

  for (const name of ["0119_admin_control_plane.sql", "0120_admin_invitations.sql", "0121_admin_audit_denial_throttle.sql"]) {
    await db.exec(readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8"));
  }
  await grant(db);
  assert.match((await issue(db)).invitation_code, /^[0-9a-f]{64}$/, "re-applied migrations work");
  assert.equal(
    (await as(db, "service_role", "select public.admin_record_denial($1, 'admin.x', 'denied', 'not_admin', null, null, null) as r", [OTHER])).rows[0].r,
    "recorded",
  );
  await db.close();
});

test("direct calls to every admin Server Action without an admin session are refused", async () => {
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  delete process.env.SUPABASE_SECRET_KEY; // no service-role client may be reachable either
  const fetchCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    fetchCalls.push(String(args[0]));
    throw new Error("network disabled in test");
  };
  try {
    const actions = await import("../app/admin/mfa/actions.ts");
    assert.deepEqual(Object.keys(actions).sort(), ["claimAdminMfaInvitation", "startAdminMfaEnrollment", "verifyAdminMfaCode"]);
    assert.deepEqual(await actions.claimAdminMfaInvitation({ code: "0".repeat(64) }), { ok: false, error: "not_allowed" });
    assert.deepEqual(await actions.startAdminMfaEnrollment(), { ok: false, error: "not_allowed" });
    assert.deepEqual(await actions.verifyAdminMfaCode({ factorId: BOUND, code: "123456" }), { ok: false, error: "not_allowed" });
    assert.deepEqual(fetchCalls, [], "nothing reached Supabase");
  } finally {
    globalThis.fetch = realFetch;
    if (saved.key !== undefined) process.env.SUPABASE_SECRET_KEY = saved.key;
  }
});
