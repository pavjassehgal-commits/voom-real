/** Approved starter funding acceptance. Actual SQL; every provider is a test stub. */
import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {weeklyFixture,approve,queue,cancel} from './helpers/weekly-approval-fixture.mjs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {importApp} from './helpers/rendered-surface.mjs';
const {guardAndReserveMedia}=await importApp('lib/billing/entitlement-guard.ts');
const {getCreditSummary,refundCredits,settleCredits}=await importApp('lib/billing/ledger.ts');
const {loadStarterCreditState}=await importApp('lib/billing/starter.ts');
const {effectiveAutomationMode,assertAutonomousWorkAllowed}=await importApp('lib/voom/automation-safety.ts');
const {canUseAutomationMode,canGenerateExplicitMedia}=await importApp('lib/billing/plans.ts');
const {creditCostForMedia}=await importApp('lib/billing/credits.ts');
let db,h,oldFree,oldPro,oldMax,oldSnapshot,baselineFunctions;
const receipt=owner=>`starter_image_trial:v1:${owner}`;
async function auth(created){const id=randomUUID();await db.query(`insert into auth.users(id,created_at) values($1,${created?'$2::timestamptz':'clock_timestamp()'})`,created?[id,created]:[id]);return id}
async function business(owner,plan='free',mode){
  const {rows}=await db.query('insert into businesses(owner_user_id,plan,automation_level) values($1,$2,$3) returning *',[owner,plan,mode??null]);return rows[0];
}
const call=async(name,args)=>{
  const signatures={admin_credit_state:['p_owner_user_id'],starter_credit_state:['p_owner_user_id'],media_credit_balance:['p_owner_user_id','p_now'],reserve_media_credits:['p_owner_user_id','p_generation_id','p_media_type','p_credits','p_source'],settle_media_credits:['p_owner_user_id','p_generation_id'],refund_media_credits:['p_owner_user_id','p_generation_id']};
  const keys=signatures[name];assert.ok(keys,`unexpected RPC ${name}`);
  const values=keys.map(key=>args[key]);if(name==='media_credit_balance'&&!values[1])values[1]=new Date().toISOString();
  return (await db.query(`select public.${name}(${keys.map((_,i)=>'$'+(i+1)).join(',')}) as value`,values)).rows[0].value;
};
const admin={async rpc(name,args){try{return {data:await call(name,args),error:null}}catch(error){return {data:null,error}}},from(){const q={upsert(){return q},update(){return q},eq(){return q},then(resolve){return Promise.resolve({data:null,error:null}).then(resolve)}};return q}};
const state=owner=>loadStarterCreditState(admin,owner);
const debit=(owner,id=randomUUID(),media='image',credits=5,source='user_request')=>call('reserve_media_credits',{p_owner_user_id:owner,p_generation_id:id,p_media_type:media,p_credits:credits,p_source:source});
const guard=(owner,id=randomUUID(),extra={})=>guardAndReserveMedia(admin,{ownerId:owner,planId:'free',mode:'assisted',allowAutomaticPaidMedia:false,mediaType:'image',source:'user_request',generationId:id,...extra});
async function rows(owner){return (await db.query('select to_jsonb(l)-\'starter_credits_used\'-\'admin_credits_used\' as value from voom_credit_ledger l where owner_user_id=$1 order by generation_id',[owner])).rows}
before(async()=>{
  h=await createSupabaseLite({stopBefore:'0087'});db=h.db;
  oldFree=await auth('2000-01-01');oldPro=await auth('2000-01-01');oldMax=await auth('2000-01-01');
  await business(oldFree,'free','manual');await business(oldPro,'pro','assisted');await business(oldMax,'max','autopilot');
  await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,'historical-purchase',30,'purchase','granted'),($1,'historical-spend',5,'user_request','settled')",[oldFree]);
  oldSnapshot=await rows(oldFree);
  baselineFunctions=(await db.query("select proname,oid::regprocedure::text as signature,pg_get_functiondef(oid) as definition from pg_proc where pronamespace='public'::regnamespace order by oid::regprocedure::text")).rows;
  await h.applyPending();
});
after(async()=>{await db.close()});

