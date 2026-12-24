import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const { runEmailFlowsForOwner } = await import("../lib/email-flows/engine.ts");
const NOW = new Date("2026-09-20T08:00:00.000Z"), OWNER = "11111111-1111-4111-8111-111111111111", FLOW = "ffff0000-0000-4000-8000-000000000001";
const DAY = 86_400_000, daysAgo = (n) => new Date(NOW.getTime() - n * DAY).toISOString();

/** Like the real service: 1,000 rows at most, silently. */
function database(tables, { failing = null } = {}) {
  const asked = [];
  const value = (row, column) => column.split(".").reduce((at, part) => at?.[part], row);
  return { asked, tables, from(table) {
    const filters = []; let from = 0, to = Infinity, order = null;
    const query = { select: () => query, order: (c) => { order ??= c; return query; }, limit: (n) => { to = n - 1; return query; }, range: (a, b) => { from = a; to = b; return query; },
      eq: (c, v) => { filters.push((r) => value(r, c) === v); return query; }, in: (c, v) => { filters.push((r) => v.includes(value(r, c))); return query; }, not: (c) => { filters.push((r) => value(r, c) != null); return query; }, lt: () => query, lte: (c, v) => { filters.push((r) => String(value(r, c)) <= v); return query; },
      maybeSingle: async () => ({ data: read()[0] ?? null, error: null }), single: async () => ({ data: read()[0] ?? null, error: null }), then: (done, fail) => Promise.resolve(table === failing ? { data: null, error: { message: "timeout" } } : { data: read(), error: null }).then(done, fail) };
    const read = () => { const rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row))); if (order) rows.sort((a, b) => String(a[order]).localeCompare(String(b[order]))); return rows.slice(from, Math.min(to + 1, from + 1000)); };
    return query;
  }, rpc: async (name, args) => {
    if (name !== "enroll_email_flow_contact") return { data: null, error: { message: name } };
    asked.push(args.p_contact_id);
    tables.voom_email_flow_enrollments.push({ id: `e${String(asked.length).padStart(6, "0")}`, owner_user_id: OWNER, flow_id: FLOW, contact_id: args.p_contact_id, status: "active" });
    return { data: { outcome: "enrolled" }, error: null };
  } };
}
const people = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${String(i).padStart(5, "0")}`, owner_id: OWNER, email: `p${i}@example.com`, email_status: "subscribed", first_name: "A", created_at: daysAgo(200 + i / 1000) }));
const flow = (over = {}) => ({ id: FLOW, owner_user_id: OWNER, flow_type: "welcome", trigger_config: {}, audience_id: null, status: "active", current_revision: 1, reentry_policy: "once_per_contact", activated_by: "user", activated_at: daysAgo(10), created_at: daysAgo(10), ...over });
const setup = (contacts, over = {}, more = {}) => ({ businesses: [{ owner_user_id: OWNER, timezone: "Asia/Dubai" }], contacts, voom_email_flows: [flow(over)], voom_email_flow_enrollments: [], voom_email_flow_step_runs: [], voom_email_suppressions: [], campaign_sends: [], audiences: [{ id: "aud", owner_id: OWNER, type: "all_email_subscribers" }], ...more });
const inactiveFlow = { flow_type: "re_engagement", trigger_config: { inactivityDays: 45 }, reentry_policy: "cooldown", cooldown_days: 90 };

test("a welcome flow reaches everyone in a long list, once each, 50 a run", async () => {
  for (const audience_id of [null, "aud"]) {
    const db = database(setup(people(1230), { audience_id }));
    for (let tick = 0; tick < 25; tick += 1) assert.equal((await runEmailFlowsForOwner(db, OWNER, { now: NOW })).enrolled, tick < 24 ? 50 : 30, `run ${tick}`);
    assert.equal(new Set(db.asked).size, 1230); assert.equal(db.asked.length, 1230, "nobody is asked about twice");
    assert.equal((await runEmailFlowsForOwner(db, OWNER, { now: NOW })).enrolled, 0);
  }
});

test("people who already finished, or can't be emailed, don't block those behind them", async () => {
  const contacts = people(700), done = contacts.slice(0, 300), stopped = contacts.slice(300, 600);
  const db = database(setup(contacts, {}, { voom_email_flow_enrollments: done.map((c, i) => ({ id: `d${i}`, owner_user_id: OWNER, flow_id: FLOW, contact_id: c.id, status: "completed", completed_at: daysAgo(5) })), voom_email_suppressions: stopped.map((c) => ({ owner_id: OWNER, email: c.email })) }));
  await runEmailFlowsForOwner(db, OWNER, { now: NOW }); await runEmailFlowsForOwner(db, OWNER, { now: NOW });
  assert.deepEqual(new Set(db.asked), new Set(contacts.slice(600).map((c) => c.id)));
});

test("someone emailed recently is never called inactive, however long the history", async () => {
  const contacts = people(150);
  // 3,000 old emails sort ahead of the recent ones that matter.
  const runs = [...Array.from({ length: 3000 }, (_, i) => ({ id: `a${String(i).padStart(5, "0")}`, delivered_at: daysAgo(100), who: contacts[i % 150] })), ...contacts.slice(0, 140).map((who, i) => ({ id: `z${i}`, delivered_at: daysAgo(2), who }))]
    .map(({ who, ...run }) => ({ ...run, owner_user_id: OWNER, flow_id: "other", status: "delivered", voom_email_flow_enrollments: { contact_id: who.id } }));
  const db = database(setup(contacts, inactiveFlow, { voom_email_flow_step_runs: runs }));
  await runEmailFlowsForOwner(db, OWNER, { now: NOW });
  assert.deepEqual(new Set(db.asked), new Set(contacts.slice(140).map((c) => c.id)));
});

test("if the history or past enrollments can't be read, nobody is enrolled", async () => {
  for (const failing of ["campaign_sends", "voom_email_flow_step_runs", "voom_email_flow_enrollments", "contacts"]) {
    const db = database(setup(people(5), inactiveFlow), { failing });
    await runEmailFlowsForOwner(db, OWNER, { now: NOW }); assert.deepEqual(db.asked, [], failing);
  }
  const db = database(setup(people(5), inactiveFlow)); await runEmailFlowsForOwner(db, OWNER, { now: NOW }); assert.equal(db.asked.length, 5, "and with it, they are");
});

test("when people may come back, new people go first and then whoever finished longest ago", async () => {
  const contacts = people(4), past = (i, days) => ({ id: `d${i}`, owner_user_id: OWNER, flow_id: FLOW, contact_id: contacts[i].id, status: "completed", completed_at: daysAgo(days) });
  const db = database(setup(contacts, inactiveFlow, { voom_email_flow_enrollments: [past(0, 100), past(1, 150)] }));
  await runEmailFlowsForOwner(db, OWNER, { now: NOW });
  assert.deepEqual(db.asked, ["c00002", "c00003", "c00001", "c00000"]);
});
