import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
const {getCreditSummary}=await import('../lib/billing/ledger.ts');
const {guardAndReserveMedia}=await import('../lib/billing/entitlement-guard.ts');
const {canGenerateExplicitMedia,canUseAutopilot,canUseAutomationMode}=await import('../lib/billing/plans.ts');

// No provider or hosted credentials: only synthetic SQL and the real guard.
globalThis.fetch=async()=>{throw Error('No external requests allowed in admin billing tests')};
let h,db,owner,other,unonboarded;
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
const value=async(sql,args=[]) => (await q(sql,args))[0].value;
const admin={async rpc(name,args){try{
 const signatures={admin_credit_state:['p_owner_user_id'],starter_credit_state:['p_owner_user_id'],media_credit_balance:['p_owner_user_id','p_now'],reserve_media_credits:['p_owner_user_id','p_generation_id','p_media_type','p_credits','p_source'],settle_media_credits:['p_owner_user_id','p_generation_id'],refund_media_credits:['p_owner_user_id','p_generation_id']};
 const keys=signatures[name];assert(keys,`Unexpected RPC ${name}`);const params=keys.map(k=>args[k]);if(name==='media_credit_balance'&&!params[1])params[1]=new Date().toISOString();
 return {data:await value(`select public.${name}(${params.map((_,i)=>'$'+(i+1)).join(',')}) as value`,params),error:null};
}catch(error){return {data:null,error}}}};
const balance=id=>value('select public.media_credit_balance($1) as value',[id]);
const plan=id=>value('select to_jsonb(b) as value from public.businesses b where owner_user_id=$1',[id]);
const grant=(extra={})=>{
 const r={key:'test-request-0001',email:'admin-test@example.invalid',reason:'Synthetic courtesy',operator:'Local tester',newPlan:null,expected:null,credits:50,...extra};
 return value('select to_jsonb(public.admin_change_user_billing($1,$2,$3,$4,$5::public.voom_admin_plan,$6::public.voom_admin_plan,$7)) as value',[r.key,r.email,r.reason,r.operator,r.newPlan,r.expected,r.credits]);
};
const reserve=(id,key=randomUUID(),credits=5,media='image',source='user_request')=>value('select public.reserve_media_credits($1,$2,$3,$4,$5) as value',[id,key,media,credits,source]);
async function rejected(operation,pattern){await db.exec('savepoint expected_failure');try{await assert.rejects(operation,pattern)}finally{await db.exec('rollback to savepoint expected_failure;release savepoint expected_failure')}}
test.before(async()=>{
 h=await createSupabaseLite({stopBefore:'0093'});db=h.db;
 owner=randomUUID();other=randomUUID();unonboarded=randomUUID();
 await q("insert into auth.users(id,email,created_at) values($1,'admin-test@example.invalid','2000-01-01'),($2,'other@example.invalid','2000-01-01'),($3,'not-onboarded@example.invalid','2000-01-01')",[owner,other,unonboarded]);
 await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'free','manual'),($2,'pro','assisted')",[owner,other]);
 await h.applyPending();
});
test.beforeEach(async()=>{await db.exec('begin')});
test.afterEach(async()=>{await db.exec('rollback')});
test.after(async()=>{await db.close()});

