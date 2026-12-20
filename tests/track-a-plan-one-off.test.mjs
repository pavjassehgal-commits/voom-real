import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
const { loadContentLibrary } = await import('../lib/voom/content-library.ts');
const { oneOffPlanItems, oneOffTimeLabel } = await import('../lib/voom/plan-one-off.ts');
const { createPostDraft } = await import('../lib/post/server-data.ts');

registerHooks({ resolve(s,c,next) {
  const code=s==='@/lib/voom/server-data'?'export async function getCurrentUser(){return globalThis.__oneOffUser}':s==='@/utils/supabase/admin'?'export function createAdminClient(){return globalThis.__oneOffAdmin}':null;
  return code ? { url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true } : next(s,c);
}});
const { GET } = await import('../app/api/plan/one-off/route.ts');
const A='aaaaaaaa-0000-4000-8000-000000000101',B='bbbbbbbb-0000-4000-8000-000000000102';
const ids = Array.from({length:6}, (_,i)=>`cccccccc-0000-4000-8000-00000000010${i}`);
let db,admin;
test.before(async()=>{
  ({db}=await createSupabaseLite({stopBefore:'0091'}));
  for (const owner of [A,B]) {
    await db.query('insert into auth.users(id) values($1)',[owner]);
    await db.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai')",[owner]);
  }
  admin=nativeVideoDb(db,{standalone:true});
  await createPostDraft(admin,A,{id:ids[0],kind:'instagram_post',origin:'own_asset',concept:'Terrace Coffee — fictional draft',caption:'great coffee.'});
  await createPostDraft(admin,B,{id:ids[1],kind:'instagram_post',origin:'own_asset',concept:'Other workspace private text'});
  const plan=(await db.query("insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,status,valid_from,valid_until) select $1,id,'Grow','Weekly','3_per_week','active','2035-03-01','2035-03-31' from businesses where owner_user_id=$1 returning id",[A])).rows[0].id;
  await createPostDraft(admin,A,{id:ids[2],kind:'instagram_post',origin:'own_asset',concept:'Planned post'});
  await db.query('update mara_drafts set source_plan_id=$1 where id=$2',[plan,ids[2]]);
  await db.query("insert into mara_drafts(id,conversation_id,owner_user_id,kind,title,content,channel,status,social_channel,social_format) select $1::uuid,conversation_id,$2::uuid,'linkedin_text','LinkedIn text post','Fictional café update','linkedin','draft','linkedin','text' from mara_drafts where id=$4 union all select $3::uuid,conversation_id,$2::uuid,'tiktok_video','Manual video','Add your own clip','tiktok','draft','tiktok','video' from mara_drafts where id=$4",[ids[3],A,ids[4],ids[0]]);
  await createPostDraft(admin,A,{id:ids[5],kind:'instagram_post',origin:'own_asset',concept:'Time proposed, not approved',scheduledAt:'2035-03-02T20:00:00.000Z'});
});
test.after(async()=>{await db?.close()});

test('real owner-scoped library projection includes standalone Instagram/LinkedIn/TikTok without plan membership or an active Plan',async()=>{
  const result=await loadContentLibrary(admin,A,null,{standaloneOnly:true});
  assert.deepEqual(new Set(result.items.map(x=>x.id)),new Set([ids[0],ids[3],ids[4],ids[5]]));
  assert.equal(result.limited,false);
  const onlyB=await loadContentLibrary(admin,B,null,{standaloneOnly:true});
  assert.deepEqual(onlyB.items.map(x=>x.id),[ids[1]]);
  const original=await loadContentLibrary(admin,A,null);
  assert.equal(original.items.length,5,'default Library still includes planned and standalone posts');
  assert.ok(original.items.some(x=>x.id===ids[2]));
});