test('old accounts, old balances and modes are unchanged; old users with new workspaces stay excluded',async()=>{
  assert.deepEqual(await rows(oldFree),oldSnapshot);assert.deepEqual(await state(oldFree),{eligible:false,remaining:0,used:0});
  for(const [owner,mode] of [[oldFree,'manual'],[oldPro,'assisted'],[oldMax,'autopilot']])assert.equal((await db.query('select automation_level from businesses where owner_user_id=$1',[owner])).rows[0].automation_level,mode);
  const backdated=await auth('2000-01-01');assert.equal((await state(backdated)).eligible,false);
  assert.equal((await business(backdated)).automation_level,null);
  assert.equal((await getCreditSummary(admin,oldFree,'free')).remaining,25);
});

test('one exactly 15-credit receipt on auth insert, retry/login updates do not regrant; rollback is atomic',async()=>{
  const owner=await auth();assert.deepEqual(await state(owner),{eligible:true,remaining:15,used:0});
  await Promise.all(Array.from({length:6},()=>db.query('insert into auth.users(id) values($1) on conflict(id) do nothing',[owner])));
  await db.query("update auth.users set email='synthetic@example.invalid' where id=$1",[owner]);
  const grants=(await db.query('select * from voom_credit_ledger where owner_user_id=$1',[owner])).rows;
  assert.equal(grants.length,1);assert.equal(grants[0].credits,15);assert.equal(grants[0].generation_id,receipt(owner));assert.equal(grants[0].business_id,null);
  await db.exec('begin');const rolled=await auth();assert.equal((await state(rolled)).remaining,15);await db.exec('rollback');
  assert.equal((await db.query('select count(*)::int as count from voom_credit_ledger where owner_user_id=$1',[rolled])).rows[0].count,0);
  assert.equal((await state(rolled)).eligible,false);
});

test('new workspace defaults Assisted, explicit Manual survives; updates/resumption never reinitialize',async()=>{
  const owner=await auth(),manual=await auth();
  assert.equal((await business(owner)).automation_level,'assisted');
  assert.equal((await business(manual,'free','manual')).automation_level,'manual');
  await db.query("update businesses set automation_level='manual',brand_name='Changed' where owner_user_id=$1",[owner]);
  await db.query("update businesses set brand_name='Resumed' where owner_user_id=$1",[owner]);
  assert.equal((await db.query('select automation_level from businesses where owner_user_id=$1',[owner])).rows[0].automation_level,'manual');
  assert.equal(effectiveAutomationMode('assisted','free',(await state(owner)).eligible),'assisted');
  assert.equal(effectiveAutomationMode('assisted','free',false),'manual');
  assert.equal(canUseAutomationMode('free','autopilot',true),false);
  assert.equal(canGenerateExplicitMedia('free'),false,'no global Free feature unlock');
});

test('exactly three successful mocked pictures; fourth denied, settled pictures cannot be refunded for more',async()=>{
  const owner=await auth();await business(owner);let providers=0;
  for(let i=0;i<3;i++){
    const id=randomUUID(),allowed=await guard(owner,id);assert.equal(allowed.allow,true);assert.equal(allowed.credits,5);
    providers++;assert.equal((await settleCredits(admin,owner,id)).settled,true);
    assert.equal((await settleCredits(admin,owner,id)).settled,false);
    assert.equal((await refundCredits(admin,owner,id)).refunded,false,'completed starter images remain consumed');
    assert.equal((await guard(owner,id)).allow,false,'same attempt cannot authorize another provider call');
  }
  assert.equal((await guard(owner)).allow,false);assert.equal(providers,3);assert.equal((await state(owner)).remaining,0);
  assert.equal(creditCostForMedia({mediaType:'image'}),5);
});

test('competing reservations cannot exceed the gift; idempotent same-generation retries debit once',async()=>{
  const owner=await auth();await business(owner);
  const results=await Promise.all(Array.from({length:12},()=>debit(owner)));
  assert.equal(results.filter(value=>value.ok).length,3);assert.equal((await state(owner)).remaining,0);
  const other=await auth();await business(other);const id=randomUUID();
  const same=await Promise.all(Array.from({length:8},()=>debit(other,id)));
  assert.equal(same.filter(value=>!value.already).length,1);assert.equal((await state(other)).remaining,10);
});

test('failure/cancellation refunds reserved funding once; refunded IDs cannot authorize new jobs',async()=>{
  const owner=await auth();await business(owner);const id=randomUUID();assert.equal((await guard(owner,id)).allow,true);
  assert.equal((await refundCredits(admin,owner,id)).refunded,true);
  assert.equal((await refundCredits(admin,owner,id)).refunded,false);assert.equal((await state(owner)).remaining,15);
  assert.equal((await debit(owner,id)).ok,false);assert.equal((await settleCredits(admin,owner,id)).settled,false);
  assert.equal((await guard(owner)).allow,true);
  assert.equal((await refundCredits(admin,owner,receipt(owner))).refunded,false,'the grant is never refunded or recreated');
});

