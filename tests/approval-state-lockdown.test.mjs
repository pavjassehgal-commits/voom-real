// Migration 0050: authenticated users can read their approval state but can
// no longer write it directly through the Supabase REST API. Every write path
// runs server-side on the owner-filtered service-role client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const TABLES = ["voom_campaigns", "mara_pending_actions", "mara_tool_runs", "mara_drafts", "content_calendar_items"];

test("0050 leaves authenticated with SELECT only on approval-state tables", async () => {
  const { db } = await createSupabaseLite();
  for (const table of TABLES) {
    const { rows } = await db.query(
      `select has_table_privilege('authenticated', $1, 'SELECT') as sel,
              has_table_privilege('authenticated', $1, 'INSERT') as ins,
              has_table_privilege('authenticated', $1, 'UPDATE') as upd,
              has_table_privilege('authenticated', $1, 'DELETE') as del,
              has_table_privilege('service_role', $1, 'UPDATE') as svc_upd`,
      [`public.${table}`],
    );
    // E1 (0082) narrows further: email campaigns are written only through
    // ordered SECURITY DEFINER functions, so service_role has no direct
    // UPDATE on voom_campaigns. Authenticated stays SELECT-only everywhere.
    const svcUpd = table !== "voom_campaigns";
    assert.deepEqual(rows[0], { sel: true, ins: false, upd: false, del: false, svc_upd: svcUpd }, table);
  }
});

test("0050 keeps the approval-card editor callable and pins search paths", async () => {
  const { db } = await createSupabaseLite();
  const { rows } = await db.query(
    `select p.proname, p.prosecdef, p.proconfig
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('edit_mara_calendar_approval', 'protect_business_plan')
      order by p.proname`,
  );
  const byName = Object.fromEntries(rows.map((row) => [row.proname, row]));
  assert.equal(byName.edit_mara_calendar_approval.prosecdef, true);
  assert.ok(byName.edit_mara_calendar_approval.proconfig.some((c) => c.startsWith("search_path=")));
  assert.ok(byName.protect_business_plan.proconfig.some((c) => c.startsWith("search_path=")));
  const { rows: exec } = await db.query(
    `select has_function_privilege('authenticated', 'public.edit_mara_calendar_approval(uuid, text, timestamptz)', 'EXECUTE') as ok`,
  );
  assert.equal(exec[0].ok, true);
});

