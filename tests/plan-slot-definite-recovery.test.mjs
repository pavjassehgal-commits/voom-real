import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';

test('definite failures are bounded per slot and uncertain release is owner-, evidence- and version-fenced',async()=>{
 const {db}=await createSupabaseLite();
 try {
 const o='aaaaaaaa-0000-4000-8000-000000000011', other='aaaaaaaa-0000-4000-8000-000000000012';
 await db.query('insert into auth.users(id) values($1),($2)',[o,other]);
 const b=(await db.query("insert into businesses(owner_user_id,plan,automation_level,timezone) values($1,'max','assisted','UTC') returning id",[o])).rows[0].id;
 const p=(await db.query("insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until) values($1,$2,'g','s','weekly',current_date,current_date+7) returning id",[o,b])).rows[0].id;
 const claim=async(s)=>(await db.query('select * from claim_plan_slot_generation($1,$2,$3,60)',[o,p,s])).rows[0];
 const begin=async(s,l)=>(await db.query("select begin_plan_slot_attempt($1,$2,$3,$4,$5,'full') r",[o,p,s,l.lease_id,l.fence])).rows[0].r;
 const finish=async(s,l,state,seconds)=>(await db.query('select finish_plan_slot_attempt($1,$2,$3,$4,$5,$6,null,$7) r',[o,p,s,l.lease_id,l.fence,state,seconds])).rows[0].r;
 const release=async(s,l)=>db.query('select release_plan_slot_generation($1,$2,$3,$4)',[o,p,s,l.lease_id]);
 let a=await claim('a');assert.equal((await begin('a',a)).state,'generate');assert.equal(await finish('a',a,'slot_wait',60),true);await release('a',a);
 let bLease=await claim('b');assert.equal((await begin('b',bLease)).state,'generate','slot a failure does not impose owner cooldown');assert.equal(await finish('b',bLease,'not_started',null),true);await release('b',bLease);
 for(let i=0;i<2;i++){await db.query("update plan_slot_generation_attempts set retry_at=now()-interval '1 second' where slot_key='a'");a=await claim('a');assert.equal((await begin('a',a)).state,'generate');assert.equal(await finish('a',a,'slot_wait',60),true);await release('a',a)}
 a=await claim('a');assert.equal((await begin('a',a)).state,'exhausted');await release('a',a);
 assert.equal((await db.query('select retry_exhausted_plan_slots($1) n',[other])).rows[0].n,0);
 assert.equal((await db.query('select retry_exhausted_plan_slots($1) n',[o])).rows[0].n,1);
 a=await claim('a');assert.equal((await begin('a',a)).state,'generate','owner retry reopens only definite exhaustion');await release('a',a);
 let c=await claim('c');assert.equal((await begin('c',c)).state,'generate');await finish('c',c,'uncertain',null);
 const row=(await db.query("select updated_at from plan_slot_generation_attempts where slot_key='c'")).rows[0];
 const invoke=(owner,stamp,kind,ev='case-2026-provider-proof')=>db.query('select release_uncertain_plan_slot($1,$2,$3,$4,$5,$6,$7) r',[owner,p,'c',stamp,'operator-1',ev,kind]);
 await assert.rejects(()=>invoke(o,row.updated_at,'unverified'),/invalid_reconciliation_evidence/);
 assert.equal((await invoke(o,row.updated_at,'provider_confirmed_no_acceptance_or_charge')).rows[0].r,false,'live worker lease blocks operator release');
 await release('c',c);
 assert.equal((await invoke(other,row.updated_at,'provider_confirmed_no_acceptance_or_charge')).rows[0].r,false);
 assert.equal((await invoke(o,new Date('2000-01-01'),'provider_confirmed_no_acceptance_or_charge')).rows[0].r,false);
 assert.equal((await invoke(o,row.updated_at,'provider_confirmed_no_acceptance_or_charge')).rows[0].r,true);
 assert.equal((await invoke(o,row.updated_at,'provider_confirmed_no_acceptance_or_charge')).rows[0].r,false);
 assert.equal((await db.query('select count(*)::int n from plan_slot_release_audit')).rows[0].n,1);
 assert.equal((await db.query("select has_function_privilege('authenticated','public.release_uncertain_plan_slot(uuid,uuid,text,timestamptz,text,text,text)','execute') ok")).rows[0].ok,false);
 }finally{await db.close()}
});
