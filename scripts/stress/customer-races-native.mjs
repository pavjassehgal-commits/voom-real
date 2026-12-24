// Customer races on native PostgreSQL (opt-in, local only, synthetic data).
// A throwaway PostgreSQL 17 on 127.0.0.1 with every migration applied, and the
// REAL server actions, routes and worker claims racing over separate connections:
//   A  the same post approved from many tabs at once
//   B  cancel racing the publishing worker's claim
//   C  many different generations racing for the last credits
//   D  one generation submitted many times at once
//   E  settle racing refund on one reservation
//   F  first-time setup submitted many times at once
//   G  edit racing approval
//   H  two workers claiming the same due posts
//   VOOM_PG_MODULES=/dir-with-embedded-postgres-and-pg node scripts/stress/customer-races-native.mjs
// Exits 1 on any violation. Not part of `npm test`.
import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { app, startStressApp } from "../../tests/helpers/customer-stress-app.mjs";

if (!process.env.VOOM_PG_MODULES) { console.error("Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed."); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, "package.json"));
const EmbeddedPostgres = req("embedded-postgres").default ?? req("embedded-postgres");
const { Pool, types } = req("pg");
types.setTypeParser(20, Number); types.setTypeParser(1700, Number);
const REPO = new URL("../../", import.meta.url);
const SCAFFOLD = readFileSync(new URL("tests/helpers/pglite-supabase.mjs", REPO), "utf8").match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const dir = mkdtempSync(path.join(tmpdir(), "voom-stress-pg-"));
const port = 55471;
const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "local-only", port, persistent: false,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
let failures = 0;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : ` ${detail}`}`); if (!ok) failures++; };

await pg.initialise(); await pg.start();
const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", password: "local-only", database: "postgres", max: 24 });
pool.on("error", () => {});
try {
  await pool.query("create extension if not exists pgcrypto");
  await pool.query(SCAFFOLD);
  for (const file of readdirSync(new URL("supabase/migrations/", REPO)).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(readFileSync(new URL(`supabase/migrations/${file}`, REPO), "utf8").replace(/^\s*create extension[^\n]*$/gim, ""));
  }
  const s = await startStressApp(pool);
  const actions = await import("../../lib/voom/workflow/actions-server.ts");
  const postRoute = await import("../../app/api/posts/[id]/route.ts");
  const media = await import("../../app/api/mara/media/[id]/route.ts");
  const params = (id) => ({ params: Promise.resolve({ id }) });
  const version = async (id) => Number((await s.draft(id)).content_version);
  const count = async (sql, args) => (await s.q(sql, args))[0].n;
  const ROUNDS = 25;
  const owner = await s.customer({ plan: "max" });
  app.user = { id: owner.id };

  let bad = [];
  for (let round = 0; round < ROUNDS; round++) {
    const id = await s.post(owner), v = await version(id);
    const results = await Promise.all(Array.from({ length: 6 }, () => actions.approvePlanItem(id, v)));
    const jobs = await count("select count(*)::int n from instagram_publish_queue where draft_id=$1", [id]);
    const entries = await count("select count(*)::int n from content_calendar_items where source_draft_id=$1", [id]);
    if (jobs !== 1 || entries !== 1 || !results.every((r) => r.ok)) bad.push({ jobs, entries, errors: results.filter((r) => !r.ok).map((r) => r.error) });
  }
  check(!bad.length, `A  ${ROUNDS} posts x 6 simultaneous approvals: one job and one calendar entry each`, JSON.stringify(bad.slice(0, 3)));

  bad = []; let cancelled = 0, claimedFirst = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const id = await s.post(owner, { at: new Date(Date.now() + 600_000) });
    await actions.approvePlanItem(id, await version(id));
    const due = new Date(Date.now() + 660_000).toISOString();
    const [result, claim] = await Promise.all([
      wait(round % 2 ? round % 5 : 0).then(() => actions.cancelPlanItemSchedule(id)),
      wait(round % 2 ? 0 : round % 5).then(() => s.q("select draft_id from claim_due_instagram_publish_jobs(10,$1)", [due])),
    ]);
    const queue = await s.queue(id), draft = await s.draft(id), taken = claim.some((row) => row.draft_id === id);
    const entries = (await s.calendar(id)).length;
    if (result.ok) { cancelled++; if (taken || queue.status !== "cancelled" || draft.status !== "draft" || entries) bad.push({ round, taken, queue: queue.status, draft: draft.status, entries }); }
    else { claimedFirst++; if (!taken || queue.status !== "publishing" || draft.status !== "approved" || entries !== 1) bad.push({ round, error: result.error, taken, queue: queue.status, draft: draft.status, entries }); }
  }
  check(!bad.length && cancelled > 0 && claimedFirst > 0, `B  ${ROUNDS} cancels racing the worker: never both cancelled and claimed (${cancelled} cancelled, ${claimedFirst} already publishing)`, JSON.stringify(bad.slice(0, 3)));

  bad = [];
  for (let round = 0; round < 8; round++) {
    const o = await s.customer({ plan: "pro" });
    const balance = async () => (await s.q("select media_credit_balance($1) b", [o.id]))[0].b.remaining;
    let left = await balance();
    // Spend down, one picture at a time, to room for exactly two more.
    while (left >= 15) { await s.q("select reserve_media_credits($1,$2,'image',5,'user_request')", [o.id, randomUUID()]); left = await balance(); }
    const results = await Promise.all(Array.from({ length: 12 }, () => s.q("select reserve_media_credits($1,$2,'image',5,'user_request') r", [o.id, randomUUID()])));
    const won = results.filter(([row]) => row.r.ok).length, after = await balance();
    if (left !== 10 || won !== 2 || after !== 0) bad.push({ left, won, after });
  }
  check(!bad.length, "C  12 simultaneous pictures with credits for 2: exactly 2 start, balance never negative", JSON.stringify(bad.slice(0, 3)));

  bad = [];
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  for (let round = 0; round < ROUNDS; round++) {
    const o = await s.customer({ plan: "pro" }); app.user = { id: o.id };
    let calls = 0;
    app.provider = { generateImage: async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return { kind: "completed", bytes: png, mimeType: "image/png" }; } };
    const id = (await s.q(`insert into mara_media_generations(owner_user_id,conversation_id,media_type,prompt,aspect_ratio,status,idempotency_key)
      values($1,$2,'image','A cafe','1:1','queued',$3) returning id`, [o.id, o.conversation, `stress-${randomUUID()}`]))[0].id;
    await Promise.all(Array.from({ length: 6 }, () => media.POST(new Request("https://voom.invalid", { method: "POST", body: '{"action":"generate"}' }), params(id))));
    const entries = await s.q("select status from voom_credit_ledger where generation_id=$1", [id]);
    if (calls !== 1 || entries.length !== 1 || entries[0].status !== "settled") bad.push({ calls, entries });
  }
  check(!bad.length, `D  ${ROUNDS} generations x 6 simultaneous submits: one provider call, charged once`, JSON.stringify(bad.slice(0, 3)));

  bad = [];
  for (let round = 0; round < ROUNDS; round++) {
    const o = await s.customer({ plan: "pro" }), id = randomUUID();
    const before = (await s.q("select media_credit_balance($1) b", [o.id]))[0].b.remaining;
    await s.q("select reserve_media_credits($1,$2,'image',5,'user_request')", [o.id, id]);
    await Promise.all([s.q("select settle_media_credits($1,$2)", [o.id, id]), s.q("select refund_media_credits($1,$2)", [o.id, id]), s.q("select refund_media_credits($1,$2)", [o.id, id])]);
    const status = (await s.q("select status from voom_credit_ledger where generation_id=$1", [id]))[0].status;
    const after = (await s.q("select media_credit_balance($1) b", [o.id]))[0].b.remaining;
    if (after !== before - (status === "refunded" ? 0 : 5)) bad.push({ before, after, status });
  }
  check(!bad.length, `E  ${ROUNDS} settle/refund races: the balance always matches the final record`, JSON.stringify(bad.slice(0, 3)));

  bad = [];
  for (let round = 0; round < ROUNDS; round++) {
    const id = randomUUID();
    await s.q("insert into auth.users(id) values($1)", [id]);
    await Promise.allSettled(Array.from({ length: 6 }, () => s.q("insert into businesses(owner_user_id,brand_name) values($1,'Twice')", [id])));
    const n = await count("select count(*)::int n from businesses where owner_user_id=$1", [id]);
    const grants = await count("select count(*)::int n from voom_credit_ledger where owner_user_id=$1", [id]);
    if (n !== 1 || grants > 1) bad.push({ n, grants });
  }
  check(!bad.length, `F  ${ROUNDS} new accounts x 6 simultaneous setups: one business, at most one starter grant`, JSON.stringify(bad.slice(0, 3)));

  bad = []; app.user = { id: owner.id };
  for (let round = 0; round < ROUNDS; round++) {
    const id = await s.post(owner), v = await version(id);
    await Promise.all([
      actions.approvePlanItem(id, v),
      postRoute.PATCH(new Request("https://voom.invalid", { method: "PATCH", body: JSON.stringify({ action: "save", caption: `Edit ${round}`, contentVersion: v }) }), params(id)),
    ]);
    const draft = await s.draft(id), queue = await s.queue(id);
    const live = queue && ["scheduled", "publishing"].includes(queue.status);
    if (live && (draft.status !== "approved" || Number(draft.approved_content_version) !== Number(draft.content_version) || queue.caption !== draft.content)) bad.push({ draft: draft.status, queue: queue.status, caption: queue.caption, content: draft.content });
  }
  check(!bad.length, `G  ${ROUNDS} edits racing approval: nothing unreviewed is ever queued`, JSON.stringify(bad.slice(0, 3)));

  const ids = [];
  for (let n = 0; n < 20; n++) { const id = await s.post(owner, { at: new Date(Date.now() + 600_000) }); await actions.approvePlanItem(id, await version(id)); ids.push(id); }
  const due = new Date(Date.now() + 660_000).toISOString();
  const claims = (await Promise.all(Array.from({ length: 5 }, () => s.q("select draft_id from claim_due_instagram_publish_jobs(10,$1)", [due])))).flat().map((r) => r.draft_id).filter((id) => ids.includes(id));
  check(claims.length === 20 && new Set(claims).size === 20, "H  5 workers and 20 due posts: every post claimed exactly once", `${claims.length}/${new Set(claims).size}`);
} catch (error) { failures++; console.error("FAIL  script error", error); } finally {
  await pool.end().catch(() => {}); await pg.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `${failures} failure(s)` : "all races held");
process.exit(failures ? 1 : 0);
