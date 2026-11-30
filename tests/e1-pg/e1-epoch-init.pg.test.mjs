// E1 — render-epoch initialization for owners WITHOUT an epoch row (real PG).
//
// Owners that existed before migration A2 (0082), and owners created after it
// whose epoch row was never touched, are read as the implicit initial epoch 1.
// The FIRST dependency mutation must advance past that implicit epoch so an
// earlier reviewed token, approval or envelope can never stay current.
// Reproduces the audited audience-tag-filter scenario; verifies changes during
// preview, during approval and before claim/transport; and proves two
// concurrent first mutations both advance without error.

import "../helpers/server-only-shim.mjs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyFile, connect, createDatabase, dropDatabase, waitUntilBlocked } from "./harness.mjs";
import { adapter } from "./pg-adapter.mjs";

const enabled = Boolean(process.env.E1_PG_URL);
const DB = `e1_epoch_${process.pid}`;
const ENV = {
  EMAIL_PROVIDER_API_KEY: "re_test_placeholder",
  EMAIL_FROM_ADDRESS: "hello@voommanaged.example",
  EMAIL_FROM_NAME: "Voom",
  EMAIL_WEBHOOK_SECRET: "whsec_test",
  EMAIL_UNSUBSCRIBE_SECRET: "e1_epoch_secret",
  NEXT_PUBLIC_SITE_URL: "https://app.voom.example",
};
const deps = { providerDomains: new Map(), siteUrl: ENV.NEXT_PUBLIC_SITE_URL };
const pidOf = async (c) => (await c.query("select pg_backend_pid() p")).rows[0].p;

