import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { readFile } from 'node:fs/promises';
import { ensureRollingPlan } from '../lib/voom/workflow/rolling-plan.ts';

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000055';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000056';
const content = {concept:'A useful idea',hook:'',caption:'A practical update',cta:'',hashtags:[],description:'',script:[],visualBrief:'A clean image'};

test('durable slot attempts fence workers, persist cooldown and output, and never replay unknown submissions', async () => {
  const {db} = await createSupabaseLite();
  await db.query('insert into auth.users(id) values ($1),($2)', [OWNER,OTHER]);
  const business = (await db.query("insert into public.businesses(owner_user_id,plan,automation_level,timezone) values($1,'max','autopilot','UTC') returning id", [OWNER])).rows[0].id;
  const plan = (await db.query(`insert into public.marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until)
    values($1,$2,'grow','strategy','daily','2026-01-01','2026-01-07') returning id`,[OWNER,business])).rows[0].id;
  const claim = async (slot) => (await db.query('select * from public.claim_plan_slot_generation($1,$2,$3,60)',[OWNER,plan,slot])).rows[0];
  const begin = async (slot, lease) => (await db.query('select public.begin_plan_slot_attempt($1,$2,$3,$4,$5,$6) as result',[OWNER,plan,slot,lease.lease_id,lease.fence,'full'])).rows[0].result;
  const finish = async (slot, lease, state, value, seconds) => (await db.query('select public.finish_plan_slot_attempt($1,$2,$3,$4,$5,$6,$7::jsonb,$8) as result',
    [OWNER,plan,slot,lease.lease_id,lease.fence,state,value ? JSON.stringify(value) : null,seconds ?? null])).rows[0].result;
  const release = async (slot, lease) => db.query('select public.release_plan_slot_generation($1,$2,$3,$4)',[OWNER,plan,slot,lease.lease_id]);

  const a = await claim('slot-a');
  assert.equal((await begin('slot-a',a)).state,'generate');
  assert.equal(await finish('slot-a',a,'retry_wait',null,60),true);
  const b = await claim('slot-b');
  assert.equal((await begin('slot-b',b)).state,'retry_wait', 'cooldown also blocks another slot');
  const todaySlot = `${new Date().toISOString().slice(0,10)}|instagram_post`;
  assert.equal((await db.query('select public.defer_plan_slot_after_rate_limit($1,$2,$3,$4) as result',[OWNER,plan,todaySlot,'planning_only'])).rows[0].result,true);
  await release('slot-b',b);
  await release('slot-a',a);
  const early = await claim('slot-a');
  assert.equal((await begin('slot-a',early)).state,'retry_wait');
  await release('slot-a',early);
  await db.query("update public.plan_slot_generation_attempts set retry_at=now()-interval '1 second' where state='retry_wait'");
  await db.query("update public.plan_provider_cooldown set until=now()-interval '1 second'"); // the shared wait ends too (0136)
  const due = (await db.query('select * from public.due_plan_slot_attempts(100)')).rows;
  assert.ok(due.some((row) => row.slot_key === todaySlot && row.resume_stage === 'planning_only'));
  assert.ok(due.every((row) => row.owner_user_id === OWNER && row.plan_id === plan));
  await db.query("update public.businesses set automation_paused_at=now() where owner_user_id=$1",[OWNER]);
  assert.equal((await db.query('select * from public.due_plan_slot_attempts(100)')).rows.length,0);
  await db.query("update public.businesses set automation_paused_at=null,automation_level='manual' where owner_user_id=$1",[OWNER]);
  assert.equal((await db.query('select * from public.due_plan_slot_attempts(100)')).rows.length,0);
  await db.query("update public.businesses set automation_level='autopilot' where owner_user_id=$1",[OWNER]);
  const resumed = await claim('slot-a');
  assert.equal((await begin('slot-a',resumed)).state,'generate');
  assert.equal(await finish('slot-a',resumed,'ready',content),true);
  await release('slot-a',resumed);
  const afterRestart = await claim('slot-a');
  assert.deepEqual(await begin('slot-a',afterRestart),{state:'ready',content});
  await release('slot-a',afterRestart);
  const c = await claim('slot-c');
  assert.equal((await begin('slot-c',c)).state,'generate');
  await release('slot-c',c); // simulate crash after submission, before acknowledgement
  const takeover = await claim('slot-c');
  assert.equal((await begin('slot-c',takeover)).state,'uncertain');
  await assert.rejects(() => finish('slot-c',c,'ready',content), /slot_lease_lost/);
  assert.equal(await finish('slot-c',takeover,'ready',content),false);
  await assert.rejects(() => db.query('select public.begin_plan_slot_attempt($1,$2,$3,$4,$5,$6)',[OTHER,plan,'slot-c',takeover.lease_id,takeover.fence,'full']), /slot_lease_lost/);
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id',[OWNER])).rows[0].id;
  const rejected = (await db.query(`insert into public.mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status,source_plan_id,source_plan_item_key)
    values($1,$2,'instagram_post','instagram','idea','caption','rejected',$3,'slot-a') returning id`,[OWNER,conv,plan])).rows[0].id;
  assert.equal((await db.query('select public.reconcile_plan_slot_receipts() as n')).rows[0].n,1);
  assert.equal((await db.query('select public.reconcile_plan_slot_receipts() as n')).rows[0].n,0);
  const persisted = await claim('slot-a');
  assert.equal((await db.query('select public.mark_plan_slot_persisted($1,$2,$3,$4,$5) as result',[OWNER,plan,'slot-a',persisted.lease_id,persisted.fence])).rows[0].result,false);
  await release('slot-a',persisted);
  assert.equal((await db.query("select state from public.plan_slot_generation_attempts where slot_key='slot-a'")).rows[0].state,'done');
  assert.equal((await db.query('select public.detach_rejected_plan_draft($1,$2,$3) as result',[OWNER,plan,rejected])).rows[0].result,true);
  assert.equal((await db.query("select count(*)::int as n from public.plan_slot_generation_attempts where slot_key='slot-a'")).rows[0].n,0);
  assert.equal((await db.query('select public.detach_rejected_plan_draft($1,$2,$3) as result',[OWNER,plan,rejected])).rows[0].result,false);
  const grants = await db.query("select has_function_privilege('authenticated','public.begin_plan_slot_attempt(uuid,uuid,text,uuid,bigint,text)','execute') as allowed");
  assert.equal(grants.rows[0].allowed,false);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.reconcile_plan_slot_receipts()','execute') as allowed")).rows[0].allowed,false);
});

