/**
 * Admin audit-log flooding protection (migration 0121).
 *
 * WHAT THIS FILE PINS
 *   - a signed-in non-admin hammering /admin produces a BOUNDED number of
 *     audit rows (5 samples + 1 suppression marker per reason per hour),
 *     while the complete count of attempts is kept in a counter table;
 *   - cycling through admin pages, or two denials per request (console +
 *     MFA prompt), cannot multiply the rows beyond that bound;
 *   - administrator grants are NEVER throttled — every authorized view is
 *     still recorded individually;
 *   - authorization decisions are unchanged, and a failing recorder never
 *     changes a decision;
 *   - only the owner can read or purge the counters; the app role can only
 *     call the recording function.
 * Runs the REAL migrations and the REAL authorization code against PGlite.
 */

import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const NEXT_ENTRIES = { "next/navigation": "navigation.js", "next/headers": "headers.js" };
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in NEXT_ENTRIES) return { url: new URL(`../node_modules/next/${NEXT_ENTRIES[specifier]}`, import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { evaluateAdminAccess } = await import("../lib/admin/authorization.ts");
const { requireAdminConsole } = await import("../lib/admin/guards.ts");

const USER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "11111111-1111-4111-8111-111111111111";
const FACTOR = "33333333-3333-4333-8333-333333333333";
const NOW_MS = Date.now();
const NOW_S = NOW_MS / 1000;

async function as(db, role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
  }
}

async function rejects(promise, pattern) {
  await assert.rejects(promise, (error) => {
    assert.match(String(error?.message), pattern);
    return true;
  });
}

async function database() {
  const { db } = await createSupabaseLite();
  await db.query("insert into auth.users (id) values ($1), ($2)", [USER, ADMIN]);
  return db;
}

const record = async (db, { actor = USER, action = "admin.overview.view", reason = "not_admin", result = "denied" } = {}) =>
  (await as(db, "service_role", "select public.admin_record_denial($1, $2, $3, $4, null, null, 'req-1') as r", [actor, action, result, reason])).rows[0].r;

const auditRows = async (db, actor = USER) =>
  (await db.query("select action, result, reason from public.admin_audit_events where actor_user_id = $1 order by id", [actor])).rows;

/* ──────────────────────────────────────────────────────────────
   Database: bounded records, complete counts
   ────────────────────────────────────────────────────────────── */

test("100 denials in an hour write 5 samples and 1 marker, and count all 100", async () => {
  const db = await database();
  const outcomes = [];
  for (let i = 0; i < 100; i += 1) outcomes.push(await record(db));
  assert.deepEqual(outcomes.slice(0, 7), ["recorded", "recorded", "recorded", "recorded", "recorded", "suppression_started", "suppressed"]);
  assert.ok(outcomes.slice(6).every((outcome) => outcome === "suppressed"));

  const rows = await auditRows(db);
  assert.equal(rows.length, 6, "bounded audit rows");
  assert.deepEqual(rows.at(-1), { action: "admin.audit.denials_suppressed", result: "denied", reason: "not_admin" });
  const marker = (await db.query("select metadata from public.admin_audit_events where action = 'admin.audit.denials_suppressed'")).rows[0].metadata;
  assert.equal(marker.sample_limit, 5);

  const counter = (await db.query("select denied_count, recorded_count from public.admin_audit_denial_counters")).rows;
  assert.deepEqual(counter, [{ denied_count: 100, recorded_count: 5 }], "the complete tally is kept");
  await db.close();
});

test("cycling through admin pages does not multiply the records", async () => {
  const db = await database();
  const actions = ["admin.overview.view", "admin.users.view", "admin.mara.view", "admin.publishing.view", "admin.plans.view", "admin.health.view", "admin.mfa.view"];
  for (let round = 0; round < 10; round += 1) for (const action of actions) await record(db, { action });
  assert.equal((await auditRows(db)).length, 6);
  await db.close();
});

test("each reason and each user has its own quota; an earlier hour does not suppress this one", async () => {
  const db = await database();
  for (let i = 0; i < 20; i += 1) {
    await record(db, { reason: "not_admin" });
    await record(db, { reason: "mfa_required" });
    await record(db, { actor: ADMIN, reason: "mfa_stale" });
  }
  const byReason = (await db.query("select reason, count(*)::int n from public.admin_audit_events where actor_user_id = $1 group by reason order by reason", [USER])).rows;
  assert.deepEqual(byReason, [
    { reason: "mfa_required", n: 6 },
    { reason: "not_admin", n: 6 },
  ]);
  assert.equal((await auditRows(db, ADMIN)).length, 6, "a different user is counted separately");

  // A full previous hour must not affect the current one.
  const db2 = await database();
  await db2.query(
    "insert into public.admin_audit_denial_counters (actor_user_id, reason, window_start, denied_count, recorded_count) values ($1, 'not_admin', date_trunc('hour', now()) - interval '1 hour', 500, 5)",
    [USER],
  );
  assert.equal(await record(db2), "recorded");
  await db.close();
  await db2.close();
});

test("invalid input records nothing", async () => {
  const db = await database();
  for (const args of [
    { reason: "Not Admin" },
    { reason: "x".repeat(65) },
    { action: "DROP TABLE" },
    { result: "granted" },
    { actor: null },
  ]) {
    assert.equal(await record(db, args), "invalid", JSON.stringify(args));
  }
  assert.equal((await db.query("select count(*)::int n from public.admin_audit_events")).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int n from public.admin_audit_denial_counters")).rows[0].n, 0);
  await db.close();
});

test("grants are never throttled: direct grant records are unaffected by the counters", async () => {
  const db = await database();
  for (let i = 0; i < 10; i += 1) await record(db, { actor: ADMIN, reason: "mfa_stale" });
  for (let i = 0; i < 25; i += 1) {
    await as(db, "service_role", "insert into public.admin_audit_events (actor_user_id, action, result) values ($1, 'admin.overview.view', 'granted')", [ADMIN]);
  }
  const granted = (await db.query("select count(*)::int n from public.admin_audit_events where actor_user_id = $1 and result = 'granted'", [ADMIN])).rows[0].n;
  assert.equal(granted, 25);
  await db.close();
});

test("only the owner can read or purge the counters; the app can only call the recorder", async () => {
  const db = await database();
  await record(db);
  for (const role of ["anon", "authenticated"]) {
    await rejects(as(db, role, "select public.admin_record_denial($1, 'admin.x', 'denied', 'not_admin', null, null, null)", [USER]), /permission denied/);
    await rejects(as(db, role, "select * from public.admin_audit_denial_counters"), /permission denied/);
  }
  await rejects(as(db, "service_role", "select * from public.admin_audit_denial_counters"), /permission denied/);
  await rejects(as(db, "service_role", "update public.admin_audit_denial_counters set denied_count = 0"), /permission denied/);
  await rejects(as(db, "service_role", "delete from public.admin_audit_denial_counters"), /permission denied/);
  await rejects(as(db, "service_role", "select public.admin_audit_denial_counters_purge_before(now() - interval '2 years')"), /permission denied/);
  await rejects(db.query("select public.admin_audit_denial_counters_purge_before(now() - interval '30 days')"), /retention_floor/);
  assert.equal(Number((await db.query("select public.admin_audit_denial_counters_purge_before(now() - interval '2 years') as n")).rows[0].n), 0);
  // The audit log itself stays append-only for everyone.
  await rejects(db.query("delete from public.admin_audit_events"), /append_only/);
  await db.close();
});

/* ──────────────────────────────────────────────────────────────
   End to end: the real guard against the real database
   ────────────────────────────────────────────────────────────── */

function wiredDeps(db, { userId, aal, membership, factors }) {
  return {
    getClaims: async () => ({
      sub: userId,
      role: "authenticated",
      aal,
      amr: aal === "aal2" ? [{ method: "totp", timestamp: NOW_S - 60 }] : [{ method: "password", timestamp: NOW_S - 60 }],
      exp: NOW_S + 3600,
      session_id: "session-1",
    }),
    getUser: async () => ({ id: userId, factors }),
    findActiveMemberships: async () => ({ rows: membership ? [membership] : [] }),
    findPendingInvitations: async () => ({ rows: [] }),
    // Grants: the same direct INSERT the production service-role client performs.
    auditWriter: () => ({
      from: () => ({
        insert: async (row) => {
          try {
            await as(db, "service_role", "insert into public.admin_audit_events (actor_user_id, action, result, reason, target_type, target_id, request_id, metadata) values ($1,$2,$3,$4,$5,$6,$7,$8)", [
              row.actor_user_id, row.action, row.result, row.reason, row.target_type, row.target_id, row.request_id, row.metadata,
            ]);
            return { error: null };
          } catch (error) {
            return { error };
          }
        },
      }),
    }),
    // Denials: the same RPC the production client calls.
    recordDenial: async (row) => {
      await as(db, "service_role", "select public.admin_record_denial($1,$2,$3,$4,$5,$6,$7)", [
        row.actor_user_id, row.action, row.result, row.reason, row.target_type, row.target_id, row.request_id,
      ]);
    },
    now: () => NOW_MS,
    requestId: () => crypto.randomUUID(),
  };
}

test("a signed-in non-admin hammering every console page yields at most 12 audit rows", async () => {
  const db = await database();
  const deps = wiredDeps(db, { userId: USER, aal: "aal1", membership: null, factors: [] });
  const pages = ["admin.overview.view", "admin.users.view", "admin.mara.view", "admin.publishing.view", "admin.plans.view", "admin.health.view"];
  for (let i = 0; i < 50; i += 1) {
    // Each console request evaluates the console gate (mfa_required) and then
    // the MFA-prompt gate (not_admin) — two denials per request.
    await assert.rejects(requireAdminConsole({ action: pages[i % pages.length] }, deps), /NEXT_HTTP_ERROR_FALLBACK;404/);
  }
  const rows = await auditRows(db);
  assert.equal(rows.length, 12, "5 samples + 1 marker for each of the two reasons");
  const counters = (await db.query("select reason, denied_count from public.admin_audit_denial_counters order by reason")).rows;
  assert.deepEqual(counters, [
    { reason: "mfa_required", denied_count: 50 },
    { reason: "not_admin", denied_count: 50 },
  ]);
  await db.close();
});

test("an authorized administrator's views are all recorded, and decisions are unchanged", async () => {
  const db = await database();
  const admin = wiredDeps(db, {
    userId: ADMIN,
    aal: "aal2",
    membership: { id: "m", user_id: ADMIN, role: "viewer", active: true, revoked_at: null, granted_at: new Date(NOW_MS - 86_400_000).toISOString(), mfa_factor_id: FACTOR },
    factors: [{ id: FACTOR, factor_type: "totp", status: "verified", created_at: new Date(NOW_MS - 3_600_000).toISOString() }],
  });
  for (let i = 0; i < 30; i += 1) assert.equal((await evaluateAdminAccess({ action: "admin.users.view" }, admin)).ok, true);
  assert.equal((await auditRows(db, ADMIN)).filter((row) => row.result === "granted").length, 30, "every grant is recorded");

  // A broken recorder never turns a denial into anything else.
  const broken = { ...wiredDeps(db, { userId: USER, aal: "aal2", membership: null, factors: [{ id: FACTOR, factor_type: "totp", status: "verified", created_at: new Date(NOW_MS).toISOString() }] }), recordDenial: async () => { throw new Error("db down"); } };
  const decision = await evaluateAdminAccess({ action: "admin.users.view" }, broken);
  assert.deepEqual([decision.ok, decision.reason], [false, "not_admin"]);
  await db.close();
});

test("anonymous requests are never audited and never touch the recorder", async () => {
  let recorder = 0;
  let writer = 0;
  const deps = {
    getClaims: async () => null,
    getUser: async () => null,
    findActiveMemberships: async () => ({ rows: [] }),
    findPendingInvitations: async () => ({ rows: [] }),
    auditWriter: () => ({ from: () => ({ insert: async () => (writer += 1, { error: null }) }) }),
    recordDenial: async () => void (recorder += 1),
    now: () => NOW_MS,
    requestId: () => "r",
  };
  for (let i = 0; i < 20; i += 1) assert.equal((await evaluateAdminAccess({ action: "admin.overview.view" }, deps)).reason, "no_session");
  assert.deepEqual([recorder, writer], [0, 0]);
});

test("0121 is additive and admin-scoped", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0121_admin_audit_denial_throttle.sql", import.meta.url), "utf8").toLowerCase().replace(/^\s*--.*$/gm, "");
  const touched = [...sql.matchAll(/(?:alter|drop|create)\s+(?:table|policy|index|trigger|function)\s+(?:if\s+(?:not\s+)?exists\s+|or\s+replace\s+)?(?:public\.)?([a-z_]+)/g)].map((m) => m[1]);
  assert.ok(touched.length >= 3);
  for (const name of touched) assert.match(name, /^admin_/, `unexpected object ${name}`);
  assert.doesNotMatch(sql, /grant\s+[^;]*\bto\s+(anon|authenticated|public)\b/);
  assert.doesNotMatch(sql, /create\s+policy|drop\s+table|drop\s+column|(^|;)\s*truncate\b/m);
  assert.match(sql, /security definer\s+set search_path = public, pg_temp/);
});