describe("E1 render epoch for owners without an epoch row (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  let url;
  let su;
  let svc;
  let svc2;
  let admin;
  let admin2;
  let e1;
  const saved = {};
  const opened = [];

  // Owners created BEFORE A2 is applied (the production situation).
  const pre = [];
  const PRE_COUNT = 6;

  async function seedOwner(owner) {
    await su.query("insert into auth.users (id, email) values ($1, $2)", [owner, `${owner.slice(0, 8)}@owner.test`]);
    await su.query("insert into public.businesses (owner_user_id, brand_name) values ($1, 'Synra Cafe')", [owner]);
    await su.query("insert into public.contacts (owner_id, email, email_status, tags) values ($1, 'vip1@cust.test', 'subscribed', array['vip']), ($1, 'reg1@cust.test', 'subscribed', array['regular'])", [owner]);
    const audience = (await su.query("insert into public.audiences (owner_id, name, type, tag_filter) values ($1, 'VIPs', 'tag', 'vip') returning id", [owner])).rows[0].id;
    const campaign = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, objective, subject, content, audience_id, status) values ($1,'email','VIP offer','Grow','Hello VIPs','A private offer for you.',$2,'draft') returning id",
      [owner, audience],
    )).rows[0].id;
    return { owner, audience, campaign };
  }

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
    globalThis.fetch = async () => { throw new Error("unexpected network call"); };
    ({ url } = await createDatabase(DB, { stopBefore: "0082_e1_campaign_email_enforcement.sql" }));
    su = await connect(url);
    for (let i = 0; i < PRE_COUNT; i += 1) pre.push(await seedOwner(randomUUID()));
    await applyFile(url, "0082_e1_campaign_email_enforcement.sql");
    svc = await connect(url, { role: "service_role" });
    svc2 = await connect(url, { role: "service_role" });
    admin = adapter(svc);
    admin2 = adapter(svc2);
    e1 = await import("../../lib/voom/campaign-email-e1.ts");
  });

  after(async () => {
    delete globalThis.fetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    for (const c of [...opened, svc, svc2, su]) await c?.end().catch(() => {});
    if (url) await dropDatabase(DB).catch(() => {});
  });

  const epochRow = async (owner) => (await su.query("select epoch from public.voom_email_render_epochs where owner_user_id=$1", [owner])).rows[0]?.epoch ?? null;
  const approvals = async (campaign) => Number((await su.query("select count(*)::int n from public.campaign_email_approvals where campaign_id=$1", [campaign])).rows[0].n);

  /** Simulates an owner whose epoch row does not exist (never touched). */
  async function withoutEpochRow(fixture) {
    await su.query("delete from public.voom_email_render_epochs where owner_user_id=$1", [fixture.owner]);
    assert.equal(await epochRow(fixture.owner), null);
    return fixture;
  }

  it("the audited scenario: a VIP-audience review is invalidated by the FIRST tag-filter change (pre-A2 owner)", async () => {
    const f = pre[0];
    // The epoch an owner with no row (or a freshly backfilled one) reviews at.
    const reviewed = await e1.prepareApprovalPreview(admin, f.owner, f.campaign, deps);
    assert.equal(reviewed.ok, true, reviewed.error);
    assert.equal(reviewed.review.audience.name, "VIPs");
    // The audience rule changes from VIPs to regular customers.
    await su.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
    const state = await e1.readReviewState(admin, f.owner, f.campaign);
    assert.ok(state.render_epoch > reviewed.token.renderEpoch, `epoch must advance (was ${reviewed.token.renderEpoch}, now ${state.render_epoch})`);
    const approved = await e1.approveReviewedCampaignEmail(admin, f.owner, f.campaign, reviewed.token, null, deps);
    assert.deepEqual([approved.ok, approved.code], [false, "review_stale"]);
    assert.equal(await approvals(f.campaign), 0);
  });

  it("the same scenario for an owner with NO epoch row at all (created after A2, never touched)", async () => {
    const f = await withoutEpochRow(await seedOwner(randomUUID()));
    const reviewed = await e1.prepareApprovalPreview(admin, f.owner, f.campaign, deps);
    assert.equal(reviewed.ok, true, reviewed.error);
    assert.equal(reviewed.token.renderEpoch, 1, "implicit initial epoch");
    await su.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
    assert.ok(Number(await epochRow(f.owner)) > 1, "the first mutation must create the row ABOVE the implicit epoch");
    const approved = await e1.approveReviewedCampaignEmail(admin, f.owner, f.campaign, reviewed.token, null, deps);
    assert.deepEqual([approved.ok, approved.code], [false, "review_stale"]);
    // Directly against the database, bypassing the application check.
    const t = reviewed.template;
    const manifest = {
      material_sha256: reviewed.token.materialSha256, render_sha256: reviewed.token.renderSha256, subject: t.subject,
      html_template: t.htmlTemplate, text_template: t.textTemplate, from_header: t.fromHeader, reply_to: t.replyTo,
      sender_mode: t.senderMode, unsubscribe_base: t.unsubscribeBase, renderer_version: t.rendererVersion,
    };
    await assert.rejects(
      svc.query("select public.approve_campaign_email_v2($1,$2,$3,1,$4::jsonb,null)", [f.owner, f.campaign, reviewed.token.contentVersion, JSON.stringify(manifest)]),
      /approval_dependencies_stale/,
    );
    assert.equal(await approvals(f.campaign), 0);
  });

  for (const [label, mutate] of [
    ["branding", (f) => su.query("update public.businesses set brand_name='Synra Bistro' where owner_user_id=$1", [f.owner])],
    ["sender identity", (f) => su.query("insert into public.voom_email_identities (owner_user_id, display_name, from_address) values ($1,'Synra','hello@synra.example')", [f.owner])],
    ["email asset", (f) => su.query("insert into public.voom_email_assets (owner_user_id, public_path, public_url, mime_type, byte_size, alt_text, width, height, source_kind, status) values ($1,'owner/assets/a-long-name.png','https://cdn.test/a.png','image/png',10,'alt',100,100,'uploaded','ready')", [f.owner])],
  ]) {
    it(`the first ${label} change for an owner without an epoch row invalidates the reviewed token`, async () => {
      const f = await withoutEpochRow(await seedOwner(randomUUID()));
      const reviewed = await e1.prepareApprovalPreview(admin, f.owner, f.campaign, deps);
      assert.equal(reviewed.ok, true, reviewed.error);
      await mutate(f);
      // Database-level: the epoch itself must advance (not only the render bytes).
      const state = await e1.readReviewState(admin, f.owner, f.campaign);
      assert.ok(state.render_epoch > reviewed.token.renderEpoch, `${label}: epoch must advance past ${reviewed.token.renderEpoch}`);
      const approved = await e1.approveReviewedCampaignEmail(admin, f.owner, f.campaign, reviewed.token, null, deps);
      assert.deepEqual([approved.ok, approved.code], [false, "review_stale"], `${label} must invalidate`);
    });
  }

  it("a tag-filter change committed DURING preview preparation refuses the preview", async () => {
    const f = await withoutEpochRow(pre[1]);
    let fired = false;
    const racing = adapter(svc, {
      afterRpc: async (name) => {
        if (name === "campaign_email_review_state" && !fired) {
          fired = true;
          await su.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
        }
      },
    });
    const p = await e1.prepareApprovalPreview(racing, f.owner, f.campaign, deps);
    assert.equal(fired, true);
    assert.deepEqual([p.ok, p.status], [false, 409]);
  });

  it("an approval waits for an uncommitted FIRST tag-filter change and is then refused", async () => {
    const f = await withoutEpochRow(pre[2]);
    const reviewed = await e1.prepareApprovalPreview(admin, f.owner, f.campaign, deps);
    assert.equal(reviewed.token.renderEpoch, 1);
    const writer = await connect(url);
    opened.push(writer);
    await writer.query("begin");
    await writer.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
    const pid = await pidOf(svc2);
    const pending = e1.approveReviewedCampaignEmail(admin2, f.owner, f.campaign, reviewed.token, null, deps);
    // The approval's epoch lock (L4) must wait for the writer's first-row insert.
    await waitUntilBlocked(su, pid);
    await writer.query("commit");
    const result = await pending;
    assert.deepEqual([result.ok, result.code], [false, "review_stale"]);
    assert.equal(await approvals(f.campaign), 0);
  });

  it("a tag-filter change after approval blocks the claim, and after a claim blocks transport", async () => {
    const f = pre[3];
    const reviewed = await e1.prepareApprovalPreview(admin, f.owner, f.campaign, deps);
    const approved = await e1.approveReviewedCampaignEmail(admin, f.owner, f.campaign, reviewed.token, null, deps);
    assert.equal(approved.ok, true, approved.error);
    const campaign = (await su.query("select * from public.voom_campaigns where id=$1", [f.campaign])).rows[0];
    const calls = [];
    const transport = { fetch: async () => { calls.push(1); return new Response(JSON.stringify({ id: "em_x" }), { status: 200 }); }, apiKey: "k" };

    // Claim an envelope (created, not yet transmitted) through the database.
    const unsub = `https://app.voom.example/unsubscribe?token=`;
    const { mintUnsubscribeToken } = await import("../../lib/email/branded/unsubscribe.ts");
    const claimed = (await svc.query("select public.claim_campaign_send_v2($1,$2,$3,'vip1@cust.test',null,'t',$4,true) r",
      [f.owner, f.campaign, approved.approvalId, `${unsub}${mintUnsubscribeToken(f.owner, "vip1@cust.test")}`])).rows[0].r;
    assert.equal(claimed.outcome, "claimed");

    await su.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
    // A new claim is refused…
    const blocked = await e1.sendCampaignEmailToRecipient(admin, f.owner, campaign, approved.approvalId,
      { contact: "reg1@cust.test", contactName: null, audienceSend: true, consentSource: "t" }, { ...deps, transport });
    assert.equal(blocked.status, "blocked");
    // …and the already-created envelope may not start transport.
    const begun = (await svc.query("select public.begin_campaign_send_transport($1,$2,'initial',$3,$4,true) r",
      [f.owner, claimed.envelope_id, reviewed.template.fromHeader, unsub])).rows[0].r;
    assert.equal(begun.ok, false);
    assert.equal(calls.length, 0, "nothing reached the provider");
    const elig = await e1.readE1DeliveryState(admin, f.owner, f.campaign);
    assert.equal(elig.eligibility, "approval_stale_dependencies");
  });

  it("two concurrent FIRST dependency changes both advance the epoch without error", async () => {
    const f = await withoutEpochRow(pre[4]);
    const a = await connect(url);
    const b = await connect(url);
    opened.push(a, b);
    await a.query("begin");
    await a.query("update public.audiences set tag_filter='regular' where id=$1", [f.audience]);
    await b.query("begin");
    const pidB = await pidOf(b);
    const pending = b.query("update public.businesses set brand_name='Synra Two' where owner_user_id=$1", [f.owner]);
    await waitUntilBlocked(su, pidB);
    await a.query("commit");
    await pending;
    await b.query("commit");
    assert.equal(Number(await epochRow(f.owner)), 3, "implicit 1 → 2 → 3");
  });

  it("pre-A2 owners are covered: an epoch row exists for every existing owner after A2", async () => {
    const missing = (await su.query(
      "select count(*)::int n from auth.users u where not exists (select 1 from public.voom_email_render_epochs e where e.owner_user_id = u.id) and u.id = any($1)",
      [pre.map((p) => p.owner)],
    )).rows[0].n;
    assert.equal(missing, 0);
  });
});