test('ordinary grants/purchases cannot extend Free images or fund Free video/automatic jobs',async()=>{
  const owner=await auth();await business(owner);
  await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,$2,100,'purchase','granted')",[owner,randomUUID()]);
  assert.equal((await getCreditSummary(admin,owner,'free')).remaining,115);assert.equal((await getCreditSummary(admin,owner,'free')).imageRemaining,15);
  for(let i=0;i<3;i++)assert.equal((await debit(owner)).ok,true);
  assert.equal((await debit(owner)).ok,false);
  assert.equal((await guard(owner,randomUUID(),{mediaType:'video'})).allow,false);
  assert.equal((await guard(owner,randomUUID(),{source:'autopilot',mode:'autopilot',planId:'max',allowAutomaticPaidMedia:true})).allow,false,'SQL checks actual plan even if caller context is forged');
  assert.equal((await getCreditSummary(admin,owner,'free')).ordinaryRemaining,100);
});

test('old paid entitlements, ordinary settlement/refunds and monthly allowances remain intact',async()=>{
  assert.equal((await getCreditSummary(admin,oldPro,'pro')).remaining,150);
  const id=randomUUID();assert.equal((await guard(oldPro,id,{planId:'pro'})).allow,true);
  assert.equal((await settleCredits(admin,oldPro,id)).settled,true);assert.equal((await refundCredits(admin,oldPro,id)).refunded,true,'ordinary paid refund rule unchanged');
  assert.equal((await getCreditSummary(admin,oldPro,'pro')).remaining,150);
  assert.equal((await getCreditSummary(admin,oldMax,'max')).remaining,500);
});

test('starter funding has no expiry or double debit across month boundaries and plan changes',async()=>{
  const owner=await auth();await business(owner);const id=randomUUID();await debit(owner,id);await settleCredits(admin,owner,id);
  await db.query("update voom_credit_ledger set created_at='2000-01-01' where owner_user_id=$1",[owner]);
  assert.equal((await getCreditSummary(admin,owner,'free')).starterRemaining,10);
  await db.query("update businesses set plan='pro' where owner_user_id=$1",[owner]);
  const paid=await getCreditSummary(admin,owner,'pro');assert.equal(paid.remaining,160);assert.equal(paid.used,0);
  const image=randomUUID();await debit(owner,image);await settleCredits(admin,owner,image);
  assert.equal((await getCreditSummary(admin,owner,'pro')).ordinaryRemaining,150,'starter image does not debit monthly allowance');
  const video=randomUUID();assert.equal((await debit(owner,video,'video',40)).ok,true);
  assert.equal((await getCreditSummary(admin,owner,'pro')).ordinaryRemaining,110);
  await db.query("update businesses set plan='free' where owner_user_id=$1",[owner]);
  assert.equal((await state(owner)).remaining,5);assert.equal((await debit(owner)).ok,true);assert.equal((await debit(owner)).ok,false);
});

test('owner boundaries, invalid prices and missing/corrupt provenance fail closed',async()=>{
  const a=await auth(),b=await auth();await business(a);await business(b);const id=randomUUID();await debit(a,id);
  assert.equal((await debit(b,id)).ok,false);assert.equal((await refundCredits(admin,b,id)).refunded,false);assert.equal((await state(b)).remaining,15);
  for(const [kind,price,source] of [['image',1,'user_request'],['video',5,'user_request'],['image',5,'autopilot']])assert.equal((await debit(b,randomUUID(),kind,price,source)).ok,false);
  const unavailable={rpc:async()=>({data:null,error:new Error('unavailable')})};
  assert.equal((await guardAndReserveMedia(unavailable,{ownerId:b,planId:'free',mode:'assisted',allowAutomaticPaidMedia:false,mediaType:'image',source:'user_request',generationId:randomUUID()})).allow,false);
  await db.query('update voom_credit_ledger set credits=14 where generation_id=$1',[receipt(b)]);
  await assert.rejects(()=>state(b),/could not be verified/);assert.equal((await guard(b)).allow,false);
});