test('migration installs controls without granting any account a plan or credits',async()=>{
 assert.equal((await plan(owner)).plan,'free');assert.equal((await plan(other)).plan,'pro');
 assert.equal((await balance(owner)).bonusRemaining,0);assert.equal((await q('select * from public.voom_admin_billing_changes')).length,0);
});
test('plan upgrade is exact-account scoped, grants existing allowance and does not start automatic media',async()=>{
 const receipt=await grant({newPlan:'max',expected:'free',credits:0});assert.equal(receipt.target_user_id,owner);assert.equal(receipt.plan_before,'free');assert.equal(receipt.plan_after,'max');
 const b=await plan(owner);assert.equal(b.plan,'max');assert.equal(b.automation_level,'manual');assert.equal(b.allow_automatic_paid_media,false);
 assert.equal((await plan(other)).plan,'pro');assert.equal(receipt.credit_balance_after.allowance,500);assert.equal((await balance(owner)).bonusRemaining,0);
});
test('duplicate RPC retries return one receipt and one grant, including normalized email',async()=>{
 const first=await grant({email:' ADMIN-TEST@EXAMPLE.INVALID '});const second=await grant();assert.deepEqual(second,first);
 assert.equal((await balance(owner)).bonusRemaining,50);assert.equal((await q("select * from voom_credit_ledger where generation_id='admin_bonus:v1:test-request-0001'")).length,1);
 await rejected(()=>grant({credits:51}),/payload_mismatch/);
 await rejected(()=>db.query("insert into voom_admin_billing_changes(request_key,target_email,bonus_credits,reason,operator_label) values('test-request-0001','admin-test@example.invalid',50,'Synthetic courtesy','Local tester') on conflict do nothing"),/already_applied/);
 assert.equal((await balance(owner)).bonusRemaining,50);
});
test('credits-only Free grants fund explicit images and videos without mode escalation',async()=>{
 await grant();const b=await plan(owner);assert.equal(b.plan,'free');assert.equal(b.automation_level,'manual');assert.equal(b.allow_automatic_paid_media,false);
 for(const mediaType of ['image','video']){
  const result=await guardAndReserveMedia(admin,{ownerId:owner,planId:'free',mode:'manual',allowAutomaticPaidMedia:false,mediaType,source:'user_request',generationId:randomUUID()});assert.equal(result.allow,true,JSON.stringify(result));
 }
 assert.equal((await balance(owner)).bonusRemaining,5);assert.equal((await balance(other)).bonusRemaining,0);
 assert.equal(canGenerateExplicitMedia('free',true),true);assert.equal(canUseAutopilot('free'),false);assert.equal(canUseAutomationMode('free','assisted'),false);
 const auto=await reserve(owner,randomUUID(),5,'image','autopilot');assert.equal(auto.ok,false);assert.equal(auto.reason,'plan_not_allowed');
});
test('bonus balance survives calendar resets; debits remain allocated across plan changes and refunds',async()=>{
 await grant();const id=randomUUID();assert.equal((await reserve(owner,id,40,'video')).ok,true);
 await q("update voom_credit_ledger set created_at='2001-01-01' where owner_user_id=$1",[owner]);
 const future=await value("select public.media_credit_balance($1,'2099-02-01T00:00:00Z') as value",[owner]);assert.equal(future.bonusRemaining,10);assert.equal(future.ordinaryRemaining,0);
 await grant({key:'upgrade-later-001',newPlan:'pro',expected:'free',credits:0});assert.equal((await balance(owner)).bonusRemaining,10);assert.equal((await balance(owner)).allowance,150);
 await value('select public.refund_media_credits($1,$2) as value',[owner,id]);assert.equal((await balance(owner)).bonusRemaining,50);
 const again=await value('select public.refund_media_credits($1,$2) as value',[owner,id]);assert.equal(again.refunded,false);assert.equal((await balance(owner)).bonusRemaining,50);
});
test('paid monthly credits are spent before bonus; automatic media cannot spend gifts',async()=>{
 await grant({newPlan:'max',expected:'free',credits:60});
 await q("update businesses set automation_level='autopilot',allow_automatic_paid_media=true where owner_user_id=$1",[owner]);
 assert.equal((await reserve(owner,'monthly-first-0001',500,'video','autopilot')).ok,true);assert.equal((await balance(owner)).bonusRemaining,60);
 assert.equal((await reserve(owner,'monthly-exhausted-0001',5,'image','autopilot')).ok,false);
 assert.equal((await reserve(owner,'manual-bonus-0001',40,'video')).ok,true);assert.equal((await balance(owner)).bonusRemaining,20);
 const ledger=await value("select to_jsonb(l) as value from voom_credit_ledger l where generation_id='manual-bonus-0001'");assert.equal(ledger.admin_credits_used,40);
});
test('downgrade disables automatic media and preserves already consumed and gifted credits',async()=>{
 await grant({newPlan:'max',expected:'free'});await q("update businesses set automation_level='autopilot',allow_automatic_paid_media=true where owner_user_id=$1",[owner]);
 await grant({key:'downgrade-request-001',newPlan:'free',expected:'max',credits:0});const b=await plan(owner);assert.equal(b.plan,'free');assert.equal(b.automation_level,'manual');assert.equal(b.allow_automatic_paid_media,false);assert.equal((await balance(owner)).bonusRemaining,50);
});
test('stale plan, missing/ambiguous target, invalid credits and unknown plan fail atomically',async()=>{
 await rejected(()=>grant({newPlan:'max',expected:'pro'}),/plan_changed/);
 await rejected(()=>grant({email:'missing@example.invalid'}),/target_not_unique_or_missing/);
 await q("insert into auth.users(id,email,created_at) values(gen_random_uuid(),'ADMIN-TEST@EXAMPLE.INVALID','2000-01-01')");
 await rejected(()=>grant(),/target_not_unique_or_missing/);await q("delete from auth.users where email='ADMIN-TEST@EXAMPLE.INVALID'");
 for(const credits of [-1,1000001])await rejected(()=>grant({credits}),/check constraint/);
 await rejected(()=>grant({newPlan:'unknown',expected:'free'}),/invalid input value/);
 assert.equal((await plan(owner)).plan,'free');assert.equal((await balance(owner)).bonusRemaining,0);assert.equal((await q('select * from voom_admin_billing_changes')).length,0);
});
test('credits can await onboarding, but combined plan change refuses missing business without partial grant',async()=>{
 await rejected(()=>grant({email:'not-onboarded@example.invalid',newPlan:'pro',expected:'free'}),/complete_onboarding/);
 assert.equal((await balance(unonboarded)).bonusRemaining,0);
 await grant({email:'not-onboarded@example.invalid'});assert.equal((await balance(unonboarded)).bonusRemaining,50);assert.equal((await q('select * from businesses where owner_user_id=$1',[unonboarded])).length,0);
});
test('authenticated and anonymous callers cannot view users, change plans or self-grant credits',async()=>{
 for(const role of ['anon','authenticated'])for(const sql of [
  'select * from public.voom_admin_user_accounts',
  'select * from public.voom_admin_billing_changes',
  "select public.admin_change_user_billing('unauthorized-001','admin-test@example.invalid','Synthetic courtesy','Spoofed',null,null,50)",
  "insert into public.voom_admin_billing_changes(request_key,target_email,reason,operator_label,bonus_credits) values('forged-test-001','admin-test@example.invalid','Fake gift','Spoofed',50)",
  `select public.admin_credit_state('${owner}')`
 ])await rejected(async()=>{await db.exec(`set local role ${role}`);return db.exec(sql)},/permission denied/);
 assert.equal((await balance(owner)).bonusRemaining,0);
});
test('trusted service role can apply a request but cannot edit or forge audit result columns',async()=>{
 await db.exec('set local role service_role');const receipt=await grant();assert.equal(receipt.credit_balance_after.bonusRemaining,50);
 await rejected(()=>db.exec("update public.voom_admin_billing_changes set bonus_credits=999"),/permission denied/);
 await rejected(()=>db.exec("insert into public.voom_admin_billing_changes(request_key,target_email,reason,operator_label,bonus_credits,target_user_id) values('forged-audit-001','other@example.invalid','Fake gift','Spoofed',10,gen_random_uuid())"),/permission denied/);
 await db.exec('reset role');
 await rejected(()=>db.exec("delete from voom_admin_billing_changes"),/immutable/);
 await rejected(()=>db.exec("update voom_admin_billing_changes set reason='Rewritten'"),/immutable/);
});
test('ledger provenance corruption fails closed, and unknown generation namespace cannot consume a grant',async()=>{
 await grant();
 // Test the missing ledger case inside a savepoint without assuming ledger DELETE is guarded.
 await db.exec('savepoint corrupt');await db.exec("delete from voom_credit_ledger where generation_id='admin_bonus:v1:test-request-0001'");
 await assert.rejects(()=>balance(owner),/receipt_missing/);await db.exec('rollback to savepoint corrupt;release savepoint corrupt');
 assert.equal((await reserve(owner,'admin_bonus:v1:forged',5)).reason,'invalid');
});
test('two independent request keys add once each and competing stale upgrades cannot overwrite the winner',async()=>{
 // PGlite serializes statements. Native two-session contention remains a separate review gate.
 const [a,b]=await Promise.all([grant({key:'parallel-grant-one'}),grant({key:'parallel-grant-two'})]);assert.equal(a.target_user_id,owner);assert.equal(b.target_user_id,owner);assert.equal((await balance(owner)).bonusRemaining,100);
 await grant({key:'upgrade-winner-001',newPlan:'max',expected:'free',credits:0});
 await rejected(()=>grant({key:'upgrade-loser-001',newPlan:'pro',expected:'free',credits:10}),/plan_changed/);assert.equal((await plan(owner)).plan,'max');assert.equal((await balance(owner)).bonusRemaining,100);
});
test('summary reports separate nonexpiring credits and a real admin user lookup',async()=>{
 await grant();const summary=await getCreditSummary(admin,owner,'free',new Date(),{strict:true});assert.equal(summary.bonusRemaining,50);assert.equal(summary.remaining,50);assert.match(summary.label,/gifted.*no expiry/);
 const rows=await q('select * from public.voom_admin_user_accounts where user_id=$1',[owner]);assert.equal(rows[0].email,'admin-test@example.invalid');assert.equal(rows[0].credits.bonusRemaining,50);
 const rollback=readFileSync(new URL('../supabase/rollbacks/0093_admin_plan_credit_grants.sql',import.meta.url),'utf8');assert.match(rollback,/admin_billing_rollback_has_activity/);
});


