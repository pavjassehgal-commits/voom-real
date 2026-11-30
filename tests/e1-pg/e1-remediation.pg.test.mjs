// E1 remediation — regressions for the independent audit findings, on REAL
// PostgreSQL with independent connections. Each test here fails against the
// original E1 candidate (56785da) and passes after the correction:
//
//   P1-1  atomic reviewed snapshot (Audience A → B stale preview; a version-1
//         render can never be approved as version 2)
//   P1-2  Send bound to the displayed approval (two tabs)
//   P2-1  NULL / invalid expected values refused inside the database
//   P2-2  planned-time-only timeline edits keep approval; proposed / rejected
//         workflow states are preserved
//   P2-3  explicit re-approval re-syncs timeline actions (incl. skipped)
//   P2-4  unknown is never reported as accepted / existing
//   P2-5  send controls follow current eligibility (stale dependencies)
//   P2-6  A1 → A2 → A1 keeps the A2 ordered wrappers
//
// Synthetic data only; the provider is a fake fetch; nothing leaves the host.

import "../helpers/server-only-shim.mjs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyFile, connect, createDatabase, dropDatabase, waitUntilBlocked } from "./harness.mjs";
import { adapter } from "./pg-adapter.mjs";

const enabled = Boolean(process.env.E1_PG_URL);
const DB = `e1_fix_${process.pid}`;
const DBM = `e1_fix_mig_${process.pid}`;
const ENV = {
  EMAIL_PROVIDER_API_KEY: "re_test_placeholder",
  EMAIL_FROM_ADDRESS: "hello@voommanaged.example",
  EMAIL_FROM_NAME: "Voom",
  EMAIL_WEBHOOK_SECRET: "whsec_test",
  EMAIL_UNSUBSCRIBE_SECRET: "e1_fix_secret",
  NEXT_PUBLIC_SITE_URL: "https://app.voom.example",
};
const deps = { providerDomains: new Map(), siteUrl: ENV.NEXT_PUBLIC_SITE_URL };

async function expectError(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    assert.match(String(error.message), pattern);
    return error;
  }
  assert.fail(`expected error ${pattern}`);
}

const pidOf = async (c) => (await c.query("select pg_backend_pid() p")).rows[0].p;

function recordingFetch(status, body) {
  const calls = [];
  const fn = async (_url, init) => {
    calls.push({ key: init.headers["Idempotency-Key"], body: Buffer.from(init.body).toString("utf8") });
    return new Response(JSON.stringify(typeof body === "function" ? body(calls.length) : body), { status });
  };
  fn.calls = calls;
  return fn;
}