test("API write paths to approval-state tables use the service-role client", () => {
  const files = [
    "app/api/mara/actions/[id]/route.ts",
    "app/api/mara/drafts/[id]/route.ts",
  ];
  const reels = readFileSync(new URL("../app/api/reels/produce/[actionId]/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(reels, /createClient\(\)/);
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\b(db|supabase)\s*\.from\("(mara_pending_actions|mara_tool_runs|mara_drafts)"\)\s*\.update\(/, file);
  }
  const campaigns = readFileSync(new URL("../app/api/voom/campaigns/[id]/route.ts", import.meta.url), "utf8");
  assert.match(campaigns, /updateCampaign\(createAdminClient\(\)/);
  // E1: approval goes only through the version-bound path; no status-only
  // approve and no direct campaign table writes from the app.
  assert.match(campaigns, /approveReviewedCampaignEmail\(admin, user\.id/);
  assert.doesNotMatch(campaigns, /approveCampaign\(|tryAdminCampaignApproval/);
  const internal = readFileSync(new URL("../lib/mara/internal-data.ts", import.meta.url), "utf8");
  assert.doesNotMatch(internal, /from\("voom_campaigns"\)\.(insert|update|upsert|delete)\(/);
});

test("every cron worker uses the constant-time Bearer check", async () => {
  const { readdirSync } = await import("node:fs");
  const dir = new URL("../app/api/cron/", import.meta.url);
  for (const name of readdirSync(dir)) {
    let source = readFileSync(new URL(`${name}/route.ts`, dir), "utf8");
    // Next.js route files may only export handlers, so the email-flows check
    // lives in lib/email-flows/cron-auth.ts; follow it and hold it to the same rule.
    if (/isAuthorizedEmailFlowCron\(request, secret\)/.test(source)) {
      assert.match(source, /from "@\/lib\/email-flows\/cron-auth"/, name);
      source += readFileSync(new URL("../lib/email-flows/cron-auth.ts", import.meta.url), "utf8");
    }
    if (/handleInstagramTokenRenewalCron\(request,/.test(source)) {
      assert.match(source, /from "@\/lib\/instagram\/token-renewal-cron"/, name);
      source += readFileSync(new URL("../lib/instagram/token-renewal-cron.ts", import.meta.url), "utf8");
    }
    // LinkedIn's route delegates to lib/linkedin/cron.ts with CRON_SECRET; follow
    // that boundary and hold it to the same constant-time rule. Its behaviour is
    // proven against the real handler in the next test.
    if (/handleLinkedInCron\(request,/.test(source)) {
      assert.match(source, /from "@\/lib\/linkedin\/cron"/, name);
      assert.match(source, /secret: process\.env\.CRON_SECRET/, name);
      assert.match(source, /environment: process\.env\.VERCEL_ENV/, name);
      const handler = readFileSync(new URL("../lib/linkedin/cron.ts", import.meta.url), "utf8");
      assert.match(handler, /bearerMatches\(request, deps\.secret\)/, name);
      // The worker (and its admin client) is created only after the check passes.
      assert.ok(handler.indexOf("bearerMatches(request, deps.secret)") < handler.indexOf("deps.run()"), name);
      assert.doesNotMatch(handler, /headers\.get\("authorization"\)/, name);
      assert.doesNotMatch(source, /headers\.get\("authorization"\)/, name);
      continue;
    }
    // A route may pass CRON_SECRET inline instead of via a `secret` local; it is
    // the same constant-time check and must still refuse before any admin client.
    if (/bearerMatches\(request, process\.env\.CRON_SECRET\)/.test(source)) {
      assert.match(source, /if \(!process\.env\.CRON_SECRET \|\| !bearerMatches\(request, process\.env\.CRON_SECRET\)\)\s*return Response\.json\(\{ error: "Unauthorized" \}, \{ status: 401 \}\);/, name);
      assert.ok(source.indexOf("bearerMatches(request, process.env.CRON_SECRET)") < source.indexOf("createAdminClient()"), name);
    } else {
      assert.match(source, /bearerMatches\(request, secret\)/, name);
    }
    assert.doesNotMatch(source, /headers\.get\("authorization"\)/, name);
  }
});

test("the delegated LinkedIn cron boundary refuses every unauthorized call before running the worker", async () => {
  await import("./helpers/server-only-shim.mjs");
  const { handleLinkedInCron } = await import("../lib/linkedin/cron.ts");
  const SECRET = "linkedin-cron-test-secret";
  const call = async (environment, secret, authorization) => {
    let runs = 0;
    const headers = authorization === undefined ? {} : { authorization };
    const response = await handleLinkedInCron(new Request("https://voom.test/api/cron/linkedin-publish", { headers }), {
      environment, secret, run: async () => { runs += 1; return { ok: true }; },
    });
    return { status: response.status, runs };
  };
  assert.deepEqual(await call("production", SECRET, undefined), { status: 401, runs: 0 }, "missing bearer");
  assert.deepEqual(await call("production", SECRET, "Bearer wrong"), { status: 401, runs: 0 }, "wrong bearer");
  assert.deepEqual(await call("production", SECRET, SECRET), { status: 401, runs: 0 }, "secret without Bearer prefix");
  assert.deepEqual(await call("production", SECRET, `bearer ${SECRET}`), { status: 401, runs: 0 }, "wrong scheme case");
  assert.deepEqual(await call("production", undefined, "Bearer undefined"), { status: 503, runs: 0 }, "unset secret");
  assert.deepEqual(await call("production", "", "Bearer "), { status: 503, runs: 0 }, "empty secret");
  assert.deepEqual(await call("preview", SECRET, `Bearer ${SECRET}`), { status: 503, runs: 0 }, "Preview never runs");
  assert.deepEqual(await call(undefined, SECRET, `Bearer ${SECRET}`), { status: 503, runs: 0 }, "local never runs");
  assert.deepEqual(await call("production", SECRET, `Bearer ${SECRET}`), { status: 200, runs: 1 }, "correct Production bearer runs once");
});

test("0051 rate limiter allows up to the limit, then refuses, per owner and bucket", async () => {
  const { db } = await createSupabaseLite();
  const owner = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  await db.query("insert into auth.users (id) values ($1), ($2) on conflict do nothing", [owner, other]);
  const call = async (id, bucket) => (await db.query("select public.consume_rate_limit($1, $2, 3, 600) as ok", [id, bucket])).rows[0].ok;
  assert.deepEqual([await call(owner, "a"), await call(owner, "a"), await call(owner, "a"), await call(owner, "a")], [true, true, true, false]);
  assert.equal(await call(owner, "b"), true, "buckets are independent");
  assert.equal(await call(other, "a"), true, "owners are independent");
  const { rows } = await db.query("select has_function_privilege('authenticated', 'public.consume_rate_limit(uuid, text, integer, integer)', 'EXECUTE') as ok");
  assert.equal(rows[0].ok, false, "the browser cannot call the limiter");
});