test('rollback succeeds only before activity and preserves the existing starter balance contract',async()=>{
 const fresh=await createSupabaseLite();
 try{
  await fresh.db.exec(readFileSync(new URL('../supabase/rollbacks/0093_admin_plan_credit_grants.sql',import.meta.url),'utf8'));
  assert.equal((await fresh.db.query("select to_regclass('public.voom_admin_billing_changes') as value")).rows[0].value,null);
  const id=randomUUID();await fresh.db.query('insert into auth.users(id,created_at) values($1,clock_timestamp())',[id]);
  const state=(await fresh.db.query('select public.media_credit_balance($1) as value',[id])).rows[0].value;
  assert.equal(state.starterRemaining,15);assert.equal(state.bonusRemaining,undefined);
 }finally{await fresh.db.close()}
 await grant();
 await rejected(()=>db.exec(readFileSync(new URL('../supabase/rollbacks/0093_admin_plan_credit_grants.sql',import.meta.url),'utf8')),/admin_billing_rollback_has_activity/);
 assert.equal((await balance(owner)).bonusRemaining,50);
});


test('rollout refuses a legacy receipt namespace collision instead of reclassifying old credits',async()=>{
 const isolated=await createSupabaseLite({stopBefore:'0093'});
 try{
  const id=randomUUID();await isolated.db.query("insert into auth.users(id,created_at) values($1,'2000-01-01')",[id]);
  await isolated.db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,'admin_bonus:v1:legacy',25,'grant','granted')",[id]);
  await assert.rejects(()=>isolated.applyPending(),/admin_bonus_namespace_in_use/);await isolated.db.exec('rollback');
  const row=(await isolated.db.query("select credits from voom_credit_ledger where generation_id='admin_bonus:v1:legacy'")).rows[0];assert.equal(row.credits,25);
  assert.equal((await isolated.db.query("select to_regclass('public.voom_admin_billing_changes') as value")).rows[0].value,null);
 }finally{await isolated.db.close()}
});