describe("E1 remediation (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  let url;
  let su;
  let svc;
  let svc2;
  let admin;
  let admin2;
  const OWNER = randomUUID();
  const OTHER = randomUUID();
  let audA;
  let audB;
  const saved = {};
  let internal;
  let e1;
  let server;

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
    globalThis.fetch = async () => { throw new Error("unexpected network call"); };
    ({ url } = await createDatabase(DB));
    su = await connect(url);
    for (const owner of [OWNER, OTHER]) {
      await su.query("insert into auth.users (id, email) values ($1, $2)", [owner, `${owner.slice(0, 8)}@owner.test`]);
      await su.query("insert into public.businesses (owner_user_id, brand_name, timezone) values ($1, 'Synra Cafe', 'Asia/Dubai')", [owner]);
    }
    for (const n of [1, 2, 3]) {
      await su.query("insert into public.contacts (owner_id, email, email_status, tags) values ($1, $2, 'subscribed', array['vip'])", [OWNER, `r${n}@cust.test`]);
    }
    audA = (await su.query("insert into public.audiences (owner_id, name, type) values ($1, 'Audience A', 'all_email_subscribers') returning id", [OWNER])).rows[0].id;
    audB = (await su.query("insert into public.audiences (owner_id, name, type, tag_filter) values ($1, 'Audience B', 'tag', 'vip') returning id", [OWNER])).rows[0].id;
    svc = await connect(url, { role: "service_role" });
    svc2 = await connect(url, { role: "service_role" });
    admin = adapter(svc);
    admin2 = adapter(svc2);
    internal = await import("../../lib/mara/internal-data.ts");
    e1 = await import("../../lib/voom/campaign-email-e1.ts");
    server = await import("../../lib/campaign/server.ts");
  });

  after(async () => {
    delete globalThis.fetch;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    for (const c of [svc, svc2, su]) await c?.end().catch(() => {});
    if (url) await dropDatabase(DB).catch(() => {});
  });

  const row = async (sql, args) => (await su.query(sql, args)).rows[0];
  const approvalsOf = async (campaignId) => Number((await row("select count(*)::int n from public.campaign_email_approvals where campaign_id=$1", [campaignId])).n);

  async function approvedCampaign(extra = {}) {
    const c = await internal.createCampaign(admin, OWNER, { name: `C-${randomUUID().slice(0, 6)}`, subject: "New menu", content: "Hi there, our new menu is here.", ...extra });
    const preview = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    assert.equal(preview.ok, true, preview.error);
    const approved = await e1.approveReviewedCampaignEmail(admin, OWNER, c.id, preview.token, null, deps);
    assert.equal(approved.ok, true, approved.error);
    return { id: c.id, approvalId: approved.approvalId, token: preview.token };
  }

  // ─── P1-1 Atomic reviewed snapshot ────────────────────────────────────────

  it("P1-1: an audience change committed during preview preparation is never mixed into one review (Audience A → B)", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "Menu A", subject: "New menu", content: "Our new menu.", audience_id: audA });
    // A concurrent owner tab (independent connection) moves the audience to B
    // right after the preview read its first snapshot.
    let fired = false;
    const racing = adapter(svc, {
      afterRpc: async (name) => {
        if (name === "campaign_email_review_state" && !fired) {
          fired = true;
          await internal.updateCampaign(admin2, OWNER, c.id, { audience_id: audB });
        }
      },
    });
    const mixed = await e1.prepareApprovalPreview(racing, OWNER, c.id, deps);
    assert.equal(fired, true);
    assert.equal(mixed.ok, false, "a preview spanning two snapshots must be refused");
    assert.equal(mixed.status, 409);

    // A fresh review shows exactly the saved snapshot: audience B, version 2.
    const fresh = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    assert.equal(fresh.ok, true, fresh.error);
    assert.deepEqual(fresh.review.audience, { mode: "audience", id: audB, name: "Audience B" });
    assert.equal(fresh.token.contentVersion, 2);
    const db = await row("select content_version, public.e1_campaign_material_sha256(c) m from public.voom_campaigns c where id=$1", [c.id]);
    assert.equal(fresh.token.materialSha256, db.m);
    assert.equal(fresh.state.snapshot.audience_id, audB);
  });

  it("P1-1: a review of Audience A can never approve the campaign after it moved to Audience B", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "Menu A2", subject: "New menu", content: "Our new menu.", audience_id: audA });
    const reviewedA = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    assert.equal(reviewedA.ok, true, reviewedA.error);
    assert.equal(reviewedA.review.audience.name, "Audience A");
    await internal.updateCampaign(admin2, OWNER, c.id, { audience_id: audB });

    // The audience does not change the rendered bytes, so the original
    // candidate accepted this token once relabelled with the new version.
    const asV2 = { ...reviewedA.token, contentVersion: 2 };
    const refused = await e1.approveReviewedCampaignEmail(admin, OWNER, c.id, asV2, null, deps);
    assert.deepEqual([refused.ok, refused.code], [false, "review_stale"]);
    const plain = await e1.approveReviewedCampaignEmail(admin, OWNER, c.id, reviewedA.token, null, deps);
    assert.deepEqual([plain.ok, plain.code], [false, "review_stale"]);
    assert.equal((await row("select status from public.voom_campaigns where id=$1", [c.id])).status, "draft");
    assert.equal(await approvalsOf(c.id), 0);
  });

  it("P1-1: the database itself refuses a version-1 render recorded as version 2", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "V1", subject: "Hello", content: "Version one body." });
    const v1 = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    await internal.updateCampaign(admin, OWNER, c.id, { content: "Version two body." });
    const epoch = Number((await row("select coalesce((select epoch from public.voom_email_render_epochs where owner_user_id=$1),1) e", [OWNER])).e);
    const t = v1.template;
    const manifest = {
      material_sha256: v1.token.materialSha256, render_sha256: v1.token.renderSha256, subject: t.subject,
      html_template: t.htmlTemplate, text_template: t.textTemplate, from_header: t.fromHeader,
      reply_to: t.replyTo, sender_mode: t.senderMode, unsubscribe_base: t.unsubscribeBase, renderer_version: t.rendererVersion,
    };
    // Directly as the service role (bypassing every application check).
    await expectError(
      svc.query("select public.approve_campaign_email_v2($1,$2,2,$3,$4::jsonb,null)", [OWNER, c.id, epoch, JSON.stringify(manifest)]),
      /approval_material_mismatch/,
    );
    await expectError(
      svc.query("select public.approve_campaign_email_v2($1,$2,1,$3,$4::jsonb,null)", [OWNER, c.id, epoch, JSON.stringify(manifest)]),
      /approval_version_stale/,
    );
    assert.equal(await approvalsOf(c.id), 0);
    // The app-level token for v1 is refused too.
    const app = await e1.approveReviewedCampaignEmail(admin, OWNER, c.id, { ...v1.token, contentVersion: 2 }, null, deps);
    assert.deepEqual([app.ok, app.code], [false, "review_stale"]);
  });

  it("P1-1: the review state is one snapshot (content, audience and fingerprint agree)", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "Snap", subject: "S", content: "Body", audience_id: audA });
    const state = await e1.readReviewState(admin, OWNER, c.id);
    const db = await row("select public.e1_campaign_material_sha256(c) m, c.* from public.voom_campaigns c where id=$1", [c.id]);
    assert.equal(state.material_sha256, db.m);
    assert.equal(state.snapshot.content, db.content);
    assert.equal(state.snapshot.audience_id, db.audience_id);
    assert.equal(state.snapshot.audience_name, "Audience A");
    // Another owner sees nothing.
    assert.equal(await e1.readReviewState(admin, OTHER, c.id), null);
  });

  // ─── P1-2 Send bound to the displayed approval ────────────────────────────

  it("P1-2: two tabs — A displays approval X, B re-approves Y, A presses Send → refused, nothing sent", async () => {
    const tabA = await approvedCampaign();
    // Tab B edits and re-approves (a new exact version → approval Y).
    await internal.updateCampaign(admin2, OWNER, tabA.id, { content: "Hi there, our UPDATED menu is here." });
    const previewB = await e1.prepareApprovalPreview(admin2, OWNER, tabA.id, deps);
    const approvedB = await e1.approveReviewedCampaignEmail(admin2, OWNER, tabA.id, previewB.token, null, deps);
    assert.equal(approvedB.ok, true);
    assert.notEqual(approvedB.approvalId, tabA.approvalId);

    // Route gate: the displayed approval X is not silently replaced by Y.
    const gate = await e1.assertSendEligible(admin, OWNER, tabA.id, tabA.approvalId);
    assert.deepEqual([gate.ok, gate.eligibility], [false, "approval_changed"]);
    const missing = await e1.assertSendEligible(admin, OWNER, tabA.id, null);
    assert.deepEqual([missing.ok, missing.eligibility], [false, "approval_changed"]);

    // Claim gate (atomic, inside the database) for a caller that skips the route.
    const f = recordingFetch(200, (n) => ({ id: `em_${n}` }));
    const campaign = await row("select * from public.voom_campaigns where id=$1", [tabA.id]);
    const stale = await e1.sendCampaignEmailToRecipient(admin, OWNER, campaign, tabA.approvalId,
      { contact: "r1@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: f, apiKey: "k" } });
    assert.equal(stale.status, "blocked");
    assert.equal(f.calls.length, 0);
    assert.equal(Number((await row("select count(*)::int n from public.campaign_send_envelopes where campaign_id=$1", [tabA.id])).n), 0);

    // Tab B's own approval sends.
    const ok = await e1.sendCampaignEmailToRecipient(admin, OWNER, campaign, approvedB.approvalId,
      { contact: "r1@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: f, apiKey: "k" } });
    assert.equal(ok.status, "accepted", ok.detail);
    assert.equal(f.calls.length, 1);
  });

  it("P1-2: a claim naming X waits for a concurrent re-approval to Y and is then refused", async () => {
    const x = await approvedCampaign();
    await internal.updateCampaign(admin, OWNER, x.id, { content: "Body for Y." });
    const previewY = await e1.prepareApprovalPreview(admin, OWNER, x.id, deps);
    const t = previewY.template;
    const manifest = {
      material_sha256: previewY.token.materialSha256, render_sha256: previewY.token.renderSha256, subject: t.subject,
      html_template: t.htmlTemplate, text_template: t.textTemplate, from_header: t.fromHeader, reply_to: t.replyTo,
      sender_mode: t.senderMode, unsubscribe_base: t.unsubscribeBase, renderer_version: t.rendererVersion,
    };
    // Tab A displays the current approval Z.
    const z = await e1.approveReviewedCampaignEmail(admin, OWNER, x.id, previewY.token, null, deps);
    assert.equal(z.ok, true);
    // Tab B: edit + approve W in ONE open transaction (holds the campaign lock).
    const writer = await connect(url, { role: "service_role" });
    await writer.query("begin");
    await writer.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [OWNER, x.id, JSON.stringify({ subject: "Subject W" })]);
    const stateW = (await writer.query("select public.campaign_email_review_state($1,$2) s", [OWNER, x.id])).rows[0].s;
    await writer.query("select public.approve_campaign_email_v2($1,$2,$3,$4,$5::jsonb,null)",
      [OWNER, x.id, stateW.content_version, stateW.render_epoch, JSON.stringify({ ...manifest, material_sha256: stateW.material_sha256, subject: "Subject W" })]);
    // Tab A claims with Z on an independent connection: it must wait.
    const claimer = await connect(url, { role: "service_role" });
    const pid = await pidOf(claimer);
    const pending = claimer.query("select public.claim_campaign_send_v2($1,$2,$3,'r2@cust.test',null,'t',$4,false) r",
      [OWNER, x.id, z.approvalId, "https://app.voom.example/unsubscribe?token=x"]).then(() => null, (error) => error);
    await waitUntilBlocked(su, pid);
    await writer.query("commit");
    const error = await pending;
    assert.ok(error, "the stale claim must fail");
    assert.match(String(error.message), /campaign_not_send_eligible/);
    assert.equal(Number((await row("select count(*)::int n from public.campaign_send_envelopes where campaign_id=$1", [x.id])).n), 0);
    await expectError(
      claimer.query("select public.claim_campaign_send_v2($1,$2,null,'r2@cust.test',null,'t','x',false)", [OWNER, x.id]),
      /claim_expected_approval_required/,
    );
    await writer.end();
    await claimer.end();
  });

  it("P1-2: the owner's own session can read the approval id the editor binds Send to; others cannot", async () => {
    const c = await approvedCampaign();
    const mine = await connect(url, { role: "authenticated", jwtSub: OWNER });
    const theirs = await connect(url, { role: "authenticated", jwtSub: OTHER });
    try {
      const own = await mine.query("select approval_id, approval_provenance, content_version from public.voom_campaigns where id=$1", [c.id]);
      assert.deepEqual([own.rowCount, own.rows[0].approval_id, own.rows[0].approval_provenance], [1, c.approvalId, "owner_versioned"]);
      assert.equal((await theirs.query("select approval_id from public.voom_campaigns where id=$1", [c.id])).rowCount, 0);
      await expectError(mine.query("update public.voom_campaigns set approval_id=null where id=$1", [c.id]), /permission denied/);
    } finally {
      await mine.end();
      await theirs.end();
    }
  });

  // ─── P2-1 NULL / invalid expectations ─────────────────────────────────────

  it("P2-1: approve_campaign_email_v2 refuses NULL or malformed expected values inside the database", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "Nulls", subject: "S", content: "Body" });
    const p = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    const t = p.template;
    const good = {
      material_sha256: p.token.materialSha256, render_sha256: p.token.renderSha256, subject: t.subject,
      html_template: t.htmlTemplate, text_template: t.textTemplate, from_header: t.fromHeader, reply_to: t.replyTo,
      sender_mode: t.senderMode, unsubscribe_base: t.unsubscribeBase, renderer_version: t.rendererVersion,
    };
    const v = p.token.contentVersion;
    const ep = p.token.renderEpoch;
    const cases = [
      [null, null, good], // the original candidate APPROVED this (NULL <> x is not true)
      [null, ep, good],
      [v, null, good],
      [0, ep, good],
      [v, 0, good],
      [v, ep, null],
      [v, ep, { ...good, material_sha256: null }],
      [v, ep, { ...good, material_sha256: "abc" }],
      [v, ep, { ...good, render_sha256: undefined }],
      [v, ep, { ...good, subject: "  " }],
      [v, ep, { ...good, from_header: null }],
      [v, ep, { ...good, sender_mode: "spoofed" }],
      [v, ep, { ...good, unsubscribe_base: "javascript:alert(1)" }],
      [v, ep, { ...good, renderer_version: "" }],
    ];
    for (const [version, epoch, manifest] of cases) {
      await expectError(
        svc.query("select public.approve_campaign_email_v2($1,$2,$3,$4,$5::jsonb,null)", [OWNER, c.id, version, epoch, manifest === null ? null : JSON.stringify(manifest)]),
        /approval_expected_values_invalid/,
      );
    }
    await expectError(
      svc.query("select public.approve_campaign_email_v2(null,$1,$2,$3,$4::jsonb,null)", [c.id, v, ep, JSON.stringify(good)]),
      /approval_expected_values_invalid/,
    );
    assert.equal(await approvalsOf(c.id), 0);
    assert.equal((await row("select status from public.voom_campaigns where id=$1", [c.id])).status, "draft");
    // The valid expectation still approves.
    const ok = await svc.query("select (public.approve_campaign_email_v2($1,$2,$3,$4,$5::jsonb,null)).id", [OWNER, c.id, v, ep, JSON.stringify(good)]);
    assert.ok(ok.rows[0].id);
  });

  // ─── P2-2 / P2-3 Timeline states ──────────────────────────────────────────

  async function timeline() {
    const container = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, status, is_automated, channels, goal, start_at, end_at) values ($1,'multi','Box','draft',true,array['email'],'announce',now(),now()+interval '14 days') returning id",
      [OWNER],
    )).rows[0].id;
    const make = async (slot, status) => {
      const child = (await su.query(
        `insert into public.voom_campaigns (owner_user_id, kind, name, objective, subject, preview_text, content, status, parent_campaign_id, is_automated)
         values ($1,'email',$2,'Grow','Hello','Preview','Body text','draft',$3,true) returning id`,
        [OWNER, `Child ${slot}`, container],
      )).rows[0].id;
      const action = (await su.query(
        `insert into public.voom_campaign_actions (owner_user_id, campaign_id, slot, channel, stage, title, purpose, status, email_campaign_id, mara_content, scheduled_for, idempotency_key)
         values ($1,$2,$3,'email','awareness','E','p',$4,$5,'{}'::jsonb, now()+interval '2 days', 'idem-' || gen_random_uuid()) returning id`,
        [OWNER, container, slot, status, child],
      )).rows[0].id;
      return { child, action };
    };
    return { container, make };
  }

  const actionState = async (actionId) => row(
    "select a.status astatus, c.status cstatus, c.approval_id, c.content_version from public.voom_campaign_actions a join public.voom_campaigns c on c.id=a.email_campaign_id where a.id=$1",
    [actionId],
  );

  it("P2-2: a planned-time-only timeline edit keeps the action and email approved", async () => {
    const { container, make } = await timeline();
    const { child, action } = await make(1, "needs_approval");
    const p = await e1.prepareApprovalPreview(admin, OWNER, child, deps);
    const decided = await server.decideCampaignAction(admin, OWNER, container, action, "approve", undefined, p.token);
    assert.equal(decided.ok, true, JSON.stringify(decided.blockers));
    const before = await actionState(action);
    assert.deepEqual([before.astatus, before.cstatus], ["approved", "approved"]);

    const moved = await server.editCampaignActionContent(admin, OWNER, container, action, { scheduledFor: new Date(Date.now() + 4 * 86400000).toISOString() });
    assert.equal(moved.ok, true, JSON.stringify(moved.blockers));
    const afterMove = await actionState(action);
    assert.deepEqual(
      [afterMove.astatus, afterMove.cstatus, afterMove.approval_id, afterMove.content_version],
      ["approved", "approved", before.approval_id, before.content_version],
    );

    // A material edit still invalidates (database-enforced).
    const edited = await server.editCampaignActionContent(admin, OWNER, container, action, { body: "A genuinely edited body." });
    assert.equal(edited.ok, true, JSON.stringify(edited.blockers));
    const afterEdit = await actionState(action);
    assert.deepEqual([afterEdit.astatus, afterEdit.cstatus, afterEdit.approval_id], ["needs_approval", "draft", null]);
  });

  it("P2-2: material timeline edits preserve proposed and rejected workflow states", async () => {
    const { container, make } = await timeline();
    const proposed = await make(1, "proposed");
    const rejected = await make(2, "needs_approval");
    assert.equal((await server.decideCampaignAction(admin, OWNER, container, rejected.action, "reject")).ok, true);
    assert.equal((await actionState(rejected.action)).astatus, "skipped");

    assert.equal((await server.editCampaignActionContent(admin, OWNER, container, proposed.action, { body: "Proposed body edit." })).ok, true);
    assert.equal((await actionState(proposed.action)).astatus, "proposed");
    assert.equal((await server.editCampaignActionContent(admin, OWNER, container, rejected.action, { body: "Rejected body edit." })).ok, true);
    const r = await actionState(rejected.action);
    assert.deepEqual([r.astatus, r.cstatus], ["skipped", "rejected"]);
  });

  it("P2-3: explicit re-approval of a rejected timeline email re-syncs its action; executed actions are untouched", async () => {
    const { container, make } = await timeline();
    const one = await make(1, "needs_approval");
    const p1 = await e1.prepareApprovalPreview(admin, OWNER, one.child, deps);
    assert.equal((await server.decideCampaignAction(admin, OWNER, container, one.action, "approve", undefined, p1.token)).ok, true);
    assert.equal((await server.decideCampaignAction(admin, OWNER, container, one.action, "reject")).ok, true);
    assert.deepEqual(Object.values(await actionState(one.action)).slice(0, 2), ["skipped", "rejected"]);

    const p2 = await e1.prepareApprovalPreview(admin, OWNER, one.child, deps);
    const again = await server.decideCampaignAction(admin, OWNER, container, one.action, "approve", undefined, p2.token);
    assert.equal(again.ok, true, JSON.stringify(again.blockers));
    const s = await actionState(one.action);
    assert.deepEqual([s.astatus, s.cstatus], ["approved", "approved"]);

    // Approving from the campaign editor path (no action id) also re-syncs.
    assert.equal((await server.decideCampaignAction(admin, OWNER, container, one.action, "reject")).ok, true);
    const p3 = await e1.prepareApprovalPreview(admin, OWNER, one.child, deps);
    assert.equal((await e1.approveReviewedCampaignEmail(admin, OWNER, one.child, p3.token, null, deps)).ok, true);
    assert.equal((await actionState(one.action)).astatus, "approved");

    // An executed action is never resurrected.
    const done = await make(2, "needs_approval");
    await su.query("update public.voom_campaign_actions set status='executed' where id=$1", [done.action]);
    const p4 = await e1.prepareApprovalPreview(admin, OWNER, done.child, deps);
    assert.equal((await e1.approveReviewedCampaignEmail(admin, OWNER, done.child, p4.token, null, deps)).ok, true);
    assert.equal((await actionState(done.action)).astatus, "executed");
  });

  // ─── P2-4 / P2-5 Truthful outcomes and eligibility-driven controls ────────

  it("P2-4: an unknown outcome is reported as unknown everywhere, never as accepted or existing", async () => {
    const c = await approvedCampaign();
    const campaign = await row("select * from public.voom_campaigns where id=$1", [c.id]);
    const failing = recordingFetch(500, { name: "application_error" });
    const first = await e1.sendCampaignEmailToRecipient(admin, OWNER, campaign, c.approvalId,
      { contact: "r3@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: failing, apiKey: "k" } });
    assert.equal(first.status, "unknown");
    // Pressing Send again reports the SAME truth (the original said "existing").
    const again = await e1.sendCampaignEmailToRecipient(admin, OWNER, campaign, c.approvalId,
      { contact: "r3@cust.test", contactName: null, audienceSend: false, consentSource: "t" }, { ...deps, transport: { fetch: failing, apiKey: "k" } });
    assert.equal(again.status, "unknown");
    assert.equal(failing.calls.length, 1, "never retried automatically");

    const state = await e1.readE1DeliveryState(admin, OWNER, c.id);
    assert.equal(state.counts.unknown, 1);
    assert.equal(state.counts.accepted, 0);
    assert.equal(state.unresolved.length, 1);
    assert.equal(state.unresolved[0].replayOpen, true);
    assert.ok(!state.unresolved[0].destination.includes("r3@"), "addresses are masked");

    const base = { recipient: null, send: null, audience: null, sendsSummary: { total: 1, queued: 0, sending: 1, accepted: 0, delivered: 0, failed: 0, skipped: 0 }, state: "sending", provider: { configured: true, label: "Resend" }, canSend: true, note: "n", schemaReady: true };
    const view = e1.applyE1DeliveryTruth(base, state, { audience_id: null });
    assert.equal(view.state, "unknown");
    assert.equal(view.canSend, false);
    // Another owner never sees this campaign's envelopes.
    const other = await e1.readE1DeliveryState(admin, OTHER, c.id);
    assert.equal(other, null);
  });

  it("P2-5: a stale render dependency pauses Send in the delivery view; re-review restores it", async () => {
    const c = await approvedCampaign();
    const base = { recipient: null, send: null, audience: null, sendsSummary: { total: 0, queued: 0, sending: 0, accepted: 0, delivered: 0, failed: 0, skipped: 0 }, state: "ready", provider: { configured: true, label: "Resend" }, canSend: true, note: "n", schemaReady: true };
    const fresh = await e1.readE1DeliveryState(admin, OWNER, c.id);
    assert.equal(e1.applyE1DeliveryTruth(base, fresh, { audience_id: null }).canSend, true);

    await su.query("update public.businesses set brand_name='Synra Bistro' where owner_user_id=$1", [OWNER]);
    const stale = await e1.readE1DeliveryState(admin, OWNER, c.id);
    assert.equal(stale.eligibility, "approval_stale_dependencies");
    const view = e1.applyE1DeliveryTruth(base, stale, { audience_id: null });
    assert.equal(view.canSend, false);
    assert.match(view.note, /branding, sender or audience settings changed/);
    // Fails closed when the E1 state cannot be read.
    assert.equal(e1.applyE1DeliveryTruth(base, null, { audience_id: null }).canSend, false);

    const p = await e1.prepareApprovalPreview(admin, OWNER, c.id, deps);
    const re = await e1.approveReviewedCampaignEmail(admin, OWNER, c.id, p.token, null, deps);
    assert.equal(re.ok, true);
    const restored = await e1.readE1DeliveryState(admin, OWNER, c.id);
    assert.deepEqual([restored.eligibility, restored.approvalId], ["eligible", re.approvalId]);
    await su.query("update public.businesses set brand_name='Synra Cafe' where owner_user_id=$1", [OWNER]);
  });

  it("P2-5: a legacy (unversioned) approval is reported as needing review, never sendable", async () => {
    const c = await internal.createCampaign(admin, OWNER, { name: "Legacy", subject: "S", content: "Body" });
    await su.query("set session_replication_role = replica");
    await su.query("update public.voom_campaigns set status='approved', approved_at=now(), approval_provenance='legacy_unversioned' where id=$1", [c.id]);
    await su.query("set session_replication_role = origin");
    const state = await e1.readE1DeliveryState(admin, OWNER, c.id);
    assert.equal(state.eligibility, "legacy_approval_needs_review");
    const base = { recipient: null, send: null, audience: null, sendsSummary: { total: 0, queued: 0, sending: 0, accepted: 0, delivered: 0, failed: 0, skipped: 0 }, state: "ready", provider: { configured: true, label: "Resend" }, canSend: true, note: "n", schemaReady: true };
    assert.equal(e1.applyE1DeliveryTruth(base, state, { audience_id: null }).canSend, false);
  });
});