test('Plan reads preserve every draft field and queue/Calendar/approval counts; unscheduled stays unscheduled',async()=>{
  const before=await db.query('select to_jsonb(d) row from mara_drafts d order by id');
  const counts=async()=>Promise.all(['content_calendar_items','instagram_publish_queue','tiktok_publish_queue','linkedin_publish_queue'].map(async table=>(await db.query(`select count(*)::int n from ${table}`)).rows[0].n));
  const beforeCounts=await counts();
  const {items}=await loadContentLibrary(admin,A,null,{standaloneOnly:true});
  const item=items.find(x=>x.id===ids[0]);
  assert.equal(item.state,'draft');assert.equal(item.scheduledAt,null);
  assert.equal(oneOffTimeLabel(item,'Asia/Dubai'),'Unscheduled');
  const timed=items.find(x=>x.id===ids[5]);
  assert.equal(timed.bucket,'drafts');assert.match(oneOffTimeLabel(timed,'Asia/Dubai'),/^Time set · 3 Mar, 00:00$/);
  assert.deepEqual(await db.query('select to_jsonb(d) row from mara_drafts d order by id'),before);
  assert.deepEqual(await counts(),beforeCounts);
});

test('published/rejected history stays in Library; an actual scheduled queue remains labelled scheduled',()=>{
  const records=[{id:'draft',bucket:'drafts'},{id:'scheduled',bucket:'scheduled'},{id:'problem',bucket:'attention'},{id:'published',bucket:'published'},{id:'rejected',bucket:'rejected'}];
  assert.deepEqual(oneOffPlanItems(records).map(x=>x.id),['draft','scheduled','problem']);
  assert.equal(records.length,5);
  assert.match(oneOffTimeLabel({scheduledAt:'2035-03-02T20:00:00Z',bucket:'scheduled'},'Asia/Dubai'),/^Scheduled · 3 Mar, 00:00$/);
  assert.equal(oneOffTimeLabel({scheduledAt:'bad',bucket:'drafts'},'Asia/Dubai'),'Time unavailable');
});

const request=owner=>new Request('https://qa.invalid/api/plan/one-off',{headers:owner?{'X-VOOM-Owner':owner}:{}});
test('GET authenticates and refuses stale/missing owner before database reads; authenticated results are no-store',async()=>{
  globalThis.__oneOffAdmin=new Proxy({}, {get(){throw new Error('must not touch DB')}});
  globalThis.__oneOffUser=null;assert.equal((await GET(request(A))).status,401);
  globalThis.__oneOffUser={id:A};
  assert.equal((await GET(request(B))).status,409);assert.equal((await GET(request())).status,409);
  globalThis.__oneOffAdmin=admin;
  const response=await GET(request(A));assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');
  const body=await response.json();assert.equal(body.ownerId,A);assert.ok(body.items.some(x=>x.id===ids[0]));assert.ok(body.items.every(x=>x.id!==ids[1]&&x.id!==ids[2]));
});

test('read errors return unavailable instead of an authoritative empty section',async()=>{
  globalThis.__oneOffUser={id:A};
  globalThis.__oneOffAdmin={from(){const q={select(){return q},eq(){return q},in(){return q},is(){return q},order(){return q},limit(){return q},then(resolve){return Promise.resolve(resolve({data:null,error:{message:'synthetic read failure'}}))}};return q}};
  const response=await GET(request(A));assert.equal(response.status,503);const body=await response.json();assert.equal(body.error,'Individual posts could not load. Try again.');assert.equal(body.items,undefined);
});

test('standalone section remains outside weekly snapshot, coverage and bulk actions, using the existing unified editor',()=>{
  const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const workspace=read('components/voom/operating/PlanWorkspace.tsx');
  assert.match(workspace,/<OneOffPlanPosts key=\{`one-off:\$\{ownerId\}`\}/);
  const section=read('components/voom/operating/OneOffPlanPosts.tsx');
  assert.match(section,/<UnifiedEditor draftId=\{item.id\} kind=\{item.kind\}/);
  assert.doesNotMatch(section,/approve|method:|POST|schedulePost|runOwnerWorkflow/);
  assert.match(read('lib/voom/workflow/read.ts'),/\.eq\("source_plan_id", snapshot.planId\)/);
});
