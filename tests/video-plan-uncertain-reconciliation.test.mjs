import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';

test('uncertain AI planning is atomically held until evidence-fenced operator release',async()=>{
 const {db}=await createSupabaseLite();const q=async(s,a=[])=>(await db.query(s,a)).rows;
 const o='aaaaaaaa-0000-4000-8000-000000000071',other='aaaaaaaa-0000-4000-8000-000000000072',g=randomUUID(),next=randomUUID();
 try{
  await q('insert into auth.users(id) values($1),($2)',[o,other]);
  await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'max','autopilot')",[o]);
  const conv=(await q('insert into mara_conversations(owner_user_id) values($1) returning id',[o]))[0].id;
  const d=(await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','T','C','draft') returning id",[o,conv]))[0].id;
  await q("insert into mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,prompt,aspect_ratio,status,provider_status,idempotency_key,spend_source) values($1,$2,$3,$4,'video','T','9:16','queued','preparing',$5,'autopilot')",[g,o,d,conv,`uncertain-ai-test-${g}`]);
  await q("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'autopilot','reserved')",[o,g]);
  assert.equal((await q('select abort_video_plan_preparation($1,$2,false) ok',[o,g]))[0].ok,true);
  const [held]=await q('select error_code,provider_status,updated_at from mara_media_generations where id=$1',[g]);
  assert.equal(held.error_code,'planning_submission_uncertain');
  assert.equal((await q('select status from voom_credit_ledger where generation_id=$1',[g]))[0].status,'refunded');
  await q("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request','reserved')",[o,next]);
  const claim=()=>q("select claim_video_preparation($1,$2,$3,$4,$5,'user_request',0.5,null,false,'openrouter') r",[o,d,next,`new-claim-key-${next}`,conv]);
  assert.equal((await claim())[0].r,'planning_uncertain','even a manual retry cannot bypass uncertain planning');
  const release=(owner,stamp,kind)=>q('select release_uncertain_video_plan($1,$2,$3,$4,$5,$6) r',[owner,g,stamp,'operator-1','provider-evidence-123',kind]);
  await assert.rejects(()=>release(o,held.updated_at,'unverified'),/invalid_reconciliation_evidence/);
  assert.equal((await release(other,held.updated_at,'provider_confirmed_no_acceptance_or_charge'))[0].r,false);
  assert.equal((await release(o,new Date('2000-01-01'),'provider_confirmed_no_acceptance_or_charge'))[0].r,false);
  assert.equal((await release(o,held.updated_at,'provider_confirmed_no_acceptance_or_charge'))[0].r,true);
  assert.equal((await release(o,held.updated_at,'provider_confirmed_no_acceptance_or_charge'))[0].r,false);
  assert.equal((await q('select count(*)::int n from video_plan_reconciliation_audit'))[0].n,1);
  assert.equal((await claim())[0].r,'claimed','reviewed evidence permits a fresh explicit request');
  assert.equal((await q("select has_function_privilege('authenticated','public.release_uncertain_video_plan(uuid,uuid,timestamptz,text,text,text)','execute') ok"))[0].ok,false);
 }finally{await db.close()}
});