test('an uncertain provider response is not submitted twice by the planning adapter', async (t) => {
  const {OpenAiCompatibleProvider} = await import('../lib/ai/openai-compatible.ts');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const result of ['transport', 'server']) {
    let calls=0;
    globalThis.fetch = async () => { calls++; if (result === 'transport') throw new TypeError('network'); return new Response('{}',{status:503}); };
    const provider = new OpenAiCompatibleProvider({provider:'local',baseUrl:'https://example.invalid',model:'test'});
    await assert.rejects(() => provider.structured({messages:[],jsonSchema:{name:'test',schema:{type:'object'}},retryUncertain:false,parse:(x)=>x}));
    assert.equal(calls,1);
  }
});

test('resumption worker groups only returned slots and fences each run to its original plan', async () => {
  const {resumeDuePlanSlots} = await import('../lib/voom/workflow/plan-resumption.ts');
  const calls=[];
  const admin={rpc:async(name) => { if (name === 'reconcile_plan_slot_receipts') return {data:0,error:null}; assert.equal(name,'due_plan_slot_attempts'); return {data:[
    {owner_user_id:OWNER,plan_id:'plan-1',slot_key:'2026-10-18|instagram_post',resume_stage:'planning_only'},
    {owner_user_id:OWNER,plan_id:'plan-1',slot_key:'2026-10-19|instagram_reel',resume_stage:'planning_only'},
    {owner_user_id:OTHER,plan_id:'plan-2',slot_key:'not-a-slot'},
  ],error:null}; }};
  const summary = await resumeDuePlanSlots(admin,{run:async(_db,input) => {calls.push(input);return {failures:[]}}});
  assert.deepEqual(summary,{plans:1,failed:0});
  assert.equal(calls[0].ownerId,OWNER); assert.equal(calls[0].expectedPlanId,'plan-1');
  assert.equal(calls[0].trigger,'scheduled'); assert.equal(calls[0].stage,'planning_only'); assert.deepEqual(calls[0].targetDates,['2026-10-18','2026-10-19']);
  assert.deepEqual(calls[0].targetSlotKeys,['2026-10-18|instagram_post','2026-10-19|instagram_reel']);
});

test('recovery cron fails closed without its secret or a valid bearer and is scheduled once', async (t) => {
  const route = await import('../app/api/cron/plan-resumption/route.ts');
  const original = process.env.CRON_SECRET;
  t.after(() => { if (original === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = original; });
  delete process.env.CRON_SECRET;
  assert.equal((await route.GET(new Request('https://example.invalid'))).status,503);
  process.env.CRON_SECRET = 'local-test-secret';
  assert.equal((await route.GET(new Request('https://example.invalid'))).status,401);
  assert.equal((await route.POST(new Request('https://example.invalid',{method:'POST',headers:{authorization:'Bearer wrong'}}))).status,401);
  const config = JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.deepEqual(config.crons.filter((entry) => entry.path === '/api/cron/plan-resumption'), [{path:'/api/cron/plan-resumption',schedule:'*/5 * * * *'}]);
});

test('rolling plan persists generated output before draft creation and resumes it without another provider call', async () => {
  let receipt = null, providerCalls = 0, drafts = [], failWrite = true;
  const ports = {
    async ensurePlan(){return 'plan'}, async listItems(){return drafts},
    async claimSlot(){ return {status:'claimed',lease:{
      async verify(){}, async release(){},
      async beginAttempt(){return receipt ? {state:'ready',content:receipt} : {state:'generate'}},
      async finishAttempt(state, value){assert.equal(state,'ready'); receipt=value},
    }}},
    async generateContent(){providerCalls++;return content},
    async createDraft({slot,content:generated}){
      if (failWrite) {failWrite=false;throw new Error('simulated_write_failure')}
      const item = {draftId:'draft',slotKey:slot.slotKey,channel:slot.channel,format:slot.format,contentType:slot.contentType,concept:generated.concept,caption:generated.caption,publishAt:slot.publishAt,status:'draft'};
      drafts.push(item); return item;
    },
    async ensureMedia(){throw Error('planning only')}, async requestApproval(){}, async autoApproveAndSchedule(){return {approved:false}}, async savePlanItems(){},
  };
  const input={now:new Date('2026-10-18T08:00:00Z'),timeZone:'Asia/Dubai',cadence:'weekly',mode:'assisted',goal:'grow',selectedChannels:['instagram'],stage:'planning_only'};
  const first=await ensureRollingPlan(ports,input);
  assert.equal(first.created,0); assert.equal(providerCalls,1); assert.ok(receipt);
  const second=await ensureRollingPlan(ports,input);
  assert.equal(second.created,1); assert.equal(providerCalls,1); assert.equal(drafts.length,1);
});
