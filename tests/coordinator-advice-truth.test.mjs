/**
 * Home and Plan advice must rest on real records. buildMarketingState runs over
 * the real migrations, so a table or column that does not exist fails here.
 */
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const { buildMarketingState } = await import("../lib/coordinator/state.ts");
const { evaluateMarketingNeeds } = await import("../lib/coordinator/engine.ts");
const s = await startStressApp();
const now = new Date();
const days = (n) => new Date(now.getTime() + n * 86_400_000).toISOString();
afterEach(() => { app.fail = null; });

/** The service client, recording every failed read; `broken` makes one table unreadable. */
function watched(broken = null) {
  const errors = [];
  const wrap = (query, table) => new Proxy(query, { get(target, key) {
    if (key === "then") {
      const result = table === broken
        ? Promise.resolve({ data: null, count: null, error: { code: "08006", message: "simulated outage" } })
        : target.run().then((r) => { if (r.error) errors.push(`${table}: ${r.error.message}`); return r; });
      return result.then.bind(result);
    }
    const value = target[key];
    return typeof value === "function" ? (...args) => { value.apply(target, args); return wrap(target, table); } : value;
  } });
  return { errors, db: { ...app.admin, from: (table) => wrap(app.admin.from(table), table) } };
}

async function advice(owner, broken) {
  const { db, errors } = watched(broken);
  const state = await buildMarketingState(db, owner.id, undefined, now);
  return { state, errors, needs: evaluateMarketingNeeds(state).needs ?? [] };
}

async function campaignPost(owner, media) {
  const draft = await s.post(owner, { media });
  const campaign = (await s.q(`insert into voom_campaigns(owner_user_id,kind,name,is_automated,goal,start_at,end_at,channels)
    values($1,'multi','Autumn',true,'awareness',$2,$3,array['instagram']) returning id`, [owner.id, days(-1), days(10)]))[0].id;
  await s.q(`insert into voom_campaign_actions(owner_user_id,campaign_id,slot,channel,stage,title,scheduled_for,status,draft_id,idempotency_key)
    values($1,$2,0,'instagram_post','awareness','Autumn menu',$3,'proposed',$4,$5)`, [owner.id, campaign, days(1), draft, `advice_action_${draft}`]);
}

async function contacts(owner) {
  for (let i = 0; i < 6; i += 1) await s.q("insert into contacts(owner_id,email,email_status) values($1,$2,'subscribed')", [owner.id, `guest${i}@example.test`]);
}

async function send(owner, { status, at, channel = "email" }) {
  const campaign = (await s.q("insert into voom_campaigns(owner_user_id,kind,name) values($1,$2,'News') returning id", [owner.id, channel]))[0].id;
  const recipient = (await s.q(`insert into campaign_recipients(owner_user_id,campaign_id,kind,contact,consent_at,consent_source)
    values($1,$2,$3,$4,now(),'test') returning id`, [owner.id, campaign, channel, channel === "email" ? "guest@example.test" : "+15550001111"]))[0].id;
  const accepted = ["accepted", "delivered"].includes(status) ? at : null;
  await s.q(`insert into campaign_sends(owner_user_id,campaign_id,recipient_id,channel,provider,internal_status,idempotency_key,claimed_at,accepted_at,delivered_at)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [owner.id, campaign, recipient, channel, channel === "email" ? "resend" : "twilio", status,
    `advice_send_${campaign}`, at, accepted, status === "delivered" ? at : null]);
}

test("every read behind the advice names a real table and column", async () => {
  const owner = await s.customer(); await campaignPost(owner, true); await contacts(owner);
  assert.deepEqual((await advice(owner)).errors, []);
});

test("a campaign post is called media-less only when its media is really missing", async () => {
  const ready = await s.customer(); await campaignPost(ready, true);
  const bare = await s.customer(); await campaignPost(bare, false);
  const [withMedia, without] = [await advice(ready), await advice(bare)];
  assert.equal(withMedia.state.activeCampaigns[0].actions[0].attentionReason, undefined);
  assert.equal(withMedia.needs.some((n) => n.type === "campaign_needs_attention"), false);
  assert.equal(without.state.activeCampaigns[0].actions[0].attentionReason, "Media asset missing");
  assert.equal(without.needs.some((n) => n.type === "campaign_needs_attention"), true);
});

test("unreadable media is unknown, not missing", async () => {
  const owner = await s.customer(); await campaignPost(owner, true);
  assert.equal((await advice(owner, "post_draft_assets")).state.activeCampaigns[0].actions[0].needsAttention, false);
});

for (const status of ["accepted", "delivered"]) test(`a recent ${status} campaign email stops the "over a week" advice`, async () => {
  const owner = await s.customer(); await contacts(owner);
  await send(owner, { status: "accepted", at: days(-20) }); await send(owner, { status, at: days(-2) });
  const { state } = await advice(owner);
  assert.equal(Date.parse(state.emailState.lastSentAt), Date.parse(days(-2)));
  assert.equal(state.emailState.opportunityAvailable, false);
});

test("an old email, a failed email, a text message or another account's email does not count as a recent send", async () => {
  const other = await s.customer(); await send(other, { status: "accepted", at: days(-1) });
  const owner = await s.customer(); await contacts(owner);
  await send(owner, { status: "accepted", at: days(-9) });
  await send(owner, { status: "failed", at: days(-1) });
  await send(owner, { status: "accepted", at: days(-1), channel: "sms" });
  const { state } = await advice(owner);
  assert.equal(Date.parse(state.emailState.lastSentAt), Date.parse(days(-9)));
  assert.equal(state.emailState.opportunityAvailable, true);
});

test("an unreadable send history makes no claim about when the customer last emailed", async () => {
  const owner = await s.customer(); await contacts(owner);
  const { state } = await advice(owner, "campaign_sends");
  assert.equal(state.emailState.opportunityAvailable, false);
  assert.equal(state.emailState.opportunityReason, undefined);
});