// ─── P2-6 Migration order A1 → A2 → A1 ──────────────────────────────────────

describe("E1 migration re-application (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  let url;
  let su;
  after(async () => {
    await su?.end().catch(() => {});
    if (url) await dropDatabase(DBM).catch(() => {});
  });

  it("P2-6: re-applying A1 after A2 keeps the ordered A2 wrappers and the original gate time", async () => {
    ({ url } = await createDatabase(DBM));
    su = await connect(url);
    const before = (await su.query("select gate_at, enforced_at from public.email_e1_cutover")).rows[0];
    assert.ok(before.enforced_at);
    const defs = async () => (await su.query(
      "select pg_get_functiondef('public.set_voom_campaign_approval(uuid,uuid,text)'::regprocedure) a, pg_get_functiondef('public.set_campaign_action_email_approval(uuid,uuid,text)'::regprocedure) b",
    )).rows[0];
    const a2 = await defs();
    assert.match(a2.a, /reject_campaign_email_v2/);
    assert.match(a2.b, /reject_campaign_email_v2/);

    await applyFile(url, "0081_e1_campaign_send_gate.sql"); // A1 again
    const again = await defs();
    assert.equal(again.a, a2.a, "A1 must not restore its own reject body");
    assert.equal(again.b, a2.b);
    const after = (await su.query("select gate_at, enforced_at from public.email_e1_cutover")).rows[0];
    assert.deepEqual(after, before);

    // Behaviour: the legacy-named reject still takes the ordered A2 path
    // (it writes the A2 audit event, which the A1 body never does).
    const owner = randomUUID();
    await su.query("insert into auth.users (id, email) values ($1,'mig@owner.test')", [owner]);
    const camp = (await su.query("insert into public.voom_campaigns (owner_user_id, kind, name, subject, content, status) values ($1,'email','M','S','B','draft') returning id", [owner])).rows[0].id;
    const svc = await connect(url, { role: "service_role" });
    try {
      await svc.query("select public.set_voom_campaign_approval($1,$2,'reject')", [owner, camp]);
      await expectError(svc.query("select public.set_voom_campaign_approval($1,$2,'approve')", [owner, camp]), /campaign_approval_requires_version/);
      await expectError(svc.query("select public.claim_campaign_send($1,$2,$3,'k')", [owner, camp, randomUUID()]), /campaign_send_requires_envelope/);
    } finally {
      await svc.end();
    }
    const audited = (await su.query("select count(*)::int n from public.campaign_email_events where campaign_id=$1 and event_type='rejected'", [camp])).rows[0].n;
    assert.equal(audited, 1);

    // A2 again is still idempotent.
    await applyFile(url, "0082_e1_campaign_email_enforcement.sql");
    assert.deepEqual((await su.query("select gate_at, enforced_at from public.email_e1_cutover")).rows[0], before);
    assert.match((await defs()).a, /reject_campaign_email_v2/);
  });
});
