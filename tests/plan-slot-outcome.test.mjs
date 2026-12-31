// Counts a full week from today, so it starts at noon; tests/late-evening-plan.test.mjs covers the last hour of the day.
import "./helpers/fixed-clock.mjs?at=2026-12-24T12:00:00Z";
import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { OpenAiCompatibleProvider } = await import('../lib/ai/openai-compatible.ts');
const { generateWorkflowPlannedContent } = await import('../lib/voom/workflow/service.ts');

const good={concept:'A useful idea',hook:'',caption:'A practical update',cta:'',hashtags:[],description:'',script:[],visualBrief:'A clean image'};
const response = x => new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(x)}}]}),{status:200});
const cases = [
  ['HTTP 400 json_validate_failed', () => new Response(JSON.stringify({error:{code:'json_validate_failed',failed_generation:'{'}}),{status:400}), 'definite'],
  ['HTTP 401', () => new Response('{}',{status:401}), 'definite'],
  ['empty visual brief', () => response({...good,visualBrief:''}), 'definite'],
  ['overlong caption', () => response({...good,caption:'x'.repeat(2300)}), 'definite'],
  ['transport unknown', () => { throw new TypeError('network'); }, 'uncertain'],
  ['response stream interrupted', () => new Response(new ReadableStream({start(controller){controller.error(new TypeError('stream lost'))}}),{status:200}), 'uncertain'],
  ['provider 5xx unknown', () => new Response('{}',{status:500}), 'uncertain'],
];
test('workflow carries provider outcome without treating a transport failure as definite', async () => {
  const original=globalThis.fetch;
  try {
    for (const [label,fetch,outcome] of cases) {
      globalThis.fetch=fetch;
      const provider=new OpenAiCompatibleProvider({provider:'local',baseUrl:'https://example.invalid',model:'t'});
      const input={business:{brand_name:'B'},goal:'g',cadence:'weekly',timeZone:'UTC',slot:{date:'2026-12-21',slotKey:'2026-12-21',channel:'instagram',format:'post',contentType:'post',publishAt:'2026-12-21T12:00:00Z'},plannedConcepts:[],provider};
      await assert.rejects(() => generateWorkflowPlannedContent(input), error => error.message === 'content_generation_failed' && error.outcome === outcome, label);
    }
  } finally { globalThis.fetch=original; }
});

test('the real channel opt-out check runs before beginning a slot attempt', async () => {
  const {buildWorkflowPorts}=await import('../lib/voom/workflow/service.ts');
  const {ensureRollingPlan}=await import('../lib/voom/workflow/rolling-plan.ts');
  let optedOut=true, began=0, providerCalls=0;
  const admin={rpc:async(name)=>{assert.equal(name,'waiting_requested_plan_slots');return {data:[],error:null}},from(table) { const q={select(){return q},eq(){return q},limit(){return q},async maybeSingle(){
    if(table==='mara_conversations') return {data:{id:'conversation'},error:null};
    if(table==='businesses') return {data:{automation_plan_channel_opt_outs:optedOut?['instagram']:[]},error:null};
    throw new Error(`unexpected table ${table}`);
  }};return q;}};
  const base=await buildWorkflowPorts(admin,{ownerId:'owner',businessId:'business',business:{},timeZone:'UTC',cadence:'weekly',goal:'g',now:new Date(),mode:'assisted',trigger:'replenish',requestedStage:'planning_only',planningDeps:{provider:{}}});
  const ports={...base,ensurePlan:async()=> 'plan',listItems:async()=>[],savePlanItems:async()=>{},assertStillAuthorized:async()=>{},
    claimSlot:async()=>({status:'claimed',lease:{verify:async()=>{},release:async()=>{},beginAttempt:async()=>{began++;return {state:'generate'}},finishAttempt:async()=>{}}}),
    generateContent:async()=>{providerCalls++;return good},createDraft:async({slot,content})=>({draftId:'d',slotKey:slot.slotKey,contentType:slot.contentType,concept:content.concept,caption:content.caption,publishAt:slot.publishAt,status:'draft'})};
  const input={now:new Date(),timeZone:'UTC',cadence:'weekly',mode:'assisted',goal:'g',selectedChannels:['instagram'],stage:'planning_only'};
  const first=await ensureRollingPlan(ports,input);
  assert.equal(first.failures[0].code,'plan_channel_opted_out');assert.equal(began,0);assert.equal(providerCalls,0);
  optedOut=false;
  const second=await ensureRollingPlan(ports,input);
  assert.equal(second.created,1);assert.equal(began,1);assert.equal(providerCalls,1);
});

test('opt-out after precheck but before provider submission is recorded as not started', async () => {
  const {buildWorkflowPorts}=await import('../lib/voom/workflow/service.ts');
  const {ensureRollingPlan}=await import('../lib/voom/workflow/rolling-plan.ts');
  let reads=0, calls=0, finished=[];
  const admin={rpc:async(name)=>{assert.equal(name,'waiting_requested_plan_slots');return {data:[],error:null}},from(table) { const q={select(){return q},eq(){return q},limit(){return q},async maybeSingle(){
    if(table==='mara_conversations') return {data:{id:'conversation'},error:null};
    if(table==='businesses') return {data:{automation_plan_channel_opt_outs:++reads>=2?['instagram']:[]},error:null};
    throw new Error(`unexpected table ${table}`);
  }};return q;}};
  const provider={structured:async()=>{calls++;throw new Error('must not be called')}};
  const base=await buildWorkflowPorts(admin,{ownerId:'owner',businessId:'business',business:{},timeZone:'UTC',cadence:'weekly',goal:'g',now:new Date(),mode:'assisted',trigger:'replenish',requestedStage:'planning_only',planningDeps:{provider}});
  const ports={...base,ensurePlan:async()=> 'plan',listItems:async()=>[],savePlanItems:async()=>{},assertStillAuthorized:async()=>{},
    claimSlot:async()=>({status:'claimed',lease:{verify:async()=>{},release:async()=>{},beginAttempt:async()=>({state:'generate'}),finishAttempt:async(state)=>{finished.push(state)}}})};
  const result=await ensureRollingPlan(ports,{now:new Date(),timeZone:'UTC',cadence:'weekly',mode:'assisted',goal:'g',selectedChannels:['instagram'],stage:'planning_only'});
  assert.equal(result.failures[0].code,'plan_channel_opted_out');
  assert.equal(calls,0);assert.deepEqual(finished,['not_started']);
});

test('planning uncertainty shows a support hold, not a retry or a false reserved-credit claim', async () => {
  const {planItemActions}=await import('../lib/voom/workflow/next-actions.ts');
  const state=planItemActions({contentType:'reel',stage:'failed',mode:'autopilot',hasMedia:false,mediaSubmissionUncertain:true,planningSubmissionUncertain:true});
  assert.match(state.headline,/Video credits were refunded/);
  assert.match(state.headline,/support/);
  assert.doesNotMatch(state.headline,/remain reserved/);
  assert.deepEqual(state.actions,[]);
});
