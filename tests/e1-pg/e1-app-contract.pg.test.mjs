// E1 — application ↔ database contract on REAL PostgreSQL.
//
// Runs the real application orchestration (lib/voom/campaign-email-e1.ts and
// the webhook recorder) against the real migrations, through a minimal
// PostgREST-like adapter executing as `service_role`. Catches RPC argument
// name / return-shape drift that offline tests cannot. The provider is a fake
// fetch; nothing leaves the machine.

import "../helpers/server-only-shim.mjs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connect, createDatabase, dropDatabase } from "./harness.mjs";

const enabled = Boolean(process.env.E1_PG_URL);
const DB = `e1_app_${process.pid}`;
const ENV = {
  EMAIL_PROVIDER_API_KEY: "re_test_placeholder",
  EMAIL_FROM_ADDRESS: "hello@voommanaged.example",
  EMAIL_FROM_NAME: "Voom",
  EMAIL_WEBHOOK_SECRET: "whsec_test",
  EMAIL_UNSUBSCRIBE_SECRET: "e1_pg_secret",
  NEXT_PUBLIC_SITE_URL: "https://app.voom.example",
};

/** Minimal supabase-js stand-in: rpc() with named args, from().select().eq(). */
function adapter(client) {
  const retCache = new Map();
  async function isComposite(fn) {
    if (!retCache.has(fn)) {
      const { rows } = await client.query(
        "select t.typtype = 'c' c from pg_proc p join pg_type t on t.oid = p.prorettype join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1 limit 1",
        [fn],
      );
      if (!rows[0]) throw new Error(`unknown function ${fn}`);
      retCache.set(fn, rows[0].c);
    }
    return retCache.get(fn);
  }
  const run = async (name, args) => {
    const keys = Object.keys(args ?? {});
    const named = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
    const values = keys.map((k) => {
      const v = args[k];
      return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
    });
    try {
      const sql = (await isComposite(name))
        ? `select to_jsonb(t) r from public.${name}(${named}) t`
        : `select to_jsonb(public.${name}(${named})) r`;
      const { rows } = await client.query(sql, values);
      return { data: rows[0]?.r ?? null, error: null };
    } catch (error) {
      return { data: null, error: { message: error.message, code: error.code } };
    }
  };
  return {
    rpc(name, args) {
      const p = run(name, args);
      return { then: (res, rej) => p.then(res, rej), single: () => p };
    },
    from(table) {
      const filters = [];
      let cols = "*";
      const q = {
        select(c) { cols = c ?? "*"; return q; },
        eq(c, v) { filters.push([c, v]); return q; },
        order() { return q; },
        limit() { return q; },
        async exec() {
          const where = filters.map(([c], i) => `${c} = $${i + 1}`).join(" and ");
          const list = cols === "*" ? "*" : cols.split(",").map((c) => c.trim()).join(", ");
          try {
            const { rows } = await client.query(`select ${list} from public.${table}${where ? ` where ${where}` : ""}`, filters.map(([, v]) => v));
            return { data: rows, error: null };
          } catch (error) {
            return { data: null, error: { message: error.message } };
          }
        },
        async maybeSingle() { const r = await q.exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
        then(res, rej) { return q.exec().then(res, rej); },
      };
      return q;
    },
  };
}

describe("E1 app ↔ database contract (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  let url;
  let su;
  let svc;
  let admin;
  const saved = {};
  const OWNER = randomUUID();

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
    globalThis.fetch = async () => { throw new Error("unexpected network call"); };
    ({ url } = await createDatabase(DB));
    su = await connect(url);
    await su.query("insert into auth.users (id, email) values ($1,'app@owner.test')", [OWNER]);
    await su.query("insert into public.businesses (owner_user_id, brand_name) values ($1,'Synra Cafe')", [OWNER]);
    svc = await connect(url, { role: "service_role" });
    admin = adapter(svc);
  });
  after(async () => {
    delete globalThis.fetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await svc?.end().catch(() => {});
    await su?.end().catch(() => {});
    if (url) await dropDatabase(DB).catch(() => {});
  });

  it("create → review → approve → send → unknown → resolve (same key) → webhook delivered", async () => {
    const internal = await import("../../lib/mara/internal-data.ts");
    const e1 = await import("../../lib/voom/campaign-email-e1.ts");
    const deliveryLib = await import("../../lib/voom/campaign-delivery.ts");
    const deps = { providerDomains: new Map(), siteUrl: ENV.NEXT_PUBLIC_SITE_URL };

    const created = await internal.createCampaign(admin, OWNER, { name: "Menu", objective: "announce", subject: "New menu", content: "Hi there, our new menu is here.", cta_url: null });
    assert.equal(created.status, "draft");
    assert.equal(created.content_version, 1);
    const campaign = (await su.query("select * from public.voom_campaigns where id=$1", [created.id])).rows[0];

    // Unapproved → not send eligible.
    const notYet = await e1.assertSendEligible(admin, OWNER, campaign.id);
    assert.equal(notYet.ok, false);

    const preview = await e1.prepareApprovalPreview(admin, OWNER, campaign, deps);
    assert.equal(preview.ok, true, preview.error);

    // A material edit after review makes the reviewed token stale.
    await internal.updateCampaign(admin, OWNER, campaign.id, { content: "Hi there, our NEW menu is here." });
    const edited = (await su.query("select * from public.voom_campaigns where id=$1", [campaign.id])).rows[0];
    const stale = await e1.approveReviewedCampaignEmail(admin, OWNER, edited, preview.token, null, deps);
    assert.deepEqual([stale.ok, stale.code], [false, "review_stale"]);

    const fresh = await e1.prepareApprovalPreview(admin, OWNER, edited, deps);
    const approved = await e1.approveReviewedCampaignEmail(admin, OWNER, edited, fresh.token, "req-1", deps);
    assert.equal(approved.ok, true, approved.error);
    // Planned-time edit keeps approval.
    const timed = await internal.updateCampaign(admin, OWNER, campaign.id, { proposed_send_at: new Date(Date.now() + 2 * 86400000).toISOString() });
    assert.equal(timed.status, "approved");

    const eligible = await e1.assertSendEligible(admin, OWNER, campaign.id);
    assert.equal(eligible.ok, true);

    // Recipient 1: provider accepts.
    const sent = [];
    const acceptingFetch = async (u, init) => { sent.push({ key: init.headers["Idempotency-Key"], body: Buffer.from(init.body).toString("utf8") }); return new Response(JSON.stringify({ id: `em_${sent.length}` }), { status: 200 }); };
    const r1 = await e1.sendCampaignEmailToRecipient(admin, OWNER, edited, eligible.approvalId, { contact: "One@Cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: acceptingFetch, apiKey: "k" } });
    assert.equal(r1.status, "accepted", r1.detail);
    const body1 = JSON.parse(sent[0].body);
    assert.deepEqual(body1.to, ["one@cust.test"]);
    assert.match(body1.html, /https:\/\/app\.voom\.example\/unsubscribe\?token=/);
    assert.ok(!body1.html.includes("{{voom_unsubscribe_url}}"));
    assert.deepEqual(body1.tags.map((t) => t.name), ["voom_envelope_id", "voom_campaign_id"]);

    // Same recipient again: never resent.
    const again = await e1.sendCampaignEmailToRecipient(admin, OWNER, edited, eligible.approvalId, { contact: "one@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: acceptingFetch, apiKey: "k" } });
    assert.equal(again.status, "existing");
    assert.equal(sent.length, 1);

    // Recipient 2: provider 500 → unknown, kept; no automatic retry.
    const failing = async (u, init) => { sent.push({ key: init.headers["Idempotency-Key"], body: Buffer.from(init.body).toString("utf8") }); return new Response(JSON.stringify({ name: "application_error" }), { status: 500 }); };
    const r2 = await e1.sendCampaignEmailToRecipient(admin, OWNER, edited, eligible.approvalId, { contact: "two@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: failing, apiKey: "k" } });
    assert.equal(r2.status, "unknown");
    const keyFirst = sent.at(-1).key;
    const bodyFirst = sent.at(-1).body;

    // Owner Resolve: same bytes, same key; provider now returns the id.
    const resolved = await e1.resolveUnknownEnvelope(admin, OWNER, r2.envelopeId, { ...deps, transport: { fetch: acceptingFetch, apiKey: "k" } });
    assert.equal(resolved.status, "accepted", resolved.detail);
    assert.equal(sent.at(-1).key, keyFirst);
    assert.equal(sent.at(-1).body, bodyFirst);

    // Webhook with the envelope tag → delivered; duplicate is a no-op.
    const emailId = (await su.query("select provider_email_id from public.campaign_envelope_states where envelope_id=$1", [r2.envelopeId])).rows[0].provider_email_id;
    await deliveryLib.recordDeliveryFromWebhook(admin, { provider: "resend", providerMessageId: emailId, eventId: "svix-1", eventType: "email.delivered", receivedAt: new Date().toISOString(), providerStatus: "delivered", envelopeTag: r2.envelopeId });
    await deliveryLib.recordDeliveryFromWebhook(admin, { provider: "resend", providerMessageId: emailId, eventId: "svix-1", eventType: "email.delivered", receivedAt: new Date().toISOString(), providerStatus: "delivered", envelopeTag: r2.envelopeId });
    const st = (await su.query("select s.state, s.delivery_status, cs.internal_status from public.campaign_envelope_states s join public.campaign_send_envelopes e on e.id=s.envelope_id join public.campaign_sends cs on cs.id=e.send_id where s.envelope_id=$1", [r2.envelopeId])).rows[0];
    assert.deepEqual(st, { state: "accepted", delivery_status: "delivered", internal_status: "delivered" });
    const events = (await su.query("select count(*)::int n from public.campaign_envelope_events where envelope_id=$1", [r2.envelopeId])).rows[0].n;
    assert.equal(events, 1);

    // A branding change after approval: eligibility drops; sending is refused.
    await su.query("update public.businesses set brand_name='Synra Bistro' where owner_user_id=$1", [OWNER]);
    const afterBrand = await e1.assertSendEligible(admin, OWNER, campaign.id);
    assert.deepEqual([afterBrand.ok, afterBrand.eligibility], [false, "approval_stale_dependencies"]);
  });

  it("rejection through the legacy-named path and reject_v2 is ordered and allowed", async () => {
    const internal = await import("../../lib/mara/internal-data.ts");
    const c = await internal.createCampaign(admin, OWNER, { name: "R", content: "body" });
    const rejected = await internal.rejectCampaign(admin, OWNER, c.id);
    assert.equal(rejected.status, "rejected");
  });
});
