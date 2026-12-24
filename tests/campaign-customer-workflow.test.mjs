/**
 * What a customer does with a campaign, through the real routes over the real
 * migrations. No AI, provider, email or credit is touched: the text provider is
 * not configured here, so every plan is Voom's own fallback plan.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const buildRoute = await import("../app/api/voom/campaigns/build/route.ts");
const listRoute = await import("../app/api/voom/campaigns/route.ts");
const itemRoute = await import("../app/api/voom/campaigns/[id]/route.ts");
const actionRoute = await import("../app/api/voom/campaigns/[id]/actions/[actionId]/route.ts");
const addRoute = await import("../app/api/voom/campaigns/[id]/actions/route.ts");
const { channelMix, planCampaign } = await import("../lib/campaign/planner.ts");
const { MAX_CAMPAIGN_ACTIONS, CAMPAIGN_GOALS } = await import("../lib/campaign/types.ts");
const s = await startStressApp();

const DAY = 86_400_000;
const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (n) => new Date(Date.now() + n * DAY).toISOString();
const req = (body, method = "POST") => new Request("https://voom.invalid/x", { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const p = (params) => ({ params: Promise.resolve(params) });
const out = async (response) => ({ status: response.status, body: await response.json() });
const count = async (table, owner) => (await s.q(`select count(*)::int n from ${table} where owner_user_id=$1`, [owner.id]))[0].n;

const ALL = ["instagram", "tiktok", "youtube", "email"];
const ACTIONS = [
  { channel: "instagram_post", title: "Post", caption: "hello", scheduledFor: at(2) },
  { channel: "youtube_video", title: "Film", caption: "cap", description: "The full story", scheduledFor: at(2.2) },
  { channel: "tiktok_video", title: "Clip", caption: "tt", scheduledFor: at(2.4) },
  { channel: "email", title: "Mail", subject: "Hi", body: "Words", scheduledFor: at(2.6) },
];
async function signIn() { const owner = await s.customer(); app.user = { id: owner.id }; app.fail = null; return owner; }
async function campaign(actions = ACTIONS, channels = ALL) {
  const owner = await signIn();
  const made = await out(await buildRoute.POST(req({ name: "Winter", goal: "announce", startDate: day(1), endDate: day(6), channels, creationMethod: "self", actions })));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.campaignId;
  const view = async () => (await out(await itemRoute.GET(req(undefined, "GET"), p({ id })))).body.automated;
  const find = async (channel) => (await view()).actions.find((action) => action.channel === channel);
  const patch = async (action, body) => out(await actionRoute.PATCH(req(body, "PATCH"), p({ id, actionId: action.id })));
  const decide = async (action, body) => out(await actionRoute.POST(req(body), p({ id, actionId: action.id })));
  const remove = async () => out(await itemRoute.DELETE(req(undefined, "DELETE"), p({ id })));
  const media = (action) => s.q(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'p.png','image/png',1000,'uploaded_asset','uploaded')`, [owner.id, action.draft_id, `${owner.id}/post-assets/${"a".repeat(16)}-${action.draft_id}.png`]);
  return { owner, id, view, find, patch, decide, remove, media, made };
}

test("every channel the customer selects gets at least one action, at every length and goal", () => {
  for (const goal of CAMPAIGN_GOALS) for (let days = 1; days <= 60; days += 1) for (let mask = 1; mask < 16; mask += 1) {
    const channels = ALL.filter((_, index) => mask & (1 << index));
    const mix = channelMix(goal, days, channels);
    const got = { instagram: mix.posts + mix.reels + mix.stories, tiktok: mix.tiktok, youtube: mix.youtubeShorts + mix.youtubeVideos, email: mix.email };
    const label = `${goal} ${days}d ${channels}`;
    for (const channel of ALL) assert.equal(got[channel] > 0, channels.includes(channel), `${label}: ${channel}`);
    assert.ok(Object.values(mix).reduce((a, b) => a + b, 0) <= MAX_CAMPAIGN_ACTIONS, label);
  }
});

test("private notes, the filming plan and invented popularity never reach public words", () => {
  for (const goal of CAMPAIGN_GOALS) for (const offerDetails of ["", "Free delivery"]) {
    const plan = planCampaign({
      brief: { name: "Winter", goal, startAt: day(1), endAt: day(30), notes: "PRIVATE avoid Fridays", offerDetails },
      brand: { brandName: "Synthetic Cafe" }, channels: ALL,
    });
    for (const action of plan.actions) {
      const words = [action.title, action.subject, action.previewText, action.body, action.caption, action.description].filter(Boolean).join("\n");
      assert.doesNotMatch(words, /PRIVATE/, `${goal} ${action.channel}`);
      assert.doesNotMatch(words, /Scene \d|Beat \d|Chapters:/, `${goal} ${action.channel}`);
      assert.doesNotMatch(words, /customers keep|keep choosing|people choose|customers like you|news you asked for|customers stay/i, `${goal} ${action.channel}`);
    }
    const reel = plan.actions.find((action) => action.channel === "instagram_reel");
    assert.equal(reel.script.length, 3, "the shots are kept where the editor shows them");
  }
});

test("a campaign written by hand keeps its YouTube description and names every channel", async () => {
  const c = await campaign();
  assert.match(c.made.body.summary, /Instagram, TikTok, YouTube and email/);
  assert.match(c.made.body.summary, /1 TikTok video, 1 YouTube video and 1 email/);
  assert.equal((await c.find("youtube_video")).social.description, "The full story");
  const only = await campaign([ACTIONS[2]], ["tiktok"]);
  assert.match(only.made.body.summary, /on TikTok\. It contains 1 TikTok video\./);
});

test("an edited YouTube description is saved, shown and survives the next edit", async () => {
  const c = await campaign();
  assert.equal((await c.patch(await c.find("youtube_video"), { description: "New words" })).status, 200);
  assert.equal((await c.patch(await c.find("youtube_video"), { concept: "New title" })).status, 200);
  const video = await c.find("youtube_video");
  assert.equal(video.social.description, "New words");
  assert.equal(video.social.title, "New title");
});

test("editing an approved post asks for approval again instead of calling it skipped", async () => {
  const c = await campaign();
  const post = await c.find("instagram_post");
  await c.media(post);
  const approved = await c.decide(post, { action: "approve", contentVersion: (await c.find("instagram_post")).contentVersion });
  assert.equal(approved.status, 200);
  assert.match(approved.body.message, /Approved and scheduled/);
  const edited = await c.patch(post, { caption: "Changed", concept: "Post" });
  assert.match(edited.body.message, /Approve it before it can publish/);
  const again = await c.find("instagram_post");
  assert.equal(again.instagram.queueStatus, "cancelled", "the old words can no longer publish");
  assert.equal(again.executionState, "needs_approval");
  assert.equal((await c.decide(post, { action: "approve", contentVersion: again.contentVersion })).status, 200);
  assert.equal((await c.find("instagram_post")).executionState, "scheduled");
  assert.equal((await s.q("select count(*)::int n from instagram_publish_queue where draft_id=$1", [post.draft_id]))[0].n, 1, "one publishing job");
  assert.equal((await c.decide(post, { action: "reject" })).status, 200);
  assert.equal((await c.find("instagram_post")).executionState, "skipped");
});

test("approving a campaign post while Instagram is disconnected says so", async () => {
  const c = await campaign();
  const post = await c.find("instagram_post");
  await c.media(post);
  await s.q("delete from instagram_connections where owner_user_id=$1", [c.owner.id]);
  const approved = await c.decide(post, { action: "approve", contentVersion: (await c.find("instagram_post")).contentVersion });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.match(approved.body.message, /publishing is blocked/);
  assert.doesNotMatch(approved.body.message, /Approved and scheduled/);
});

test("an added action appears once, even when the answer is lost and the form retries", async () => {
  const c = await campaign([]);
  const body = { channel: "instagram_post", title: "Added", caption: "c", scheduledFor: at(3), idempotencyKey: crypto.randomUUID() };
  for (let i = 0; i < 2; i += 1) assert.equal((await out(await addRoute.POST(req(body), p({ id: c.id })))).status, 201);
  assert.equal((await c.view()).actions.length, 1);
});

test("a post without a caption is accepted, by hand or added later", async () => {
  const posts = ["instagram_post", "instagram_reel", "instagram_story", "tiktok_video", "youtube_short", "youtube_video"];
  for (const caption of [undefined, "", "   "]) {
    const c = await campaign([{ channel: "instagram_post", title: "Blank caption", caption, scheduledFor: at(2) }], ["instagram", "tiktok", "youtube"]);
    for (const channel of posts) {
      const added = await out(await addRoute.POST(req({ channel, title: `Later ${channel}`, caption, scheduledFor: at(3) }), p({ id: c.id })));
      assert.equal(added.status, 201, `${channel} ${JSON.stringify(caption)}: ${added.body.error}`);
    }
    assert.equal((await c.view()).actions.length, posts.length + 1);
  }
});

test("the quick review count always matches the campaign's own count", async () => {
  const { countCampaignItemsToReview, readCampaignReviews } = await import("../lib/campaign/review-counts.ts");
  const c = await campaign([...ACTIONS, { channel: "instagram_reel", title: "Reel", scheduledFor: at(3) }, { channel: "instagram_story", title: "Story", scheduledFor: at(4) }]);
  const agree = async (expected, label) => {
    const quick = await countCampaignItemsToReview(app.admin, c.owner.id, [c.id]);
    assert.equal(quick.get(c.id), (await c.view()).counts.needingApproval, label);
    assert.equal(quick.get(c.id), expected, label);
    assert.deepEqual((await readCampaignReviews(app.admin, c.owner.id)).map(({ id, waiting }) => [id, waiting]), [[c.id, expected]], `Home and the bell: ${label}`);
  };
  await agree(6, "everything new waits");
  const post = await c.find("instagram_post"); await c.media(post);
  const version = async () => (await c.find("instagram_post")).contentVersion;
  assert.equal((await c.decide(post, { action: "approve", contentVersion: await version() })).status, 200);
  await agree(5, "an approved post no longer waits");
  await c.patch(post, { caption: "Changed", concept: "Post" });
  await agree(6, "an edited post waits again");
  const mail = await c.find("email");
  assert.equal((await c.decide(mail, { action: "approve" })).status, 200);
  await agree(5, "an approved email no longer waits");
  const [recipient] = await s.q("insert into campaign_recipients(owner_user_id,campaign_id,kind,contact,consent_at,consent_source) values($1,$2,'email','a@example.invalid',now(),'test') returning id", [c.owner.id, mail.email_campaign_id]);
  await s.q("insert into campaign_sends(owner_user_id,campaign_id,recipient_id,channel,provider,internal_status,idempotency_key) values($1,$2,$3,'email','resend','failed',$4)", [c.owner.id, mail.email_campaign_id, recipient.id, crypto.randomUUID()]);
  await agree(5, "an email that was sent, even unsuccessfully, does not wait");
  assert.equal((await c.decide(await c.find("instagram_story"), { action: "reject" })).status, 200);
  await agree(4, "a rejected item does not wait");
  const stranger = await s.customer();
  assert.equal((await countCampaignItemsToReview(app.admin, stranger.id, [c.id])).get(c.id), 0, "another account's campaign counts nothing");
  const broken = new Proxy({}, { get: (_, key) => key === "then" ? (done) => done({ data: null, error: { message: "down" } }) : () => broken });
  await assert.rejects(countCampaignItemsToReview({ from: () => broken }, c.owner.id, [c.id]), /read_failed/);
  await assert.rejects(readCampaignReviews({ from: () => broken }, c.owner.id), /read_failed/);
  assert.deepEqual(await readCampaignReviews(app.admin, stranger.id), []);
});

test("Home asks for the campaigns and their items together, and recovers when the early read is unusable", async () => {
  const { readCampaignReviews } = await import("../lib/campaign/review-counts.ts");
  const c = await campaign([...ACTIONS]), expected = await readCampaignReviews(app.admin, c.owner.id);
  assert.equal(expected.length, 1);
  // Every table asked for before the first answer arrives belongs to the first round trip.
  const watch = (early) => { const tables = []; let answered = 0; return { tables, admin: { from(table) {
    tables.push([table, answered]);
    const wrap = (query) => new Proxy(query, { get(target, key) {
      if (key === "then") return (done, fail) => target.then((value) => { answered += 1; return done(table === "voom_campaign_actions" && early && tables.filter(([name]) => name === table).length === 1 ? early(value) : value); }, fail);
      const value = target[key]; return typeof value === "function" ? (...args) => wrap(value.apply(target, args)) : value;
    } });
    return wrap(app.admin.from(table));
  } } }; };
  const normal = watch(); assert.deepEqual(await readCampaignReviews(normal.admin, c.owner.id), expected);
  assert.deepEqual(normal.tables.filter(([, answered]) => answered === 0).map(([table]) => table).sort(), ["voom_campaign_actions", "voom_campaigns"]);
  assert.equal(normal.tables.filter(([table]) => table === "voom_campaign_actions").length, 1);
  // A full page could be missing items and a failed read is missing them all: ask again precisely, never undercount.
  for (const early of [(value) => ({ ...value, data: Array(1000).fill(value.data[0]) }), () => ({ data: null, error: { message: "down" } })]) {
    const retry = watch(early); assert.deepEqual(await readCampaignReviews(retry.admin, c.owner.id), expected);
    assert.equal(retry.tables.filter(([table]) => table === "voom_campaign_actions").length, 2);
  }
});

test("opening a campaign takes the same few reads however many posts it has", async () => {
  const { readAutomatedCampaign } = await import("../lib/campaign/server.ts");
  const { getPostDraft, getPostDrafts } = await import("../lib/post/server-data.ts");
  const posts = (n) => Array.from({ length: n }, (_, i) => ({ channel: "instagram_post", title: `P${i}`, caption: `c${i}`, scheduledFor: at(2 + i / 10) }));
  const reads = async (n) => {
    const c = await campaign(posts(n), ["instagram"]);
    let tables = 0; const from = app.admin.from;
    app.admin.from = function (...args) { tables += 1; return from.apply(this, args); };
    try { assert.equal((await readAutomatedCampaign(app.admin, c.owner.id, c.id)).actions.length, n); } finally { app.admin.from = from; }
    return tables;
  };
  assert.equal(await reads(8), await reads(1));
  const c = await campaign(posts(2), ["instagram"]);
  const ids = (await c.view()).actions.map((action) => action.draft_id);
  await c.media({ draft_id: ids[0] });
  const together = await getPostDrafts(app.admin, c.owner.id, ids);
  for (const id of ids) {
    const alone = await getPostDraft(app.admin, c.owner.id, id), batched = together.get(id);
    for (const view of [alone, batched]) if (view.visual) view.visual.previewUrl = Boolean(view.visual.previewUrl);
    assert.deepEqual(batched, alone, "the batch returns exactly what one read returns");
  }
  assert.equal((await getPostDrafts(app.admin, (await s.customer()).id, ids)).size, 0, "another account gets nothing");
});

test("deleting an unused campaign removes its drafts and emails, and keeps posts that have media", async () => {
  const c = await campaign();
  const post = await c.find("instagram_post");
  await c.media(post);
  await c.decide(post, { action: "approve", contentVersion: (await c.find("instagram_post")).contentVersion });
  const other = await campaign();
  app.user = { id: c.owner.id };
  const removed = await c.remove();
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.match(removed.body.message, /1 post with a picture or video stays in your Library/);
  assert.equal(await count("voom_campaigns", c.owner), 0);
  assert.equal(await count("voom_campaign_actions", c.owner), 0);
  const drafts = await s.q("select id,status from mara_drafts where owner_user_id=$1", [c.owner.id]);
  assert.deepEqual(drafts, [{ id: post.draft_id, status: "draft" }]);
  assert.equal((await s.queue(post.draft_id)).status, "cancelled", "a deleted campaign can never publish");
  assert.equal((await s.calendar(post.draft_id)).length, 0);
  assert.equal(await count("voom_campaign_actions", other.owner), 4, "another customer is untouched");
});

test("a campaign that sent, published or is publishing is kept whole", async () => {
  const cases = {
    sent: [/already sent an email/, async (c) => {
      const mail = await c.find("email");
      const [recipient] = await s.q("insert into campaign_recipients(owner_user_id,campaign_id,kind,contact,consent_at,consent_source) values($1,$2,'email','a@example.invalid',now(),'test') returning id", [c.owner.id, mail.email_campaign_id]);
      await s.q("insert into campaign_sends(owner_user_id,campaign_id,recipient_id,channel,provider,internal_status,idempotency_key) values($1,$2,$3,'email','resend','failed',$4)", [c.owner.id, mail.email_campaign_id, recipient.id, crypto.randomUUID()]);
    }],
    published: [/already published a post/, (c) => state(c, "status='published',instagram_media_id='17900000000000001',container_id='C1',published_at=now()")],
    publishing: [/being published right now/, (c) => state(c, "status='publishing',claimed_at=now(),attempts=1")],
    unconfirmed: [/being published right now/, (c) => state(c, "status='scheduled',failure_code='publish_failed',container_id='C1',attempts=1")],
  };
  async function state(c, set) {
    const post = await c.find("instagram_post");
    await c.media(post);
    await c.decide(post, { action: "approve", contentVersion: (await c.find("instagram_post")).contentVersion });
    await s.q(`update instagram_publish_queue set ${set} where draft_id=$1`, [post.draft_id]);
  }
  for (const [name, [says, arrange]] of Object.entries(cases)) {
    const c = await campaign();
    await arrange(c);
    const before = JSON.stringify(await s.q("select id,status from mara_drafts where owner_user_id=$1 order by id", [c.owner.id]));
    const refused = await c.remove();
    assert.equal(refused.status, 409, name);
    assert.match(refused.body.error, says, name);
    assert.equal(await count("voom_campaign_actions", c.owner), 4, name);
    assert.equal(JSON.stringify(await s.q("select id,status from mara_drafts where owner_user_id=$1 order by id", [c.owner.id])), before, name);
  }
});

test("nobody can delete another customer's campaign, and signed-out callers are refused", async () => {
  const c = await campaign();
  await signIn();
  assert.equal((await c.remove()).status, 404);
  app.user = null;
  assert.equal((await c.remove()).status, 401);
  assert.equal(await count("voom_campaign_actions", c.owner), 4);
});

test("a campaign that can't be read is reported, never silently missing", async () => {
  const c = await campaign();
  const real = app.admin.from;
  app.admin.from = (table) => table === "youtube_publish_queue"
    ? { select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { message: "simulated outage" } }) }) }) } : real(table);
  const listed = await out(await listRoute.GET(new Request("https://voom.invalid/x")));
  app.admin.from = real;
  assert.equal(listed.status, 200);
  assert.deepEqual([listed.body.automated.length, listed.body.unavailable], [0, 1]);
  const page = await readFile(new URL("../app/app/(shell)/campaigns/page.tsx", import.meta.url), "utf8");
  assert.match(page, /!loaded \? \(/, "loading is not the same as having no campaigns");
  assert.match(page, /couldn&apos;t load just now/);
  assert.equal((await c.view()).actions.length, 4);
});