test('browser roles cannot claim gifts or allocations; only eligible new Free may store Assisted',async()=>{
  const owner=await auth();
  const runAs=async(id,fn)=>{
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await db.exec('set role authenticated');try{await fn()}finally{await db.exec("reset role;reset request.jwt.claim.sub;reset request.jwt.claims")}
  };
  await runAs(owner,async()=>{
    assert.equal((await business(owner)).automation_level,'assisted','authenticated INSERT uses the protected default');
    await db.query("update businesses set automation_level='manual' where owner_user_id=$1",[owner]);
    await db.query("update businesses set automation_level='assisted' where owner_user_id=$1",[owner]);
    await assert.rejects(()=>db.query("update businesses set automation_level='autopilot' where owner_user_id=$1",[owner]),/automation_mode_not_entitled/);
    await assert.rejects(()=>db.query('update businesses set allow_automatic_paid_media=true where owner_user_id=$1',[owner]),/automatic_paid_media_not_entitled/);
    await assert.rejects(()=>db.query('update voom_credit_ledger set starter_credits_used=0 where owner_user_id=$1',[owner]),error=>error.code==='42501');
    await assert.rejects(()=>db.query('select starter_credit_state($1)',[owner]),error=>error.code==='42501');
    assert.equal((await db.query('select count(*)::int as count from voom_credit_ledger where owner_user_id=$1',[oldFree])).rows[0].count,0);
  });
  await runAs(oldFree,()=>assert.rejects(()=>db.query("update businesses set automation_level='assisted' where owner_user_id=$1",[oldFree]),/automation_mode_not_entitled/));
});

test('starter Assisted permits social planning only; existing email/other paid authorization stays restricted',async()=>{
  const owner=await auth();await business(owner);
  const client={...admin,from(){const q={select(){return q},eq(){return q},async maybeSingle(){return {data:(await db.query('select * from businesses where owner_user_id=$1',[owner])).rows[0],error:null}}};return q}};
  await assertAutonomousWorkAllowed(client,owner,'assisted',true);
  await assert.rejects(()=>assertAutonomousWorkAllowed(client,owner,'assisted'),/automation_subscription_restricted/);
  await assert.rejects(()=>assertAutonomousWorkAllowed(client,owner,'autopilot',true),/automation_mode_changed/);
});

test('funding operations leave drafts, approval versions, assets, queues and every other public table unchanged',async()=>{
  const f=await weeklyFixture(db);await approve(db,f);await queue(db,f);await cancel(db,f);
  const tables=(await db.query("select tablename from pg_tables where schemaname='public' and tablename not in ('voom_credit_ledger') order by tablename")).rows;
  const snapshot=async()=>{const value={};for(const {tablename} of tables)value[tablename]=(await db.query(`select coalesce(jsonb_agg(v order by v::text),'[]'::jsonb) as rows from (select to_jsonb(t) as v from public.${tablename} t) s`)).rows[0].rows;return value};
  const before=await snapshot();const id=randomUUID();assert.equal((await debit(f.owner,id)).ok,true);await settleCredits(admin,f.owner,id);
  assert.equal((await refundCredits(admin,f.owner,id)).refunded,false);
  const failed=randomUUID();await debit(f.owner,failed);await refundCredits(admin,f.owner,failed);
  assert.deepEqual(await snapshot(),before);
});

test('all funding functions are service-only; trigger functions are not callable by browser or service clients',async()=>{
  for(const signature of ['starter_credit_state(uuid)','media_credit_balance(uuid,timestamptz)','reserve_media_credits(uuid,text,text,integer,text)','refund_media_credits(uuid,text)']){
    for(const role of ['anon','authenticated'])assert.equal((await db.query('select has_function_privilege($1,$2,\'execute\') as allowed',[role,signature])).rows[0].allowed,false);
    assert.equal((await db.query("select has_function_privilege('service_role',$1,'execute') as allowed",[signature])).rows[0].allowed,true);
  }
  for(const name of ['initialize_auth_starter_images()','default_starter_approval_mode()'])for(const role of ['anon','authenticated','service_role'])assert.equal((await db.query('select has_function_privilege($1,$2,\'execute\') as allowed',[role,name])).rows[0].allowed,false);
});

