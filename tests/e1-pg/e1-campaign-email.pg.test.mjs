// E1 campaign-email safety — REAL PostgreSQL suite (multi-connection).
//
// Runs only when E1_PG_URL points at a LOCAL/CI PostgreSQL 17 server (see
// tests/e1-pg/harness.mjs for the host guard). Applies the Supabase
// compatibility bootstrap plus every repository migration, then exercises the
// E1 contracts with separate connections and pg_locks-based barriers.
// Synthetic data only; no provider is ever contacted.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyFile, connect, createDatabase, dropDatabase, serverUrl, waitUntilBlocked } from "./harness.mjs";

const enabled = Boolean(process.env.E1_PG_URL);
const DB = `e1_suite_${process.pid}`;
const BASE = "https://app.test/unsubscribe?token=";
const PH = "{{voom_unsubscribe_url}}";

const b64url = (s) => Buffer.from(s, "utf8").toString("base64url");
const unsub = (owner, email) => `${BASE}${b64url(`v1:${owner}:${email}`)}.c2ln`;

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

describe("E1 campaign email (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  let url;
  let su; // superuser: setup + observer only
  const A = randomUUID();
  const B = randomUUID();
  const open = [];

  const svc = async () => {
    const c = await connect(url, { role: "service_role" });
    open.push(c);
    return c;
  };

  async function newCampaign(owner, extra = {}) {
    const { rows } = await su.query(
      `insert into public.voom_campaigns (owner_user_id, kind, name, objective, audience, subject, preview_text, content, cta_url, audience_id, status, parent_campaign_id, is_automated)
       values ($1, 'email', $2, 'Grow', 'Everyone', 'Hello', 'Preview', 'Body text', null, $3, 'draft', $4, $5) returning *`,
      [owner, extra.name ?? `C-${randomUUID().slice(0, 8)}`, extra.audienceId ?? null, extra.parent ?? null, Boolean(extra.parent)],
    );
    return rows[0];
  }

  async function epochOf(owner) {
    const { rows } = await su.query("select coalesce((select epoch from public.voom_email_render_epochs where owner_user_id=$1), 1) e", [owner]);
    return Number(rows[0].e);
  }

  async function manifestFor(campaignId, over = {}) {
    const { rows } = await su.query("select public.e1_campaign_material_sha256(c) m from public.voom_campaigns c where id=$1", [campaignId]);
    return {
      material_sha256: rows[0].m,
      render_sha256: "a".repeat(64),
      subject: "Hello",
      html_template: `<p>Hi there</p><a href="${PH}">Unsubscribe</a>`,
      text_template: `Hi there\nUnsubscribe: ${PH}`,
      from_header: "Shop <hello@shop.test>",
      reply_to: null,
      sender_mode: "voom_fallback",
      unsubscribe_base: BASE,
      renderer_version: "r1",
      ...over,
    };
  }

  async function approve(client, owner, campaign, over = {}) {
    const { rows: cur } = await su.query("select content_version from public.voom_campaigns where id=$1", [campaign.id]);
    const version = over.version ?? cur[0].content_version;
    const epoch = over.epoch ?? (await epochOf(owner));
    const manifest = over.manifest ?? (await manifestFor(campaign.id));
    const { rows } = await client.query(
      "select * from public.approve_campaign_email_v2($1,$2,$3,$4,$5::jsonb,'test')",
      [owner, campaign.id, version, epoch, JSON.stringify(manifest)],
    );
    return rows[0];
  }

  async function claim(client, owner, campaign, approvalId, email, opts = {}) {
    const { rows } = await client.query(
      "select public.claim_campaign_send_v2($1,$2,$3,$4,$5,$6,$7,$8) r",
      [owner, campaign.id, approvalId, email, null, "test", opts.unsub ?? unsub(owner, email), opts.audience ?? false],
    );
    return rows[0].r;
  }

  async function begin(client, owner, envelopeId, kind = "initial", over = {}) {
    const { rows } = await client.query(
      "select public.begin_campaign_send_transport($1,$2,$3,$4,$5,$6) r",
      [owner, envelopeId, kind, over.from ?? "Shop <hello@shop.test>", over.base ?? BASE, over.sigValid ?? true],
    );
    return rows[0].r;
  }

  async function outcome(client, owner, envelopeId, attemptNo, kind, emailId = null, http = null) {
    const { rows } = await client.query(
      "select public.record_campaign_send_outcome_v2($1,$2,$3,$4,$5,$6,$7) r",
      [owner, envelopeId, attemptNo, kind, http, kind === "accepted" ? null : `HTTP_${http ?? 0}`, emailId],
    );
    return rows[0].r;
  }

  async function webhook(client, tag, emailId, eventId, type) {
    const { rows } = await client.query("select public.record_campaign_envelope_webhook($1,$2,$3,$4,now()) r", [tag, emailId, eventId, type]);
    return rows[0].r;
  }

  const stateOf = async (envelopeId) =>
    (await su.query("select * from public.campaign_envelope_states where envelope_id=$1", [envelopeId])).rows[0];

  before(async () => {
    serverUrl();
    ({ url } = await createDatabase(DB));
    su = await connect(url);
    for (const owner of [A, B]) {
      await su.query("insert into auth.users (id, email) values ($1, $2)", [owner, `${owner.slice(0, 8)}@owner.test`]);
      await su.query("insert into public.businesses (owner_user_id, brand_name) values ($1, 'Shop')", [owner]);
      for (const n of [1, 2, 3, 4, 5, 6]) {
        await su.query("insert into public.contacts (owner_id, email, email_status, tags) values ($1, $2, 'subscribed', array['vip'])", [owner, `r${n}@cust.test`]);
      }
    }
  });

  after(async () => {
    for (const c of open) await c.end().catch(() => {});
    if (su) await su.end().catch(() => {});
    if (url) await dropDatabase(DB).catch(() => {});
  });

  // ── 1. Privileges ──────────────────────────────────────────────────────
  it("service_role cannot write campaigns, sends or E1 tables directly", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    await expectError(s.query("insert into public.voom_campaigns (owner_user_id, kind, name, status) values ($1,'email','x','draft')", [A]), /permission denied/);
    await expectError(s.query("update public.voom_campaigns set subject='x' where id=$1", [c.id]), /permission denied/);
    await expectError(s.query("update public.voom_campaigns set status='approved' where id=$1", [c.id]), /permission denied/);
    await expectError(s.query("delete from public.voom_campaigns where id=$1", [c.id]), /permission denied/);
    await expectError(s.query("truncate public.voom_campaigns cascade"), /permission denied/);
    await expectError(s.query("insert into public.campaign_sends (owner_user_id) values ($1)", [A]), /permission denied/);
    await expectError(s.query("insert into public.campaign_email_approvals (owner_user_id) values ($1)", [A]), /permission denied/);
    await expectError(s.query("update public.campaign_envelope_states set state='accepted'"), /permission denied/);
    await expectError(s.query("create or replace function public.e1_evil() returns trigger language plpgsql as $$ begin return new; end $$"), /permission denied/);
    const { rows } = await su.query(`select
      has_table_privilege('service_role','public.voom_campaigns','TRIGGER') t1,
      has_table_privilege('service_role','public.voom_campaign_actions','UPDATE') act_upd,
      has_column_privilege('service_role','public.voom_campaign_actions','status','UPDATE') act_status,
      has_column_privilege('service_role','public.voom_campaign_actions','title','UPDATE') act_title,
      has_table_privilege('anon','public.campaign_send_envelopes','SELECT') anon_env,
      has_table_privilege('authenticated','public.campaign_send_envelopes','TRUNCATE') auth_env_tr,
      has_table_privilege('service_role','public.campaign_send_envelopes','SELECT') svc_env_sel,
      has_function_privilege('authenticated','public.approve_campaign_email_v2(uuid,uuid,integer,bigint,jsonb,text)','EXECUTE') auth_approve,
      has_function_privilege('service_role','public.e1_update_campaign_action_content_body(uuid,uuid,jsonb,text,boolean)','EXECUTE') svc_body`);
    assert.deepEqual(rows[0], { t1: false, act_upd: false, act_status: true, act_title: false, anon_env: false, auth_env_tr: false, svc_env_sel: true, auth_approve: false, svc_body: false });
  });

  // ── 2. Approval forgery ────────────────────────────────────────────────
  it("no legacy RPC, direct write, insert or reused approval can manufacture approval", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    await expectError(s.query("select public.set_voom_campaign_approval($1,$2,'approve')", [A, c.id]), /campaign_approval_requires_version/);
    // Even the table owner cannot approve without an approval row from THIS transaction.
    await expectError(su.query("update public.voom_campaigns set status='approved', approved_at=now() where id=$1", [c.id]), /campaign_approval_not_authorized/);
    const ins = await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, status, approved_at, content) values ($1,'email','auto','approved',now(),'b') returning status, approved_at",
      [A],
    );
    assert.deepEqual(ins.rows[0], { status: "draft", approved_at: null });

    const approval = await approve(s, A, c);
    await s.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ content: "Changed body" })]);
    // Re-attach the old approval row from an earlier transaction: refused (version + xid).
    await expectError(
      su.query("update public.voom_campaigns set status='approved', approved_at=now(), approval_id=$2, approval_provenance='owner_versioned' where id=$1", [c.id, approval.id]),
      /campaign_approval_not_authorized|content_version_is_managed/,
    );
    // A later-named BEFORE trigger cannot defeat the AFTER final-state check.
    await su.query(`create or replace function public.zz_test_force_approve() returns trigger language plpgsql as $$
      begin if new.name = 'force-me' then new.status := 'approved'; new.approved_at := now(); new.approval_provenance := 'owner_versioned'; end if; return new; end $$`);
    await su.query("create trigger zzzz_test_force before update on public.voom_campaigns for each row execute function public.zz_test_force_approve()");
    try {
      await expectError(su.query("update public.voom_campaigns set name='force-me' where id=$1", [c.id]), /campaign_approval_not_authorized/);
    } finally {
      await su.query("drop trigger zzzz_test_force on public.voom_campaigns");
      await su.query("drop function public.zz_test_force_approve()");
    }
  });

  it("autopilot-style approved email actions are coerced to needs_approval", async () => {
    const container = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, status, is_automated, channels, goal, start_at, end_at) values ($1,'multi','Box','draft',true,array['email'],'announce',now(),now()+interval '7 days') returning id",
      [A],
    )).rows[0].id;
    const child = await newCampaign(A, { parent: container });
    const { rows } = await su.query(
      `insert into public.voom_campaign_actions (owner_user_id, campaign_id, slot, channel, stage, title, purpose, status, email_campaign_id, scheduled_for, idempotency_key)
       values ($1,$2,0,'email','awareness','E','p','approved',$3, now()+interval '1 day', 'idem-' || gen_random_uuid()) returning status`,
      [A, container, child.id],
    );
    assert.equal(rows[0].status, "needs_approval");
    const s = await svc();
    await expectError(s.query("select public.set_campaign_action_email_approval($1, (select id from public.voom_campaign_actions where email_campaign_id=$2), 'approve')", [A, child.id]), /campaign_approval_requires_version/);
  });

  // ── 3. Stale versions / material / epoch ───────────────────────────────
  it("approval requires the exact version, material hash, epoch and one placeholder", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    await expectError(approve(s, A, c, { version: 2 }), /approval_version_stale/);
    await expectError(approve(s, A, c, { epoch: 999 }), /approval_dependencies_stale/);
    await expectError(approve(s, A, c, { manifest: await manifestFor(c.id, { material_sha256: "0".repeat(64) }) }), /approval_material_mismatch/);
    await expectError(approve(s, A, c, { manifest: await manifestFor(c.id, { html_template: "<p>no link</p>" }) }), /approval_template_invalid/);
    await expectError(approve(s, A, c, { manifest: await manifestFor(c.id, { text_template: `${PH} ${PH}` }) }), /approval_template_invalid/);
    const ok = await approve(s, A, c);
    assert.equal(ok.content_version, 1);
    // Repeating the identical approval returns the same row (envelopes stay valid).
    const again = await approve(s, A, c);
    assert.equal(again.id, ok.id);
    const n = (await su.query("select count(*)::int n from public.campaign_email_approvals where campaign_id=$1", [c.id])).rows[0].n;
    assert.equal(n, 1);
  });

  // ── 4. Planned-time and material edits ─────────────────────────────────
  it("planned-time-only edits keep approval; material edits invalidate it", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    await approve(s, A, c);
    const t = new Date(Date.now() + 86400000).toISOString();
    let r = (await s.query("select * from public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ proposed_send_at: t })])).rows[0];
    assert.equal(r.status, "approved");
    assert.equal(r.content_version, 1);
    r = (await s.query("select * from public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ subject: "New subject" })])).rows[0];
    assert.equal(r.status, "draft");
    assert.equal(r.content_version, 2);
    assert.equal(r.approval_id, null);
    assert.equal(r.approved_at, null);
    const elig = (await s.query("select public.campaign_email_send_eligibility($1,$2) e", [A, c.id])).rows[0].e;
    assert.equal(elig, "not_approved");
  });

  // ── 5. Concurrency: edit vs claim ──────────────────────────────────────
  it("an edit waits for an in-flight claim, then is refused by the content lock; v1 stays intact", async () => {
    const [x, y] = [await svc(), await svc()];
    const c = await newCampaign(A);
    const appr = await approve(x, A, c);
    await x.query("begin");
    const claimed = await claim(x, A, c, appr.id, "r1@cust.test");
    assert.equal(claimed.outcome, "claimed");
    const yPid = await pidOf(y);
    const edit = y.query("select * from public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ content: "Edited while claiming" })]);
    await waitUntilBlocked(su, yPid);
    await x.query("commit");
    await expectError(edit, /campaign_content_locked/);
    const camp = (await su.query("select status, content_version, approval_id from public.voom_campaigns where id=$1", [c.id])).rows[0];
    assert.deepEqual([camp.status, camp.content_version, camp.approval_id], ["approved", 1, appr.id]);
    const env = (await su.query("select content_version from public.campaign_send_envelopes where id=$1", [claimed.envelope_id])).rows[0];
    assert.equal(env.content_version, 1);
  });

  it("an edit that commits before a claim makes the claim fail as stale", async () => {
    const [x, y] = [await svc(), await svc()];
    const c = await newCampaign(A);
    const appr = await approve(x, A, c);
    await x.query("begin");
    await x.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ content: "Edit first" })]);
    const yPid = await pidOf(y);
    const pending = claim(y, A, c, appr.id, "r2@cust.test");
    await waitUntilBlocked(su, yPid);
    await x.query("commit");
    await expectError(pending, /campaign_not_send_eligible/);
    const n = (await su.query("select count(*)::int n from public.campaign_send_envelopes where campaign_id=$1", [c.id])).rows[0].n;
    assert.equal(n, 0);
  });

  // NOTE: material edits after a claim exists are refused (content lock) once committed.
  it("material edits are refused once a send envelope exists (content lock)", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    await claim(s, A, c, appr.id, "r1@cust.test");
    await expectError(s.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ content: "late" })]), /campaign_content_locked/);
  });

  it("approve waits for a concurrent edit and then fails as stale", async () => {
    const [x, y] = [await svc(), await svc()];
    const c = await newCampaign(A);
    const manifest = await manifestFor(c.id);
    await x.query("begin");
    await x.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, c.id, JSON.stringify({ content: "Racing edit" })]);
    const yPid = await pidOf(y);
    const appr = y.query("select * from public.approve_campaign_email_v2($1,$2,1,$3,$4::jsonb,'t')", [A, c.id, await epochOf(A), JSON.stringify(manifest)]);
    await waitUntilBlocked(su, yPid);
    await x.query("commit");
    await expectError(appr, /approval_version_stale/);
  });

  it("concurrent claims: same recipient → one envelope; different recipients → parallel", async () => {
    const [x, y, z] = [await svc(), await svc(), await svc()];
    const c = await newCampaign(A);
    const appr = await approve(x, A, c);
    await x.query("begin");
    await claim(x, A, c, appr.id, "r1@cust.test");
    // Different recipient proceeds while x is still open (shared campaign lock).
    const other = await claim(z, A, c, appr.id, "r2@cust.test");
    assert.equal(other.outcome, "claimed");
    const yPid = await pidOf(y);
    const dup = claim(y, A, c, appr.id, "r1@cust.test");
    await waitUntilBlocked(su, yPid);
    await x.query("commit");
    const second = await dup;
    assert.equal(second.outcome, "envelope_exists");
    const n = (await su.query("select count(*)::int n from public.campaign_send_envelopes e join public.campaign_recipients r on r.id=e.recipient_id where e.campaign_id=$1 and r.contact='r1@cust.test'", [c.id])).rows[0].n;
    assert.equal(n, 1);
  });

  // ── 6. Render-dependency invalidation ──────────────────────────────────
  it("every renderer dependency bumps the epoch; unrelated columns do not", async () => {
    const owner = B;
    const bumps = async (sql, params, expected) => {
      const before = await epochOf(owner);
      await su.query(sql, params);
      const afterE = await epochOf(owner);
      assert.equal(afterE - before > 0, expected, sql);
    };
    const asset = (await su.query(
      "insert into public.voom_email_assets (owner_user_id, public_path, public_url, mime_type, byte_size, alt_text, width, height, source_kind, status) values ($1,'owner/assets/a-long-name.png','https://cdn.test/a.png','image/png',10,'alt',100,100,'uploaded','ready') returning id",
      [owner],
    ).catch(async (e) => { throw new Error(`asset insert: ${e.message}`); })).rows[0].id;
    assert.ok(await epochOf(owner) >= 2, "insert bumps");
    await bumps("update public.voom_email_assets set alt_text='new alt' where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set width=200 where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set height=50 where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set mime_type='image/jpeg' where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set created_at=created_at - interval '1 day' where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set status='removed' where id=$1", [asset], true);
    await bumps("update public.voom_email_assets set updated_at=now() where id=$1", [asset], false);
    await bumps("insert into public.voom_email_brands (owner_user_id, primary_color) values ($1,'#111111')", [owner], true);
    await bumps("update public.voom_email_brands set logo_asset_id=$2 where owner_user_id=$1", [owner, asset], true);
    await bumps("update public.voom_email_brands set footer_line='f' where owner_user_id=$1", [owner], true);
    await bumps("insert into public.voom_email_identities (owner_user_id, display_name, from_address) values ($1,'Shop','hi@shop.test')", [owner], true);
    await bumps("update public.voom_email_identities set display_name='Shop 2' where owner_user_id=$1", [owner], true);
    await bumps("update public.businesses set brand_name='Shop B' where owner_user_id=$1", [owner], true);
    await bumps("update public.businesses set brand_personality=array['bold'] where owner_user_id=$1", [owner], true);
    await bumps("update public.businesses set timezone='Asia/Dubai' where owner_user_id=$1", [owner], false);
    const aud = (await su.query("insert into public.audiences (owner_id, name, type, tag_filter) values ($1,'VIP','tag','vip') returning id", [owner])).rows[0].id;
    await bumps("update public.audiences set tag_filter='gold' where id=$1", [aud], true);
    await bumps("update public.audiences set name='Renamed' where id=$1", [aud], false);
    await bumps("delete from public.voom_email_assets where id=$1", [asset], true);
  });

  it("a dependency change after approval blocks claims and created envelopes", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const claimed = await claim(s, A, c, appr.id, "r3@cust.test");
    await su.query("update public.businesses set brand_name='Renamed Shop' where owner_user_id=$1", [A]);
    await expectError(claim(s, A, c, appr.id, "r4@cust.test"), /approval_dependencies_stale/);
    const r = await begin(s, A, claimed.envelope_id);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "dependencies_changed");
    assert.equal((await stateOf(claimed.envelope_id)).state, "blocked_dependency");
    assert.equal((await s.query("select public.campaign_email_send_eligibility($1,$2) e", [A, c.id])).rows[0].e, "approval_stale_dependencies");
  });

  it("a brand update waits for an in-flight claim (epoch lock), then bumps", async () => {
    const [x] = [await svc()];
    const c = await newCampaign(A);
    const appr = await approve(x, A, c);
    const before = await epochOf(A);
    await x.query("begin");
    await claim(x, A, c, appr.id, "r5@cust.test");
    const w = await connect(url);
    open.push(w);
    const wPid = await pidOf(w);
    const upd = w.query("update public.businesses set brand_description='new' where owner_user_id=$1", [A]);
    await waitUntilBlocked(su, wPid);
    await x.query("commit");
    await upd;
    assert.equal(await epochOf(A), before + 1);
  });

  // ── 7. Live eligibility ───────────────────────────────────────────────
  it("unsubscribe binding, suppression and opt-out are live checks", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    await expectError(claim(s, A, c, appr.id, "r1@cust.test", { unsub: unsub(A, "other@cust.test") }), /unsubscribe_url_mismatch/);
    await expectError(claim(s, A, c, appr.id, "r1@cust.test", { unsub: unsub(B, "r1@cust.test") }), /unsubscribe_url_mismatch/);
    const claimed = await claim(s, A, c, appr.id, "r6@cust.test");
    await su.query("insert into public.voom_email_suppressions (owner_id, email, reason) values ($1,'r6@cust.test','manual')", [A]);
    const r = await begin(s, A, claimed.envelope_id);
    assert.deepEqual([r.ok, r.reason], [false, "recipient_suppressed"]);
    assert.equal((await stateOf(claimed.envelope_id)).state, "blocked");
    await expectError(claim(s, A, c, appr.id, "r6@cust.test"), /recipient_suppressed/);
    const sig = await claim(s, A, c, appr.id, "r2@cust.test");
    const bad = await begin(s, A, sig.envelope_id, "initial", { sigValid: false });
    assert.equal(bad.reason, "unsubscribe_signature_invalid");
    const sender = await claim(s, A, c, appr.id, "r3@cust.test");
    const chg = await begin(s, A, sender.envelope_id, "initial", { from: "Voom <noreply@voom.test>" });
    assert.equal(chg.reason, "sender_changed");
  });

  it("audience sends re-check live membership", async () => {
    const s = await svc();
    const aud = (await su.query("insert into public.audiences (owner_id, name, type, tag_filter) values ($1,'VIP','tag','vip') returning id", [A])).rows[0].id;
    const c = await newCampaign(A, { audienceId: aud });
    const appr = await approve(s, A, c);
    await expectError(claim(s, A, c, appr.id, "r1@cust.test", { audience: false }), /campaign_recipient_mode_mismatch/);
    await expectError(claim(s, A, c, appr.id, "nobody@cust.test", { audience: true }), /recipient_not_eligible/);
    const ok = await claim(s, A, c, appr.id, "r1@cust.test", { audience: true });
    await su.query("update public.contacts set email_status='unsubscribed' where owner_id=$1 and email='r1@cust.test'", [A]);
    const r = await begin(s, A, ok.envelope_id);
    assert.equal(r.reason, "recipient_not_eligible");
    await su.query("update public.contacts set email_status='subscribed' where owner_id=$1 and email='r1@cust.test'", [A]);
  });

  // ── 8. Envelope immutability, transport, deadline ─────────────────────
  it("envelopes are exact, immutable and use one idempotency key forever", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const claimed = await claim(s, A, c, appr.id, "r1@cust.test");
    const env = (await su.query("select * from public.campaign_send_envelopes where id=$1", [claimed.envelope_id])).rows[0];
    const body = JSON.parse(env.request_body);
    assert.deepEqual(body.to, ["r1@cust.test"]);
    assert.ok(body.html.includes(unsub(A, "r1@cust.test")) && !body.html.includes(PH));
    assert.deepEqual(body.tags, [
      { name: "voom_envelope_id", value: env.id },
      { name: "voom_campaign_id", value: c.id },
    ]);
    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(Buffer.from(env.request_body, "utf8")).digest("hex"), env.request_sha256);
    await expectError(su.query("update public.campaign_send_envelopes set subject='x' where id=$1", [env.id]), /e1_append_only/);
    await expectError(su.query("update public.campaign_email_approvals set subject='x' where id=$1", [appr.id]), /e1_append_only/);
    await expectError(su.query("truncate public.campaign_send_envelopes cascade"), /e1_append_only/);

    const t = await begin(s, A, env.id);
    assert.equal(t.ok, true);
    assert.equal(t.idempotency_key, `voom-env-${env.id}`);
    assert.equal(t.request_body, env.request_body);
    assert.ok(t.seconds_remaining <= 60 && t.seconds_remaining >= 55);
    const again = await begin(s, A, env.id);
    assert.deepEqual([again.ok, again.reason], [false, "envelope_not_created"]);
    await outcome(s, A, env.id, 1, "unknown", null, 504);
    const st = await stateOf(env.id);
    assert.equal(st.state, "unknown");
    const deadline = +st.replay_deadline;
    assert.ok(Math.abs(deadline - (+st.first_dispatch_at + 22 * 3600 * 1000)) < 1000);
    await expectError(su.query("update public.campaign_envelope_states set first_dispatch_at=now() where envelope_id=$1", [env.id]), /write_once/);
    // Replays reuse the same key and bytes and never move the deadline.
    for (const n of [2, 3]) {
      const rp = await begin(s, A, env.id, "replay");
      assert.equal(rp.ok, true);
      assert.equal(rp.attempt_no, n);
      assert.equal(rp.idempotency_key, t.idempotency_key);
      assert.equal(rp.request_body, t.request_body);
      await outcome(s, A, env.id, n, "unknown", null, 503);
      assert.equal(+(await stateOf(env.id)).replay_deadline, deadline);
    }
    // No new envelope (and so no new key) while the attempt is unresolved.
    const re = await claim(s, A, c, appr.id, "r1@cust.test");
    assert.equal(re.outcome, "envelope_exists");
    // Past the deadline (simulated by bypassing the guard as table owner): no transport.
    await su.query("alter table public.campaign_envelope_states disable trigger e1_envelope_state_guard");
    await su.query("update public.campaign_envelope_states set replay_deadline=now()-interval '1 second' where envelope_id=$1", [env.id]);
    await su.query("alter table public.campaign_envelope_states enable trigger e1_envelope_state_guard");
    const late = await begin(s, A, env.id, "replay");
    assert.deepEqual([late.ok, late.reason], [false, "replay_deadline_passed"]);
  });

  it("provider_refused is preserved: no new key, replay only before the deadline", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, "r2@cust.test");
    await begin(s, A, cl.envelope_id);
    await outcome(s, A, cl.envelope_id, 1, "provider_refused", null, 403);
    assert.equal((await stateOf(cl.envelope_id)).state, "provider_refused");
    assert.equal((await claim(s, A, c, appr.id, "r2@cust.test")).outcome, "envelope_exists");
    const keys = (await su.query("select count(distinct idempotency_key)::int n from public.campaign_send_envelopes where id=$1", [cl.envelope_id])).rows[0].n;
    assert.equal(keys, 1);
  });

  it("only a never-dispatched (blocked) envelope permits a new envelope", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, "r4@cust.test");
    await su.query("insert into public.voom_email_suppressions (owner_id, email, reason) values ($1,'r4@cust.test','bounced')", [A]);
    assert.equal((await begin(s, A, cl.envelope_id)).reason, "recipient_suppressed");
    await su.query("delete from public.voom_email_suppressions where owner_id=$1 and email='r4@cust.test'", [A]);
    const next = await claim(s, A, c, appr.id, "r4@cust.test");
    assert.equal(next.outcome, "claimed");
    assert.notEqual(next.envelope_id, cl.envelope_id);
    const seqs = (await su.query("select seq from public.campaign_send_envelopes where send_id=$1 order by seq", [next.send_id])).rows.map((r) => r.seq);
    assert.deepEqual(seqs, [1, 2]);
    // An event for the old, never-submitted envelope is an anomaly, not a state change.
    assert.equal((await webhook(s, cl.envelope_id, "em_x", `ev-${randomUUID()}`, "email.sent")).result, "anomaly");
    assert.equal((await stateOf(cl.envelope_id)).state, "blocked");
  });

  // ── 9. Outcomes and webhook ordering ──────────────────────────────────
  it("webhook-before-response, late responses, duplicates and delivery ranking", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, "r5@cust.test");
    await begin(s, A, cl.envelope_id);
    assert.equal((await webhook(s, cl.envelope_id, "em_1", "ev-a", "email.sent")).result, "accepted_evidence");
    assert.equal((await stateOf(cl.envelope_id)).state, "accepted");
    assert.equal((await outcome(s, A, cl.envelope_id, 1, "unknown", null, 504)).result, "ignored_late_outcome");
    assert.equal((await outcome(s, A, cl.envelope_id, 1, "accepted", "em_1")).result, "already_accepted");
    assert.equal((await stateOf(cl.envelope_id)).state, "accepted");
    assert.equal((await webhook(s, cl.envelope_id, "em_1", "ev-a", "email.sent")).result, "duplicate");
    assert.equal((await webhook(s, null, "em_1", "ev-b", "email.delivered")).result, "delivery_delivered");
    assert.equal((await webhook(s, null, "em_1", "ev-c", "email.delivery_delayed")).result, "recorded_only");
    await webhook(s, null, "em_1", "ev-d", "email.bounced");
    assert.equal((await stateOf(cl.envelope_id)).delivery_status, "delivered");
    await webhook(s, null, "em_1", "ev-e", "email.complained");
    assert.equal((await stateOf(cl.envelope_id)).delivery_status, "complained");
    const send = (await su.query("select internal_status from public.campaign_sends where id=$1", [cl.send_id])).rows[0];
    assert.equal(send.internal_status, "delivered");
    await expectError(su.query("update public.campaign_envelope_states set state='unknown' where envelope_id=$1", [cl.envelope_id]), /accepted_is_final/);
    assert.equal((await webhook(s, null, "em_unknown", "ev-z", "email.delivered")).result, "unmatched");
  });

  it("a conflicting provider id is flagged, never overwritten", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, `x-${randomUUID().slice(0, 8)}@cust.test`);
    await begin(s, A, cl.envelope_id);
    await outcome(s, A, cl.envelope_id, 1, "accepted", "em_A1");
    assert.equal((await webhook(s, cl.envelope_id, "em_B2", `ev-${randomUUID()}`, "email.sent")).result, "conflict");
    const st = await stateOf(cl.envelope_id);
    assert.deepEqual([st.state, st.provider_email_id, st.needs_operator], ["accepted", "em_A1", true]);
  });

  it("a stale dispatching attempt is swept to unknown and never retried automatically", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, "r3@cust.test");
    await begin(s, A, cl.envelope_id);
    await su.query("alter table public.campaign_send_attempts disable trigger e1_attempt_guard");
    await su.query("update public.campaign_send_attempts set started_at=now()-interval '20 minutes' where envelope_id=$1", [cl.envelope_id]);
    await su.query("alter table public.campaign_send_attempts enable trigger e1_attempt_guard");
    const n = (await s.query("select public.sweep_stale_campaign_dispatch($1,$2) n", [A, c.id])).rows[0].n;
    assert.equal(n, 1);
    assert.equal((await stateOf(cl.envelope_id)).state, "unknown");
    const attempts = (await su.query("select count(*)::int n from public.campaign_send_attempts where envelope_id=$1", [cl.envelope_id])).rows[0].n;
    assert.equal(attempts, 1);
  });

  // ── 10. Tenant isolation ──────────────────────────────────────────────
  it("another owner's ids are not found anywhere", async () => {
    const s = await svc();
    const c = await newCampaign(A);
    const appr = await approve(s, A, c);
    const cl = await claim(s, A, c, appr.id, `x-${randomUUID().slice(0, 8)}@cust.test`);
    await expectError(approve(s, B, c), /campaign_not_found/);
    await expectError(s.query("select public.update_email_campaign_content_v2($1,$2,'{}'::jsonb)", [B, c.id]), /campaign_not_found/);
    await expectError(s.query("select public.claim_campaign_send_v2($1,$2,$3,'r1@cust.test',null,'t',$4,false)", [B, c.id, appr.id, unsub(B, "r1@cust.test")]), /campaign_not_found/);
    await expectError(begin(s, B, cl.envelope_id), /envelope_not_found/);
    await expectError(outcome(s, B, cl.envelope_id, 1, "unknown"), /envelope_not_found/);
    assert.equal((await s.query("select public.campaign_email_send_eligibility($1,$2) e", [B, c.id])).rows[0].e, "not_found");
    const rls = await connect(url, { role: "authenticated", jwtSub: B });
    open.push(rls);
    const seen = (await rls.query("select count(*)::int n from public.voom_campaigns where id=$1", [c.id])).rows[0].n;
    assert.equal(seen, 0);
    await expectError(rls.query("select * from public.campaign_send_envelopes"), /permission denied/);
  });

  // ── 11. Linked actions and lock order under load ──────────────────────
  it("linked-action edits invalidate approval and follow the campaign→action order", async () => {
    const s = await svc();
    const container = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, status, is_automated, channels, goal, start_at, end_at) values ($1,'multi','Box2','draft',true,array['email'],'announce',now(),now()+interval '7 days') returning id",
      [A],
    )).rows[0].id;
    const child = await newCampaign(A, { parent: container });
    const action = (await su.query(
      `insert into public.voom_campaign_actions (owner_user_id, campaign_id, slot, channel, stage, title, purpose, status, email_campaign_id, mara_content, scheduled_for, idempotency_key)
       values ($1,$2,1,'email','awareness','E','p','needs_approval',$3,'{}'::jsonb, now()+interval '1 day', 'idem-' || gen_random_uuid()) returning id`,
      [A, container, child.id],
    )).rows[0].id;
    await approve(s, A, child);
    assert.equal((await su.query("select status from public.voom_campaign_actions where id=$1", [action])).rows[0].status, "approved");
    // Planned-time-only edit through the legacy-named function keeps approval.
    await s.query("select public.update_campaign_action_content($1,$2,$3::jsonb,null,false)", [A, action, JSON.stringify({ scheduledFor: new Date(Date.now() + 3 * 86400000).toISOString() })]);
    assert.equal((await su.query("select status from public.voom_campaigns where id=$1", [child.id])).rows[0].status, "approved");
    // Content edit with resetReview=false (old app behaviour) still invalidates.
    await s.query("select public.update_campaign_action_content($1,$2,$3::jsonb,null,false)", [A, action, JSON.stringify({ body: "Owner edited body" })]);
    const after = (await su.query("select c.status, c.content_version, a.status astatus from public.voom_campaigns c join public.voom_campaign_actions a on a.email_campaign_id=c.id where c.id=$1", [child.id])).rows[0];
    assert.deepEqual(after, { status: "draft", content_version: 2, astatus: "needs_approval" });
    await expectError(s.query("update public.voom_campaign_actions set status='approved' where id=$1", [action]), /email_action_approval_requires_campaign_approval/);
  });

  it("randomized mix of edits, approvals, claims, dependency writes and action edits never deadlocks", async () => {
    const conns = [];
    for (let i = 0; i < 6; i += 1) conns.push(await svc());
    const writer = await connect(url);
    open.push(writer);
    const campaigns = [];
    for (let i = 0; i < 3; i += 1) campaigns.push(await newCampaign(A));
    let deadlocks = 0;
    let other = 0;
    const container = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, status, is_automated, channels, goal, start_at, end_at) values ($1,'multi','Fuzz','draft',true,array['email'],'announce',now(),now()+interval '7 days') returning id",
      [A],
    )).rows[0].id;
    const linked = [];
    for (let i = 0; i < 2; i += 1) {
      const child = await newCampaign(A, { parent: container });
      const action = (await su.query(
        `insert into public.voom_campaign_actions (owner_user_id, campaign_id, slot, channel, stage, title, purpose, status, email_campaign_id, mara_content, scheduled_for, idempotency_key)
         values ($1,$2,$3,'email','awareness','E','p','needs_approval',$4,'{}'::jsonb, now()+interval '1 day', 'idem-' || gen_random_uuid()) returning id`,
        [A, container, 2 + i, child.id],
      )).rows[0].id;
      campaigns.push(child);
      linked.push({ child, action });
    }
    const counts = {};
    const ok = (name) => { counts[name] = (counts[name] ?? 0) + 1; };
    const pickLinked = () => linked[Math.floor(Math.random() * linked.length)];
    const ops = [
      ["edit", async (c, camp) => { if (camp.parent_campaign_id) return; await c.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, camp.id, JSON.stringify({ content: `b-${Math.random()}` })]); }],
      ["plannedTime", async (c, camp) => { if (camp.parent_campaign_id) return; await c.query("select public.update_email_campaign_content_v2($1,$2,$3::jsonb)", [A, camp.id, JSON.stringify({ proposed_send_at: new Date(Date.now() + 86400000 + Math.floor(Math.random() * 1e6)).toISOString() })]); }],
      ["actionEdit", async (c) => { const l = pickLinked(); await c.query("select public.update_campaign_action_content($1,$2,$3::jsonb,null,false)", [A, l.action, JSON.stringify({ body: `a-${Math.random()}` })]); }],
      ["approve", async (c, camp) => approve(c, A, camp)],
      ["approve", async (c, camp) => approve(c, A, camp)],
      ["claim", async (c, camp) => {
        const row = (await su.query("select approval_id from public.voom_campaigns where id=$1", [camp.id])).rows[0];
        if (!row.approval_id) throw new Error("campaign_not_send_eligible");
        await claim(c, A, camp, row.approval_id, `f-${randomUUID().slice(0, 12)}@cust.test`);
      }],
      ["claim", async (c, camp) => {
        const row = (await su.query("select approval_id from public.voom_campaigns where id=$1", [camp.id])).rows[0];
        if (!row.approval_id) throw new Error("campaign_not_send_eligible");
        await claim(c, A, camp, row.approval_id, `r${1 + Math.floor(Math.random() * 6)}@cust.test`);
      }],
      ["transport", async (c, camp) => {
        const env = (await su.query(`select e.id from public.campaign_send_envelopes e join public.campaign_envelope_states s on s.envelope_id=e.id
          where e.campaign_id=$1 and s.state='created' order by random() limit 1`, [camp.id])).rows[0];
        if (!env) throw new Error("campaign_not_send_eligible");
        const r = await begin(c, A, env.id);
        if (r.ok) await outcome(c, A, env.id, r.attempt_no, Math.random() < 0.5 ? "unknown" : "accepted", `em-${randomUUID()}`);
      }],
      ["reject", async (c, camp) => { if (Math.random() < 0.3) await c.query("select public.reject_campaign_email_v2($1,$2)", [A, camp.id]); }],
      ["brand", async () => writer.query("update public.businesses set brand_description=$2 where owner_user_id=$1", [A, `d-${Math.random()}`])],
      ["recipient", async (c, camp) => c.query("select public.add_campaign_recipient($1,$2,$3,null,now(),'fuzz')", [A, camp.id, `p-${randomUUID().slice(0, 8)}@cust.test`])],
    ];
    const tolerated = /approval_version_stale|approval_dependencies_stale|campaign_not_send_eligible|campaign_content_locked|campaign_action_locked|approval_material_mismatch|recipient_|unsubscribe|campaign_managed_by_timeline|lock timeout|canceling statement/;
    for (let round = 0; round < 200; round += 1) {
      if (round % 40 === 0) campaigns.push(await newCampaign(A));
      await Promise.all(conns.map(async (c) => {
        const camp = campaigns[Math.floor(Math.random() * campaigns.length)];
        const [name, op] = ops[Math.floor(Math.random() * ops.length)];
        try {
          await op(c, camp);
          ok(name);
        } catch (error) {
          if (error.code === "40P01") deadlocks += 1;
          else if (!tolerated.test(error.message)) { other += 1; throw error; }
        }
      }));
    }
    assert.equal(deadlocks, 0);
    assert.equal(other, 0);
    for (const name of ["edit", "plannedTime", "actionEdit", "approve", "claim", "transport", "reject", "brand", "recipient"]) {
      assert.ok((counts[name] ?? 0) >= 5, `${name} exercised only ${counts[name] ?? 0} times`);
    }
    console.log("fuzz successful operations:", JSON.stringify(counts));
    // Invariants: every envelope matches its approval's version and epoch.
    const bad = (await su.query(`select count(*)::int n from public.campaign_send_envelopes e
      join public.campaign_email_approvals a on a.id=e.approval_id
      where e.content_version <> a.content_version or e.render_epoch <> a.render_epoch or e.manifest_sha256 <> a.material_sha256`)).rows[0].n;
    assert.equal(bad, 0);
    const approvedLegacy = (await su.query("select count(*)::int n from public.voom_campaigns where kind='email' and status='approved' and approval_provenance='owner_versioned' and approval_id is null")).rows[0].n;
    assert.equal(approvedLegacy, 0);
  });

  it("account deletion cascades through immutable E1 rows", async () => {
    const owner = randomUUID();
    await su.query("insert into auth.users (id, email) values ($1,'gone@owner.test')", [owner]);
    await su.query("insert into public.contacts (owner_id, email, email_status) values ($1,'r1@cust.test','subscribed')", [owner]);
    const s = await svc();
    const c = await newCampaign(owner);
    const appr = await approve(s, owner, c);
    await claim(s, owner, c, appr.id, "r1@cust.test");
    await su.query("delete from auth.users where id=$1", [owner]);
    const left = (await su.query("select (select count(*) from public.campaign_send_envelopes where owner_user_id=$1)::int + (select count(*) from public.campaign_email_approvals where owner_user_id=$1)::int n", [owner])).rows[0].n;
    assert.equal(left, 0);
  });
});

