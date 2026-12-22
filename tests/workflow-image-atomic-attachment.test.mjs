import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
test('image completion is owner-scoped, version-fenced, atomic and idempotent against customer replacement', async (t) => {
  const { db } = await createSupabaseLite(); t.after(() => db.close());
  const q = async (sql, args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);
  const [conv] = await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const fixture = async () => {
    const [draft] = await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'instagram_post','instagram','Title','Text','draft') returning id,content_version",[OWNER,conv.id]);
    const gen=randomUUID();
    await q("insert into mara_media_generations(id,owner_user_id,conversation_id,draft_id,media_type,prompt,aspect_ratio,status,idempotency_key,spend_source) values($1,$2,$3,$4,'image','visual','1:1','processing',$5,'autopilot')",[gen,OWNER,conv.id,draft.id,`test-image-${gen}`]);
    const path=`${OWNER}/post-assets/abcdef0123456789-${draft.id}.png`;
    const call=async (version=draft.content_version,previous=null,owner=OWNER) => (await q('select public.complete_workflow_image_generation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as ok',[owner,draft.id,gen,version,previous,path,'image/png',120,'MARA visual','mock']))[0].ok;
    return {draft,gen,path,call};
  };
  const [priv] = await q("select has_function_privilege('authenticated','public.complete_workflow_image_generation(uuid,uuid,uuid,bigint,text,text,text,bigint,text,text)','execute') as browser, has_function_privilege('service_role','public.complete_workflow_image_generation(uuid,uuid,uuid,bigint,text,text,text,bigint,text,text)','execute') as service");
  assert.equal(priv.browser,false); assert.equal(priv.service,true);
  const a=await fixture();
  assert.equal(await a.call(),true);
  assert.equal((await q('select status from mara_media_generations where id=$1',[a.gen]))[0].status,'completed');
  const newPath=`${OWNER}/post-assets/123456789abcdef0-${a.draft.id}.png`;
  await q("update post_draft_assets set storage_path=$1 where draft_id=$2",[newPath,a.draft.id]);
  assert.equal(await a.call(),true,'replayed lost acknowledgement cannot overwrite later replacement');
  assert.equal((await q('select storage_path from post_draft_assets where draft_id=$1',[a.draft.id]))[0].storage_path,newPath);
  const b=await fixture();
  const customerPath=`${OWNER}/post-assets/123456789abcdef0-${b.draft.id}.png`;
  await q("insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size) values($1,$2,$3,'customer','image/png',100)",[OWNER,b.draft.id,customerPath]);
  assert.equal(await b.call(),false,'customer upload wins');
  assert.equal((await q('select storage_path from post_draft_assets where draft_id=$1',[b.draft.id]))[0].storage_path,customerPath);
  assert.equal((await q('select status from mara_media_generations where id=$1',[b.gen]))[0].status,'processing');
  const c=await fixture();
  await q("update mara_drafts set content='Changed by customer' where id=$1",[c.draft.id]);
  assert.equal(await c.call(),false,'customer edits win');
  assert.equal((await q('select count(*)::int as n from post_draft_assets where draft_id=$1',[c.draft.id]))[0].n,0);
});

test('workflow provider success attaches atomically; customer upload during generation wins without an unsafe refund', async (t) => {
  await import('./helpers/server-only-shim.mjs');
  const { nativeVideoDb } = await import('./helpers/native-video-db.mjs');
  const { produceWorkflowMedia } = await import('../lib/voom/workflow/media.ts');
  const { db }=await createSupabaseLite(); t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);
  await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'pro','assisted')",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const fixture=async()=> (await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'instagram_post','instagram','Title','Text','draft') returning id",[OWNER,conv.id]))[0].id;
  const png=Buffer.alloc(40); Buffer.from([137,80,78,71,13,10,26,10]).copy(png); png.write('IHDR',12); png.writeUInt32BE(512,16); png.writeUInt32BE(512,20);
  const admin=nativeVideoDb(db,{standalone:true});
  const start=(id,generateImage)=>produceWorkflowMedia(admin,{ownerId:OWNER,draftId:id,conversationId:conv.id,contentType:'post',concept:'Example',visualBrief:'Clean',planId:'pro',allowAutomaticPaidMedia:false},{explicit:true,deps:{generateImage}});
  const first=await fixture();
  assert.deepEqual(await start(first,async()=>({provider:'mock',bytes:png})),{ok:true,state:'completed'});
  assert.equal((await q('select status from mara_media_generations where draft_id=$1',[first]))[0].status,'completed');
  assert.equal((await q('select l.status from voom_credit_ledger l join mara_media_generations g on l.generation_id=g.id::text where g.draft_id=$1',[first]))[0].status,'settled');
  const second=await fixture();
  const customerPath=`${OWNER}/post-assets/123456789abcdef0-${second}.png`;
  const outcome=await start(second,async()=>{
    await q("insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size) values($1,$2,$3,'customer','image/png',100)",[OWNER,second,customerPath]);
    return {provider:'mock',bytes:png};
  });
  assert.deepEqual(outcome,{ok:false,code:'image_submission_uncertain'});
  assert.equal((await q('select storage_path from post_draft_assets where draft_id=$1',[second]))[0].storage_path,customerPath);
  assert.equal((await q('select l.status from voom_credit_ledger l join mara_media_generations g on l.generation_id=g.id::text where g.draft_id=$1',[second]))[0].status,'reserved');
});