test('real Supabase SDK serializes bounded POST RPCs with no client funding or eligibility inputs',async()=>{
  const owner=await auth();await business(owner);const calls=[];
  const client=createClient('https://starter-test.invalid','isolated-test-key',{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:async(input,options)=>{
    const url=new URL(String(input));assert.equal(options.method,'POST');assert.equal(url.search,'');
    const name=url.pathname.split('/').at(-1),body=JSON.parse(options.body);calls.push({name,body});
    const value=await call(name,body);return new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
  }}});
  const id=randomUUID();assert.equal((await guardAndReserveMedia(client,{ownerId:owner,planId:'free',mode:'assisted',mediaType:'image',source:'user_request',allowAutomaticPaidMedia:false,generationId:id})).allow,true);
  assert.equal((await getCreditSummary(client,owner,'free')).starterRemaining,10);
  assert.deepEqual(calls.map(c=>c.name),['starter_credit_state','reserve_media_credits','media_credit_balance']);
  assert.deepEqual(calls[1].body,{p_owner_user_id:owner,p_generation_id:id,p_media_type:'image',p_credits:5,p_source:'user_request'});
});


test('rollout cutoff is durable; backdated accounts and old-account updates cannot join the cohort',async()=>{
  const definition=(await db.query("select pg_get_triggerdef(oid) as value from pg_trigger where tgname='initialize_new_auth_starter_images'")).rows[0].value;
  const cutoff=definition.match(/initialize_auth_starter_images\('([^']+)'\)/)?.[1];assert.ok(cutoff);
  const before=randomUUID(),at=randomUUID();
  await db.query("insert into auth.users(id,created_at) values($1,$3::timestamptz-interval '1 microsecond'),($2,$3::timestamptz)",[before,at,cutoff]);
  assert.equal((await state(before)).eligible,false);assert.equal((await state(at)).remaining,15);
  await db.query('update auth.users set created_at=clock_timestamp() where id=$1',[oldFree]);
  assert.equal((await state(oldFree)).eligible,false);
});

test('settlement/refund order has only two valid outcomes; a refunded attempt never settles later',async()=>{
  for(const settleFirst of [true,false]){
    const owner=await auth();await business(owner);const id=randomUUID();await debit(owner,id);
    const operations=settleFirst?[settleCredits(admin,owner,id),refundCredits(admin,owner,id)]:[refundCredits(admin,owner,id),settleCredits(admin,owner,id)];
    const result=await Promise.all(operations);
    assert.equal(settleFirst?result[0].settled:result[0].refunded,true);
    assert.equal(settleFirst?result[1].refunded:result[1].settled,false);
    assert.equal((await state(owner)).remaining,settleFirst?10:15);
  }
});

test('grant failure rolls back account creation instead of claiming an incomplete gift',async()=>{
  const other=await auth('2000-01-01'),id=randomUUID();
  await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,$2,1,'grant','granted')",[other,receipt(id)]);
  await assert.rejects(()=>db.query('insert into auth.users(id,created_at) values($1,clock_timestamp())',[id]),/starter_receipt_invalid/);
  assert.equal((await db.query('select count(*)::int as count from auth.users where id=$1',[id])).rows[0].count,0);
  assert.equal((await db.query('select credits from voom_credit_ledger where generation_id=$1',[receipt(id)])).rows[0].credits,1);
});