// ── Cutover suite: legacy claims, gate, grandfathered results, old app ─────
describe("E1 cutover (real PostgreSQL)", { skip: !enabled && "E1_PG_URL not set" }, () => {
  const DBC = `e1_cutover_${process.pid}`;
  let url;
  let su;
  const O = randomUUID();
  const opened = [];

  before(async () => {
    ({ url } = await createDatabase(DBC, { stopBefore: "0081_e1_campaign_send_gate.sql" }));
    su = await connect(url);
    await su.query("insert into auth.users (id, email) values ($1,'legacy@owner.test')", [O]);
    await su.query("insert into public.businesses (owner_user_id, brand_name) values ($1,'Legacy')", [O]);
  });
  after(async () => {
    for (const c of opened) await c.end().catch(() => {});
    if (su) await su.end().catch(() => {});
    if (url) await dropDatabase(DBC).catch(() => {});
  });

  it("gate → drain → enforcement: in-flight legacy claim records; new legacy paths fail; old app fails closed", async () => {
    const s = await connect(url, { role: "service_role" });
    opened.push(s);
    // Pre-E1: a legacy approved campaign and an in-flight legacy claim.
    const camp = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, subject, content, status, approved_at) values ($1,'email','L','S','B','approved',now()) returning id",
      [O],
    )).rows[0].id;
    const failedCamp = (await su.query(
      "insert into public.voom_campaigns (owner_user_id, kind, name, subject, content, status, approved_at) values ($1,'email','F','S','B','approved',now()) returning id",
      [O],
    )).rows[0].id;
    const rcpt = (await s.query("select * from public.add_campaign_recipient($1,$2,'a@cust.test',null,now(),'t')", [O, camp])).rows[0];
    const rcptF = (await s.query("select * from public.add_campaign_recipient($1,$2,'f@cust.test',null,now(),'t')", [O, failedCamp])).rows[0];
    const failed = (await s.query("select * from public.claim_campaign_send($1,$2,$3,$4)", [O, failedCamp, rcptF.id, `k-${randomUUID()}`])).rows[0];
    await s.query("select public.record_campaign_send_provider_result($1,$2,'failed',null,null,'HTTP_403','x')", [O, failed.id]);

    await s.query("begin");
    const inflight = (await s.query("select * from public.claim_campaign_send($1,$2,$3,$4)", [O, camp, rcpt.id, `k-${randomUUID()}`])).rows[0];
    // A1 applied while the claim transaction is still open (the provider call is "in flight").
    await applyFile(url, "0081_e1_campaign_send_gate.sql");
    await s.query("commit");

    // New legacy claims and approvals are refused immediately after the gate.
    const rcpt2 = (await s.query("select * from public.add_campaign_recipient($1,$2,'b@cust.test',null,now(),'t')", [O, camp])).rows[0];
    await expectError(s.query("select public.claim_campaign_send($1,$2,$3,$4)", [O, camp, rcpt2.id, `k-${randomUUID()}`]), /campaign_send_requires_envelope/);
    await expectError(s.query("select public.set_voom_campaign_approval($1,$2,'approve')", [O, failedCamp]), /campaign_approval_requires_version/);

    // A2 enforcement.
    await applyFile(url, "0082_e1_campaign_email_enforcement.sql");
    const marks = (await su.query("select id, status, approval_provenance from public.voom_campaigns where owner_user_id=$1 order by name", [O])).rows;
    assert.ok(marks.every((m) => m.status === "approved" && m.approval_provenance === "legacy_unversioned"));
    const states = (await su.query("select id, e1_legacy_state from public.campaign_sends where owner_user_id=$1", [O])).rows;
    assert.equal(states.find((r) => r.id === inflight.id).e1_legacy_state, "legacy_inflight");
    assert.equal(states.find((r) => r.id === failed.id).e1_legacy_state, "legacy_unresolved");

    // The grandfathered in-flight result records safely.
    const rec = (await s.query("select * from public.record_campaign_send_provider_result($1,$2,'accepted','accepted','em_legacy',null,null)", [O, inflight.id])).rows[0];
    assert.equal(rec.e1_legacy_state, "legacy_accepted");

    // Old application paths against A2 fail closed.
    await expectError(s.query("update public.voom_campaigns set status='approved' where id=$1", [failedCamp]), /permission denied/);
    await expectError(s.query("insert into public.voom_campaigns (owner_user_id, kind, name, status) values ($1,'email','x','draft')", [O]), /permission denied/);
    await expectError(s.query("update public.voom_campaigns set content='old app edit', status='draft' where id=$1", [camp]), /permission denied/);
    await expectError(s.query("select public.claim_campaign_send($1,$2,$3,$4)", [O, camp, rcpt2.id, `k-${randomUUID()}`]), /campaign_send_requires_envelope/);
    await expectError(s.query("select public.set_voom_campaign_approval($1,$2,'approve')", [O, camp]), /campaign_approval_requires_version/);
    const rej = (await s.query("select * from public.set_voom_campaign_approval($1,$2,'reject')", [O, camp])).rows[0];
    assert.equal(rej.status, "rejected");
    // Legacy approvals are historical, not send eligibility; legacy failed sends block new envelopes.
    assert.equal((await s.query("select public.campaign_email_send_eligibility($1,$2) e", [O, failedCamp])).rows[0].e, "legacy_approval_needs_review");
    await expectError(s.query("select public.claim_campaign_send_v2($1,$2,gen_random_uuid(),'f@cust.test',null,'t','x',false)", [O, failedCamp]), /campaign_not_send_eligible/);
    // Re-approval with a version works, but the legacy unresolved send still blocks that recipient.
    const { rows: m } = await su.query("select public.e1_campaign_material_sha256(c) m, content_version v from public.voom_campaigns c where id=$1", [failedCamp]);
    const manifest = {
      material_sha256: m[0].m, render_sha256: "b".repeat(64), subject: "S",
      html_template: `<a href="${PH}">u</a>`, text_template: `u ${PH}`, from_header: "L <l@l.test>",
      reply_to: null, sender_mode: "voom_fallback", unsubscribe_base: BASE, renderer_version: "r1",
    };
    const epoch = Number((await su.query("select coalesce((select epoch from public.voom_email_render_epochs where owner_user_id=$1),1) e", [O])).rows[0].e);
    const appr = (await s.query("select * from public.approve_campaign_email_v2($1,$2,$3,$4,$5::jsonb,null)", [O, failedCamp, m[0].v, epoch, JSON.stringify(manifest)])).rows[0];
    const blocked = (await s.query("select public.claim_campaign_send_v2($1,$2,$3,'f@cust.test',null,'t',$4,false) r", [O, failedCamp, appr.id, unsub(O, "f@cust.test")])).rows[0].r;
    assert.equal(blocked.outcome, "legacy_send_exists");
    // A new (post-gate) envelope send cannot be recorded through the legacy recorder.
    const fresh = (await s.query("select public.claim_campaign_send_v2($1,$2,$3,'g@cust.test',null,'t',$4,false) r", [O, failedCamp, appr.id, unsub(O, "g@cust.test")])).rows[0].r;
    await expectError(s.query("select public.record_campaign_send_provider_result($1,$2,'accepted',null,'em_x',null,null)", [O, fresh.send_id]), /campaign_send_requires_envelope_outcome/);
  });
});
