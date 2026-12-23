/** Plan as a compact, mobile-first list with a preview-first post dialog. */
import assert from "node:assert/strict";
import test from "node:test";
import { importApp, measureRenderedPages, RenderedSurfaceUnavailable } from "./helpers/rendered-surface.mjs";
import { PLAN_ITEMS, planMobileDocument, planMobileStart, REEL_DATA_URL } from "./helpers/plan-mobile-fixture.mjs";

const view = await importApp("lib/voom/plan-view.ts");
const weekly = await importApp("lib/voom/workflow/weekly-review.ts");
const html = await planMobileDocument();

async function render(t, scenarios) {
  let results;
  try {
    results = await measureRenderedPages(scenarios.map((s) => ({ html, width: 390, height: 844, mobile: (s.width ?? 390) < 768, onDocumentStart: planMobileStart(s.fixture), ...s,
      evaluate: `(async()=>{await __wait(()=>document.querySelector('[data-plan-post]'),'plan did not render');await __wait(()=>!document.body.innerText.includes('Checking for a saved note'));${s.evaluate}})()` })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) { t.skip(error.message); return null; }
    throw error;
  }
  for (const r of results) {
    assert.equal(r.evaluateError, null, `${r.name}: ${r.evaluateError}`);
    assert.deepEqual(r.consoleMessages.filter((m) => m.level === "exception"), [], r.name);
    assert.ok(r.documentScrollWidth <= r.innerWidth, `${r.name}: page is ${r.documentScrollWidth}px wide`);
  }
  return results;
}
const NO_WRITES = `window.__calls.filter(c=>c.method!=='GET').map(c=>c.method+' '+c.path)`;

test("the weekly summary separates what needs the owner from work that is moving or finished", () => {
  const items = PLAN_ITEMS("https://media.test/reel.mp4");
  const needs = new Set(["p-img", "p-fail", "p-idea", "p-li"]);
  assert.deepEqual(view.planSummary(items, needs), { needs: 4, progress: 1, scheduled: 1, published: 1, open: 0 });
  const reel = items.find((i) => i.draftId === "p-reel");
  // Even a stale attention entry can never send a published post back for review.
  assert.equal(view.planPostGroup({ ...reel, status: "published" }, new Set(["p-reel"])), "published");
  // A pending approval card on a post whose video is still being made asks nothing of the owner yet.
  for (const status of ["generating", "media_delayed", "publishing"]) assert.equal(view.planPostGroup({ ...reel, status }, new Set(["p-reel"])), "progress", status);
  assert.equal(view.planPostGroup({ ...reel, status: "generating", mediaSubmissionUncertain: true }, new Set()), "needs");
  // Approved but not on the schedule is not "scheduled".
  for (const status of ["approved", "ready_to_schedule", "needs_connection"]) assert.equal(view.planPostGroup({ ...reel, status }, new Set()), "needs");
  assert.equal(view.planPostGroup({ ...reel, status: "waiting_for_media" }, new Set()), "progress");
  // An unknown provider outcome keeps its exact wording.
  assert.equal(view.planPostLabel({ ...reel, channel: "tiktok", queueStatus: "send_uncertain", statusLabel: "Outcome not confirmed" }, new Set()), "Outcome not confirmed");
});

test("times name the business timezone with the offset in force on that date", () => {
  assert.equal(view.zoneNameWithOffset("Asia/Dubai", "2026-12-23T10:09:00Z"), "Dubai time (GMT+4)");
  assert.equal(view.zoneNameWithOffset("America/New_York", "2026-12-23T10:09:00Z"), "New York time (GMT-5)");
  assert.equal(view.zoneNameWithOffset("America/New_York", "2026-07-23T10:09:00Z"), "New York time (GMT-4)");
  assert.equal(view.zoneNameWithOffset("Asia/Kolkata", "2026-07-23T10:09:00Z"), "Kolkata time (GMT+5:30)");
  assert.equal(view.zoneName("UTC"), "UTC");
});

test("weekly review leaves out posts that need nothing further", () => {
  const row = (item, words = { reviewed: true }) => ({ item: { status: "ready_for_review", approvalGranted: false, failedStage: null, queueStatus: null, mediaStatus: null, ...item }, words });
  for (const status of ["scheduled", "publishing", "published", "waiting_for_media"]) assert.equal(weekly.weeklyNeedsReview(row({ status, approvalGranted: true })), false, status);
  assert.equal(weekly.weeklyNeedsReview(row({ status: "needs_connection", approvalGranted: true })), false);
  assert.equal(weekly.weeklyNeedsReview(row({ status: "generating", mediaStatus: "generating" })), false);
  assert.equal(weekly.weeklyNeedsReview(row({ status: "generating", mediaStatus: "generating" }, { reviewed: false })), true);
  assert.equal(weekly.weeklyNeedsReview(row({})), true);
  assert.equal(weekly.weeklyNeedsReview({ ...row({ approvalGranted: true, status: "scheduled" }), revoked: true }), true, "a withdrawn approval needs a fresh review");
});

test("Plan is a compact list at every width, with one Add post and collapsed extras", { timeout: 120000 }, async (t) => {
  const results = await render(t, [320, 375, 390, 430, 768, 1280, 1440].map((width) => ({
    name: `list-${width}`, width, evaluate: `
      const posts=[...document.querySelectorAll('[data-plan-post]')];
      const reel=document.querySelector('[data-plan-post="p-reel"]');await __wait(()=>reel.querySelector('video')?.readyState>=2,'reel thumbnail has no frame');
      const seen=(el)=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0};
      return {posts:posts.length,tallest:Math.max(...posts.map(p=>p.offsetHeight)),addPost:document.querySelectorAll('[data-plan-add]').length,
        emptyDays:[...document.querySelectorAll('[data-plan-empty-day]')].filter(seen).length,small:[...document.querySelectorAll('[data-plan-empty-day],[data-plan-add],[data-plan-primary],[data-plan-count]')].filter(seen).filter(e=>e.offsetHeight<44).length,
        counts:Object.fromEntries([...document.querySelectorAll('[data-plan-count]')].map(c=>[c.dataset.planCount,parseInt(c.textContent)])),
        times:posts.every(p=>p.textContent.includes('Dubai time')),thumbs:posts.map(p=>p.querySelector('[data-plan-thumb]').dataset.planThumb),
        openDetails:[...document.querySelectorAll('main details[open]')].length,note:!!document.querySelector('#plan-weekly-note'),
        clipped:[...document.querySelectorAll('main button, main a')].filter(seen).filter(e=>{const r=e.getBoundingClientRect();return r.left<0||r.right>innerWidth}).length,
        jargon:/uncovered|executable|horizon|rolling/i.test(document.querySelector('main').innerText),height:document.documentElement.scrollHeight,writes:${NO_WRITES}};`,
  })));
  if (!results) return;
  for (const { name, innerWidth, evaluate: v } of results) {
    assert.equal(v.posts, 7, name);
    assert.ok(v.tallest <= 130, `${name}: a post card is ${v.tallest}px tall`);
    assert.equal(v.addPost, 1, `${name}: one Add post action`);
    assert.equal(v.emptyDays, 2, `${name}: one compact control per empty day`);
    assert.equal(v.small, 0, `${name}: controls are at least 44px tall`);
    assert.deepEqual(v.counts, { needs: 4, progress: 1, scheduled: 1, published: 1 }, name);
    assert.equal(v.times, true, `${name}: every time names its timezone`);
    assert.deepEqual(v.thumbs, ["image", "video", "image", "placeholder", "placeholder", "placeholder", "placeholder"], name);
    assert.equal(v.openDetails, 0, `${name}: optional sections start collapsed`);
    assert.equal(v.note, false, `${name}: the weekly note starts collapsed`);
    assert.equal(v.clipped, 0, `${name}: no clipped control`);
    assert.equal(v.jargon, false, `${name}: no internal wording`);
    assert.deepEqual(v.writes, [], name);
    if (innerWidth < 640) assert.ok(v.height < 2600, `${name}: the page is ${v.height}px tall (it was over 8,200px)`);
  }
});

test("an approval card on a post whose video is still being made is not counted as needing the owner", { timeout: 60000 }, async (t) => {
  const [r] = await render(t, [{ name: "card-while-making", onDocumentStart: `${planMobileStart({ only: ["p-img", "p-gen"], patch: { "p-gen": { approvalActionId: "a-gen" } } })}
;window.__decisions=[{id:"a-gen",status:"pending",toolName:"propose_calendar_item",draftId:"p-gen",title:"Three ways",createdAt:"2035-03-10T06:00:00Z"}];window.__counts={approvals:2,problems:0,mediaWaits:0,needsYou:2};`,
    evaluate: `await __wait(()=>/1 post is ready for your review/.test(document.querySelector('main').innerText),'headline: '+document.querySelector('main').innerText.slice(0,300));
      return Object.fromEntries([...document.querySelectorAll('[data-plan-count]')].map(c=>[c.dataset.planCount,parseInt(c.textContent)]));` }]) ?? [];
  if (!r) return;
  assert.deepEqual(r.evaluate, { needs: 1, progress: 1 });
});

test("after a confirmed approval the same approval is never offered again while the plan catches up", { timeout: 60000 }, async (t) => {
  const actions = await planMobileDocument({ "@/lib/voom/workflow/actions-server": `
    const ok = async () => ({ ok: true, message: "Done." });
    module.exports = { approvePlanItem: ok, cancelPlanItemSchedule: ok, choosePlanItemProduction: ok, postPlanItemNow: ok, producePlanItemMedia: ok, reschedulePlanItem: ok };
    module.exports.approvePlanItem = async (id, version) => { (window.__approved ??= []).push([id, version]); return { ok: true, message: "Approved and scheduled in the publishing queue." }; };` });
  const [r] = await render(t, [{ name: "approve-gap", html: actions, evaluate: `
    const d=await __openPost('Cardamom buns'),last=()=>[...d.querySelectorAll('button')].at(-1);
    await __wait(()=>/Approve & schedule/.test(last().innerText));last().click();
    await __wait(()=>/^Approved$/.test(last().innerText.trim()),'button: '+last().innerText);
    await new Promise(r=>setTimeout(r,400));const gap={label:last().innerText.trim(),disabled:last().disabled};last().click();await new Promise(r=>setTimeout(r,200));
    const item=window.__snapshot.items.find(i=>i.draftId==='p-img');
    window.__snapshot={...window.__snapshot,items:window.__snapshot.items.map(i=>i===item?{...i,status:'scheduled',statusLabel:'Scheduled',approvalGranted:true,queueStatus:'scheduled',approvalActionId:null}:i)};
    window.dispatchEvent(new Event('voom:data-changed'));
    await __wait(()=>/Cancel schedule/.test(d.innerText),'did not catch up',8000);
    return {gap,approved:window.__approved,stillOffered:/Approve & schedule/.test(d.innerText)};` }]) ?? [];
  if (!r) return;
  assert.deepEqual(r.evaluate.gap, { label: "Approved", disabled: true });
  assert.equal(r.evaluate.approved.length, 1, "approved exactly once");
  assert.equal(r.evaluate.stillOffered, false);
});

test("a summary count filters the list and clears again", { timeout: 60000 }, async (t) => {
  const [r] = await render(t, [{ name: "filter", evaluate: `
    const chip=document.querySelector('[data-plan-count="needs"]'),ids=()=>[...document.querySelectorAll('[data-plan-post]')].map(p=>p.dataset.planPost);
    chip.click();await __wait(()=>ids().length===4);const needs=ids(),pressed=chip.getAttribute('aria-pressed');chip.click();await __wait(()=>ids().length===7);return {needs,pressed};` }]) ?? [];
  if (!r) return;
  assert.deepEqual(r.evaluate, { needs: ["p-img", "p-fail", "p-idea", "p-li"], pressed: "true" });
});

test("tapping any post opens its preview above the phone navigation and starts nothing", { timeout: 120000 }, async (t) => {
  const cases = [
    ["A slow Saturday", ["Edit post", "Change time", "Cancel schedule"]],
    ["Cardamom buns", ["Change picture", "Change time", "Discard", "Approve & schedule"]],
    ["Three ways", ["Play VOOM Flight while MARA works"]],
    ["Behind the counter", ["Retry generation", "Edit post", "Upload existing video"]],
    ["Your weekend playlist", ["Confirm words only"]],
    ["Meet the baker", []],
    ["What running", ["Review LinkedIn draft"]],
  ];
  const results = await render(t, cases.flatMap(([title, actions]) => [320, 390].map((width) => ({ name: `${title}-${width}`, title, actions, width, height: 700, evaluate: `
    const d=await __openPost(${JSON.stringify(title)});await new Promise(r=>setTimeout(r,600));
    const shell=d.firstElementChild,nav=document.querySelector('nav[aria-label="Mobile primary navigation"]');
    const under=document.elementFromPoint(innerWidth/2,innerHeight-12);
    const buttons=[...d.querySelectorAll('button')].filter(b=>b.offsetHeight>0);
    const scrollers=[...d.querySelectorAll('*')].filter(e=>e!==shell&&!['TEXTAREA','INPUT'].includes(e.tagName)&&/(auto|scroll)/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight+1).length;
    return {labels:buttons.map(b=>(document.getElementById(b.getAttribute('aria-labelledby'))??b).textContent.trim().replace(/ · [0-9]+ credits$/,'')),navOnTop:nav.contains(under),when:d.querySelector('[data-plan-when]').textContent,scrollers,sideways:shell.scrollWidth>shell.clientWidth+1,
      clipped:buttons.filter(b=>{const r=b.getBoundingClientRect();return r.left<0||r.right>innerWidth}).length,writes:${NO_WRITES},blocked:window.__blocked};` }))));
  if (!results) return;
  for (const [index, r] of results.entries()) {
    const [, actions] = cases[Math.floor(index / 2)];
    for (const label of actions) assert.ok(r.evaluate.labels.includes(label), `${r.name}: "${label}" missing from ${JSON.stringify(r.evaluate.labels)}`);
    assert.equal(r.evaluate.navOnTop, false, `${r.name}: the bottom navigation covers the preview`);
    assert.match(r.evaluate.when, /Dubai time \(GMT\+4\)/);
    assert.equal(r.evaluate.scrollers, 0, `${r.name}: one scroll area only`);
    assert.equal(r.evaluate.sideways, false, r.name);
    assert.equal(r.evaluate.clipped, 0, r.name);
    assert.deepEqual(r.evaluate.writes, [], `${r.name}: opening a preview writes nothing`);
    assert.deepEqual(r.evaluate.blocked, [], r.name);
  }
});

test("a running video shows Create's real progress and VOOM Flight, and only ever reads", { timeout: 60000 }, async (t) => {
  const [r] = await render(t, [{ name: "running", evaluate: `
    const d=await __openPost('Three ways');const play=await __wait(()=>d.querySelector('[data-voom-flight-launcher]'),'no VOOM Flight');
    const labels=[...d.querySelectorAll('button')].map(b=>b.textContent.trim());play.click();
    const flight=await __wait(()=>[...document.querySelectorAll('[role="dialog"]')].find(x=>x!==d),'flight did not open');
    const text=d.innerText;
    window.__generation={...window.__generation,status:'completed',phase:'ready',previewUrl:window.__reelUrl};
    window.__snapshot={...window.__snapshot,items:window.__snapshot.items.map(i=>i.draftId==='p-gen'?{...i,status:'ready_for_review',statusLabel:'Ready for review',mediaStatus:'completed',hasMedia:true,mediaMimeType:'video/mp4',mediaPreviewUrl:window.__reelUrl}:i)};
    await __wait(()=>!document.body.contains(flight)&&__dialog()?.querySelector('[data-plan-video]'),'the finished video did not replace the progress',12000);
    return {text,labels,writes:${NO_WRITES},reads:window.__calls.some(c=>c.path==='/api/posts/p-gen/generation')};` }]) ?? [];
  if (!r) return;
  assert.match(r.evaluate.text, /MARA is making your video/);
  assert.match(r.evaluate.text, /GENERATING/i);
  assert.ok(!r.evaluate.labels.some((l) => /regenerate|try again|use this|^cancel$|credits/i.test(l)), JSON.stringify(r.evaluate.labels));
  assert.equal(r.evaluate.reads, true);
  assert.deepEqual(r.evaluate.writes, []);
});

test("a Reel plays, survives a background refresh, and renews an expired link", { timeout: 60000 }, async (t) => {
  const results = await render(t, [
    { name: "stable", evaluate: `
      const d=await __openPost('A slow Saturday'),v=await __wait(()=>{const x=d.querySelector('[data-plan-video]');return x?.readyState>=2?x:null},'no first frame');
      v.muted=true;await v.play();await __wait(()=>v.currentTime>0.3,'did not play');const src=v.src;let reloads=0;v.addEventListener('emptied',()=>reloads++);
      const before=window.__calls.length;
      window.__snapshot={...window.__snapshot,items:window.__snapshot.items.map(i=>({...i}))};window.dispatchEvent(new Event('voom:data-changed'));
      await __wait(()=>window.__calls.slice(before).some(c=>c.path.startsWith('/api/voom/workflow')));await new Promise(r=>setTimeout(r,500));
      return {frame:src.endsWith('#t=0.001'),inline:v.playsInline,controls:!!d.querySelector('.voom-glassbar button'),width:v.videoWidth,same:d.querySelector('[data-plan-video]')===v&&v.src===src,reloads,time:v.currentTime};` },
    // The first link is dead, as it is ten minutes after Plan loaded; the next read signs a good one.
    { name: "expired", fixture: { reelUrl: "data:video/mp4;base64,AAAA" }, evaluate: `
      window.__snapshot={...window.__snapshot,items:window.__snapshot.items.map(i=>i.draftId==='p-reel'?{...i,mediaPreviewUrl:${JSON.stringify(REEL_DATA_URL)}}:i)};
      await new Promise(r=>setTimeout(r,2300)); // the thumbnail's own shared read has ended
      const d=await __openPost('A slow Saturday');const v=await __wait(()=>{const x=d.querySelector('[data-plan-video]');return x?.readyState>=2?x:null},'expired link was not renewed');
      return {width:v.videoWidth,writes:${NO_WRITES}};` },
    { name: "broken", fixture: { reelUrl: "data:video/mp4;base64,AAAA" }, evaluate: `
      const d=await __openPost('A slow Saturday');await __wait(()=>d.innerText.includes('This preview didn’t load'),'no clear message');
      await new Promise(r=>setTimeout(r,300));const n=window.__calls.filter(c=>c.path==='/api/plan').length;await new Promise(r=>setTimeout(r,900));
      return {retry:d.innerText.includes('Load it again'),stopped:window.__calls.filter(c=>c.path==='/api/plan').length===n,thumb:document.querySelector('[data-plan-post="p-reel"] [data-plan-thumb]').dataset.planThumb};` },
  ]);
  if (!results) return;
  const [stable, expired, broken] = results.map((r) => r.evaluate);
  assert.ok(stable.time > 0.3);
  assert.deepEqual({ ...stable, time: 0 }, { frame: true, inline: true, controls: true, width: 360, same: true, reloads: 0, time: 0 });
  assert.deepEqual(expired, { width: 360, writes: [] });
  assert.deepEqual(broken, { retry: true, stopped: true, thumb: "placeholder" });
});

test("a post's own picture travels from its card into the preview, smoothly and without getting in the way", { timeout: 90000 }, async (t) => {
  const ready = (id) => `const card=document.querySelector('[data-plan-post="${id}"]'),thumb=card.querySelector('[data-plan-thumb]');
    await __wait(()=>{const m=card.querySelector('video,img');return m&&(m.readyState>=2||m.naturalWidth>0)},'thumbnail');card.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,150));
    const from=thumb.getBoundingClientRect(),fly=()=>document.querySelector('[data-plan-flight]'),mid=b=>[b.left+b.width/2,b.top+b.height/2];`;
  const journey = (id) => `${ready(id)}
    card.click();await __wait(fly,'nothing travelled');const path=[],began=performance.now();
    while(fly()&&performance.now()-began<2600){const b=fly().getBoundingClientRect();path.push([...mid(b),b.width]);await new Promise(r=>requestAnimationFrame(r));}
    const target=document.querySelector('[data-plan-visual]'),end=target.getBoundingClientRect(),last=path.at(-1),steps=path.slice(1).map((p,i)=>Math.hypot(p[0]-path[i][0],p[1]-path[i][1]));
    const far=Math.hypot(path[0][0]-mid(end)[0],path[0][1]-mid(end)[1]);
    return {start:Math.hypot(path[0][0]-mid(from)[0],path[0][1]-mid(from)[1]),grew:last[2]/path[0][2],landed:Math.hypot(last[0]-mid(end)[0],last[1]-mid(end)[1]),biggest:Math.max(...steps)/far,frames:path.length,
      gone:!fly(),shown:getComputedStyle(target).opacity,back:getComputedStyle(thumb).opacity,took:performance.now()-began,writes:${NO_WRITES}};`;
  const results = await render(t, [
    { name: "reel", evaluate: journey("p-reel") }, { name: "picture", evaluate: journey("p-img") }, { name: "desktop", width: 1280, height: 900, evaluate: journey("p-reel") },
    { name: "closed-midway", evaluate: `${ready("p-reel")}card.click();await __wait(fly);await new Promise(r=>setTimeout(r,120));document.querySelector('[data-plan-dialog-close]').click();await new Promise(r=>setTimeout(r,120));
      return {left:!!fly()||!!document.querySelector('[role=dialog]'),back:getComputedStyle(thumb).opacity};` },
    { name: "reduced", onDocumentStart: `${planMobileStart()};localStorage.setItem('voom-motion','reduce');`,
      evaluate: `${ready("p-reel")}card.click();await __wait(()=>document.querySelector('[role=dialog]'));let seen=false;for(let i=0;i<10;i++){seen=seen||!!fly();await new Promise(r=>requestAnimationFrame(r));}return {seen,shown:getComputedStyle(document.querySelector('[data-plan-visual]')).opacity};` },
  ]);
  if (!results) return;
  const at = Object.fromEntries(results.map((r) => [r.name, r.evaluate]));
  t.diagnostic(JSON.stringify(at));
  for (const name of ["reel", "picture", "desktop"]) {
    const v = at[name];
    assert.ok(v.start < 60, `${name}: it lifts off from the card (${v.start}px away)`);
    assert.ok(v.grew > 1.8, `${name}: it grows into the preview (${v.grew}x)`);
    assert.ok(v.landed < 8, `${name}: it lands on the preview (${v.landed}px off)`);
    assert.ok(v.took > 400 && v.took < 2200, `${name}: long enough to see, never a wait (${v.took}ms)`);
    assert.deepEqual([v.gone, v.shown, v.back, v.writes], [true, "1", "1", []], name);
  }
  assert.deepEqual(at["closed-midway"], { left: false, back: "1" });
  assert.deepEqual(at.reduced, { seen: false, shown: "1" });
});