const INSTAGRAM_SAVE_0102_REPLACED='save_instagram_connection(uuid,text,text,text,text,text,text[],timestamp with time zone,text,text,text,smallint)';
const INSTAGRAM_SAVE_0102_ALLOWED_ADDITIONS=[
  " v_granted text[]; v_verified_at timestamptz; v_evidence text := 'unverified';",
  " if p_granted_scopes is not null then select array_agg(distinct s order by s) into v_granted from unnest(p_granted_scopes) as s where s is not null; if v_granted is null or not v_granted <@ array[ 'instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights' ]::text[] then raise exception 'instagram_granted_scopes_invalid'; end if; v_verified_at := now(); v_evidence := 'meta_confirmed'; end if;",
  " perform set_config('voom.instagram_scope_evidence_writer', 'save_instagram_connection', true);",
  ", granted_scopes, scopes_verified_at, scope_evidence",
  ", v_granted, v_verified_at, v_evidence",
  ", granted_scopes = excluded.granted_scopes, scopes_verified_at = excluded.scopes_verified_at, scope_evidence = excluded.scope_evidence",
  " perform set_config('voom.instagram_scope_evidence_writer', '', true);",
];
const INSTAGRAM_SAVE_0102_SUCCESSOR='save_instagram_connection(uuid,text,text,text,text,text,text[],timestamp with time zone,text,text,text,smallint,text[])';
test('only the three approved existing functions change; settlement, 0085 and 0086 safeguards are identical',async()=>{
  const current=(await db.query("select oid::regprocedure::text as signature,pg_get_functiondef(oid) as definition from pg_proc where pronamespace='public'::regnamespace")).rows;
  const bySignature=new Map(current.map(row=>[row.signature,row.definition]));
  for(const row of baselineFunctions){
    if(['reserve_media_credits','refund_media_credits','protect_business_automation_mode'].includes(row.proname))continue;
    // 0102 (later, separately reviewed) replaces exactly this signature with a 13-argument version.
    if(row.signature===INSTAGRAM_SAVE_0102_REPLACED){
      assert.equal(bySignature.has(row.signature),false,'0102 drops the 12-argument signature (no ambiguous overload)');
      const successor=bySignature.get(INSTAGRAM_SAVE_0102_SUCCESSOR);
      assert.ok(successor,'0102 provides the 13-argument successor');
      // Strict: the successor must equal the original EXCEPT for an explicit allowlist of additions, each
      // present exactly once. Any other change (an extra assignment, statement or column) fails here.
      const flat=s=>s.replace(/--[^\n]*/g,'').replace(/\s+/g,' ').toLowerCase().trim();
      const split=s=>{const i=s.indexOf('$function$');return [flat(s.slice(0,i)),flat(s.slice(i))]};
      const [oldHead,oldBody]=split(row.definition);const [newHead,newBody]=split(successor);
      assert.equal(newHead,oldHead.replace('p_key_version smallint default 1)','p_key_version smallint default 1, p_granted_scopes text[] default null::text[])'),'only p_granted_scopes is added to the signature');
      let reduced=newBody;
      for(const addition of INSTAGRAM_SAVE_0102_ALLOWED_ADDITIONS){
        assert.equal(reduced.split(addition).length-1,1,`allowed addition appears exactly once: ${addition.slice(0,60)}`);
        reduced=reduced.replace(addition,'');
      }
      assert.equal(reduced,oldBody,'apart from the allowlisted evidence additions, connection and token writes are byte-identical');
      continue;
    }
    // 0104 (resumable uploads) keeps this function whole under a private name and puts a wrapper in front of it.
    if(row.proname==='attach_tiktok_uploaded_video'){
      const kept=row.signature.replace(row.proname,`${row.proname}_pre_direct`);
      assert.equal(bySignature.get(kept),row.definition.replace(row.proname,`${row.proname}_pre_direct`),'the original attach logic is unchanged apart from its name');
      assert.match(bySignature.get(row.signature),/return public\.attach_tiktok_uploaded_video_pre_direct\(p_owner,p_draft,p_version,p_path,p_name,p_bytes\);/);
      for(const role of ['anon','authenticated','service_role'])assert.equal((await db.query('select has_function_privilege($1,$2,$3) as ok',[role,`public.${kept}`,'execute'])).rows[0].ok,false,`${role} cannot bypass the wrapper`);
      continue;
    }
    // 0117 lets a published row go only once its account no longer exists; nothing else in the guard moves.
    if(row.signature==='tiktok_publish_queue_guard()'){
      const allowed="old.status = 'published' and exists (select 1 from auth.users u where u.id = old.owner_user_id) then";
      const guard=bySignature.get(row.signature);
      assert.equal(guard.split(allowed).length-1,1);
      assert.equal(guard.replace(allowed,"old.status = 'published' then"),row.definition,'only the account-deletion exception is added');
      continue;
    }
    assert.equal(bySignature.get(row.signature),row.definition,row.signature);
  }
});

test('legacy/custom use of the receipt namespace aborts rollout without changing old credit data',async()=>{
  const isolated=await createSupabaseLite({stopBefore:'0087'});
  try{
    const owner=randomUUID();await isolated.db.query('insert into auth.users(id) values($1)',[owner]);
    await isolated.db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,$2,15,'grant','granted')",[owner,receipt(owner)]);
    await assert.rejects(()=>isolated.applyPending(),/starter_receipt_namespace_in_use/);await isolated.db.exec('rollback');
    assert.equal((await isolated.db.query("select count(*)::int as count from information_schema.columns where table_name='voom_credit_ledger' and column_name='starter_credits_used'")).rows[0].count,0);
    assert.equal((await isolated.db.query('select credits from voom_credit_ledger where owner_user_id=$1',[owner])).rows[0].credits,15);
  }finally{await isolated.db.close()}
});