test('changing plans repeatedly does not reset spending or mint another monthly allowance',async()=>{
 await grant({newPlan:'max',expected:'free',credits:0});assert.equal((await reserve(owner,'spend-existing-month-001',500,'video')).ok,true);
 for(const [key,newPlan,expected]of [['step-down-001','pro','max'],['step-up-001','max','pro']]){
  await grant({key,newPlan,expected,credits:0});assert.equal((await balance(owner)).ordinaryRemaining,0);
 }
 assert.equal((await q('select * from voom_credit_ledger where owner_user_id=$1',[owner])).length,1);
});
test('a client cannot escalate the existing business plan or spoof gift eligibility into the guard',async()=>{
 await rejected(async()=>{
  await db.exec('set local role authenticated');await q("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[owner,JSON.stringify({sub:owner,role:'authenticated'})]);
  return db.query("update businesses set plan='max' where owner_user_id=$1",[owner]);
 },/Cannot modify plan/);
 const result=await guardAndReserveMedia(admin,{ownerId:owner,planId:'free',mode:'manual',allowAutomaticPaidMedia:false,mediaType:'video',source:'user_request',generationId:randomUUID(),adminCreditEligible:true});
 assert.equal(result.allow,false);assert.equal(result.code,'plan_not_allowed');assert.equal((await plan(owner)).plan,'free');
});

test('starter gift is consumed separately before admin gifts and cannot be replenished by a grant',async()=>{
 const id=randomUUID();await q("insert into auth.users(id,email,created_at) values($1,'new-starter@example.invalid',clock_timestamp())",[id]);
 await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'free','manual')",[id]);
 await grant({email:'new-starter@example.invalid',credits:50});
 for(let i=0;i<4;i++)assert.equal((await reserve(id,`starter-plus-bonus-${i}`,5)).ok,true);
 const b=await balance(id);assert.equal(b.starterRemaining,0);assert.equal(b.bonusRemaining,45);
 await grant({key:'another-gift-001',email:'new-starter@example.invalid',credits:5});assert.equal((await balance(id)).starterRemaining,0);assert.equal((await balance(id)).bonusRemaining,50);
});
test('mixed monthly/bonus reservations and refunds allocate each funding source exactly once',async()=>{
 await grant({newPlan:'pro',expected:'free',credits:50});assert.equal((await reserve(owner,'monthly-partial-use-001',140,'video')).ok,true);
 const key='mixed-video-spend-001';assert.equal((await reserve(owner,key,40,'video')).ok,true);
 const row=await value('select to_jsonb(l) as value from voom_credit_ledger l where generation_id=$1',[key]);assert.equal(row.admin_credits_used,30);
 assert.equal((await balance(owner)).ordinaryRemaining,0);assert.equal((await balance(owner)).bonusRemaining,20);
 assert.equal((await reserve(owner,key,40,'video')).already,true);assert.equal((await balance(owner)).bonusRemaining,20);
 await value('select public.refund_media_credits($1,$2) as value',[owner,key]);assert.equal((await balance(owner)).ordinaryRemaining,10);assert.equal((await balance(owner)).bonusRemaining,50);
});
