import './helpers/server-only-shim.mjs';
import { creditActivity } from "./helpers/credit-activity.mjs";
import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createSupabaseLite, migrationSql } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb, mp4 } from './helpers/native-video-db.mjs';
registerHooks({resolve(name,ctx,next){
  if(name==='@/lib/voom/server-data')return {shortCircuit:true,url:'data:text/javascript,export async function getCurrentUser(){return globalThis.__wave0TikTok.user}'};
  if(name==='@/utils/supabase/admin')return {shortCircuit:true,url:'data:text/javascript,export function createAdminClient(){return globalThis.__wave0TikTok.admin}'};
  return next(name,ctx);
}});
const { POST, DELETE }=await import('../app/api/posts/[id]/asset/route.ts');
const { GET, PATCH }=await import('../app/api/social-drafts/[id]/route.ts');
const OWNER='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222',ID='33333333-3333-4333-8333-333333333333';
let db;before(async()=>{({db}=await createSupabaseLite());});after(()=>db?.close());
const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
const draft=async()=>(await rows('select * from mara_drafts where id=$1',[ID]))[0];
const asset=async()=>(await rows('select * from post_draft_assets where draft_id=$1',[ID]))[0];
const context={params:Promise.resolve({id:ID})};
async function fixture(t){
  await db.exec('begin');await rows('insert into auth.users(id) values($1),($2)',[OWNER,OTHER]);
  await rows("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai')",[OWNER]);
  const [conv]=await rows('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  await rows("insert into mara_drafts(id,owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,content_meta) values($1,$2,$3,'tiktok_video','tiktok','tiktok','video','Original title','Original caption','{\"script\":[\"Keep this beat\"]}')",[ID,OWNER,conv.id]);
  const admin=nativeVideoDb(db);globalThis.__wave0TikTok={admin,user:{id:OWNER}};
  const old=globalThis.fetch;globalThis.fetch=async()=>{throw Error('No external HTTP');};
  t.after(async()=>{globalThis.fetch=old;delete globalThis.__wave0TikTok;await db.exec('rollback');});return admin;
}
async function upload(bytes=mp4(),name='manual.mp4'){
  const body=new FormData();body.set('file',new File([bytes],name,{type:'video/mp4'}));body.set('origin','own_asset');
  const response=await POST(new Request('https://local.invalid/api/posts/'+ID+'/asset',{method:'POST',body}),context);return {response,body:await response.json()};
}
const get=()=>GET(new Request('https://local.invalid/api/social-drafts/'+ID),context);
async function queue(status='scheduled',provider=null){await rows("insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,idempotency_key,status,tiktok_publish_id,provider_status,published_at) values($1,$2,'Caption','2099-01-01','tiktok_manual_test_key',$3,$4,case when $3='published' then 'PUBLISH_COMPLETE' else null end,case when $3='published' then '2099-01-01'::timestamptz else null end)",[OWNER,ID,status,provider]);}

test('manual TikTok: attach valid bytes, save copy, reopen and receive owner-scoped private preview; no approval or jobs',async t=>{
  const admin=await fixture(t),before=await draft(),result=await upload();assert.equal(result.response.status,200,JSON.stringify(result.body));
  assert.equal(result.body.draft.kind,'tiktok_video');assert.equal(result.body.draft.status,'draft');assert.match(result.body.draft.asset.previewUrl,/^https:\/\/preview.invalid\//);
  const attached=await asset();assert.deepEqual(admin.objects.get(attached.storage_path),mp4());assert.ok(attached.storage_path.startsWith(OWNER+'/'));
  const after=await draft();assert.equal(after.content,before.content);assert.deepEqual(after.content_meta,before.content_meta);assert.ok(after.content_version>before.content_version);
  const response=await PATCH(new Request('https://local.invalid/api/social-drafts/'+ID,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({caption:'Edited manual caption',contentVersion:Number(after.content_version)})}),context);
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
  const reopened=await (await get()).json();assert.equal(reopened.draft.caption,'Edited manual caption');assert.match(reopened.draft.asset.previewUrl,/signed=test-only/);assert.equal(reopened.draft.status,'draft');
  for(const table of ['tiktok_publish_queue','youtube_publish_queue','instagram_publish_queue','mara_media_generations'])assert.equal((await rows(`select count(*)::int n from ${table}`))[0].n,0,table);
  assert.equal(await creditActivity(db),0,'no credit activity');
});
test('manual upload cannot access another owner or expose their preview',async t=>{const admin=await fixture(t);await upload();const old=await asset();globalThis.__wave0TikTok.user={id:OTHER};assert.equal((await get()).status,404);assert.equal((await upload()).response.status,404);assert.deepEqual(await asset(),old);assert.equal(admin.objects.size,1);});
for(const [label,bytes,name,status] of [['fake',new Uint8Array([1,2,3]),'fake.mp4',400],['truncated',mp4().slice(0,16),'short.mp4',400],['MOV',mp4(),'clip.mov',400],['oversize',(()=>{const b=new Uint8Array(4*1024*1024+1);b.set(mp4());return b;})(),'large.mp4',413]])test(`manual TikTok rejects ${label} before storage`,async t=>{const admin=await fixture(t);assert.equal((await upload(bytes,name)).response.status,status);assert.equal(admin.objects.size,0);assert.equal(await asset(),undefined);});
test('replacement withdraws approved version and per-video consent while preserving copy and script',async t=>{await fixture(t);await upload();await rows("update mara_drafts set content_meta=content_meta||'{\"tiktokPost\":{\"old\":true},\"maraGeneratedVideo\":true}' where id=$1",[ID]);await rows("update mara_drafts set status='approved' where id=$1",[ID]);await queue();const before=await draft();assert.equal((await upload(mp4({seconds:7}))).response.status,200);const after=await draft();assert.equal(after.status,'draft');assert.equal(after.approved_content_version,null);assert.equal(after.content,before.content);assert.deepEqual(after.content_meta.script,before.content_meta.script);assert.equal(after.content_meta.tiktokPost,undefined);assert.equal(after.content_meta.maraGeneratedVideo,undefined);assert.equal((await rows('select status from tiktok_publish_queue'))[0].status,'cancelled');});
for(const status of ['posting','provider_processing','published'])test(`cannot replace ${status} TikTok media`,async t=>{const admin=await fixture(t);await upload();await queue(status,status==='posting'?null:'provider-id');const before=await asset(),saved=await draft();assert.equal((await upload(mp4({seconds:8}))).response.status,409);assert.deepEqual(await asset(),before);assert.deepEqual(await draft(),saved);assert.equal(admin.objects.size,1);});
test('RPC rejects stale versions and cross-owner paths; same-byte retry is idempotent; only service role can execute',async t=>{
  await fixture(t);await upload();const a=await asset(),before=await draft();
  const call=(owner,version,path)=>rows('select attach_tiktok_uploaded_video($1,$2,$3,$4,$5,$6) ok',[owner,ID,version,path,'manual.mp4',a.byte_size]);
  assert.equal((await call(OWNER,before.content_version,a.storage_path))[0].ok,true);assert.deepEqual(await draft(),before);
  assert.equal((await call(OWNER,0,a.storage_path.replace(/[a-f0-9]{16}-/,'ffffffffffffffff-')))[0].ok,false);
  for(const role of ['anon','authenticated','service_role'])assert.equal((await rows("select has_function_privilege($1,'public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)','execute') ok",[role]))[0].ok,role==='service_role');
  await db.exec('savepoint invalid_path');await assert.rejects(call(OWNER,before.content_version,OTHER+'/post-assets/file.mp4'),/invalid_asset/);await db.exec('rollback to savepoint invalid_path; release savepoint invalid_path');
  assert.deepEqual(await draft(),before);assert.deepEqual(await asset(),a);
});
test('failed attachment rolls back every change',async t=>{
  await fixture(t);await upload();const before=await draft(),a=await asset();
  await db.exec("create function pg_temp.refuse_asset() returns trigger language plpgsql as $$ begin raise exception 'fixture attachment failure'; end $$; create trigger fixture_asset_failure before update on post_draft_assets for each row execute function pg_temp.refuse_asset(); savepoint failing_link");
  await assert.rejects(rows('select attach_tiktok_uploaded_video($1,$2,$3,$4,$5,$6)',[OWNER,ID,before.content_version,a.storage_path.replace(/[a-f0-9]{16}-/,'ffffffffffffffff-'),'manual.mp4',a.byte_size]),/fixture attachment failure/);
  await db.exec('rollback to savepoint failing_link; release savepoint failing_link');assert.deepEqual(await draft(),before);assert.deepEqual(await asset(),a);
});
test('migration rollback removes only the new capability; reapply retains private permissions',async()=>{
  const local=await createSupabaseLite();try{
    await local.db.exec(await readFile(new URL('../supabase/rollbacks/0083_tiktok_manual_video_attachment.sql',import.meta.url),'utf8'));
    assert.equal((await local.db.query("select to_regprocedure('public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)') value")).rows[0].value,null);
    await local.db.exec(migrationSql('0083_tiktok_manual_video_attachment.sql'));await local.db.exec(migrationSql('0083_tiktok_manual_video_attachment.sql'));
    assert.equal((await local.db.query("select has_function_privilege('authenticated','public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)','execute') ok")).rows[0].ok,false);
  }finally{await local.db.close();}
});

test('database boundary refuses a claim that won after an application check',async t=>{
  await fixture(t);await upload();const before=await draft(),a=await asset();await queue('posting');await db.exec('savepoint claim_won');
  await assert.rejects(rows('select attach_tiktok_uploaded_video($1,$2,$3,$4,$5,$6)',[OWNER,ID,before.content_version,a.storage_path.replace(/[a-f0-9]{16}-/,'ffffffffffffffff-'),'new.mp4',a.byte_size]),/tiktok_upload_provider_owned/);
  await db.exec('rollback to savepoint claim_won; release savepoint claim_won');assert.deepEqual(await draft(),before);assert.deepEqual(await asset(),a);
});
test('missing attachment migration fails closed without an asset link or approval',async t=>{
  await fixture(t);const before=await draft();await db.exec('savepoint missing_rpc; drop function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)');
  assert.equal((await upload()).response.status,503);assert.deepEqual(await draft(),before);assert.equal(await asset(),undefined);await db.exec('rollback to savepoint missing_rpc; release savepoint missing_rpc');
});

test('generic asset deletion cannot bypass TikTok review/provider protections',async t=>{await fixture(t);await upload();const before=await asset();const response=await DELETE(new Request('https://local.invalid/api/posts/'+ID+'/asset',{method:'DELETE'}),context);assert.equal(response.status,409);assert.deepEqual(await asset(),before);});
