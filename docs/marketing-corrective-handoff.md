# Marketing recovery corrective handoff — persistent acceptance checklist

Candidate `bec859d45a590761121f653abafaff2440b28e91`, tree `ee86cc23d75f9e0b5790721fba002d9608b066d9`; Production baseline `dec84ce45da36dd95ac3c11aaa98dc3be510e71f`. Independent acceptance: **NO-GO**; nothing applied to staging or Production.

## Rules

Fix only specified items. Do not weaken, skip or delete assertions or raise performance limits. No deployment, real providers, publications, credit adjustments, shared migrations or Track B. Migrations 0109–0114 are unapplied; amend or add 0115 and recalculate checksums in both recovery docs. Preserve 30/30 native PostgreSQL 17.6 scenarios, tenant isolation, Autopilot approval gates, PostOnce, Phase 4B/4C, VOOM Flight and MARA hotfixes.

**Owner decision superseding the report's earlier disconnected-channel statement:** newly automated plans include only eligible, connected, operational channels; respect explicit opt-outs and publishing consent. Disconnected onboarding selections are not planned. Existing plans remain visible. Manual behavior is not authorization to publish.

## Blocker 1: durable slot attempts

`rolling-plan.ts` currently saves all non-429 generation failures as uncertain, including the opt-out check inside `generateContent` after beginning an attempt. `generateWorkflowPlannedContent` collapses causes to `content_generation_failed`. `0110` always holds uncertain slots; there is no operator release (0114 handles media only).

For each: run once failing, make provider healthy, rerun same slot. Required:
1. HTTP 400 `json_validate_failed` on every try: 3 calls, bounded retry then RECOVERS.
2. HTTP 200 empty `visualBrief`: 1 call, bounded retry then RECOVERS.
3. HTTP 200 2300-character caption (limit 2200): 1 call, bounded retry then RECOVERS.
4. HTTP 401: 1 call, definite not uncertain; RECOVERS once config fixed without tight loop.
5. Channel opted out before request: 0 calls; no attempt consumed; RECOVERS after opt-in. Test real service opt-out check, not only probe stub.
6. Network unknown: 1 call; stays BLOCKED/uncertain, never automatically resubmit; operator release with sufficient evidence.

Carry typed definite/unknown outcomes from AI adapter to planner. Definite: received rejected response, validation, 4xx, not configured, no request made. Unknown: transport, 5xx, crash after submission. Persist attempt limit and delay. Channel/auth/config checks precede `beginAttempt`, with a later opt-out check too that must not become uncertain. **Do not reuse owner-wide 429 cooldown:** slot-specific retry delay must not pause other slots. Exhaustion needs honest customer Retry. Add audited service-role-only release for uncertain slots, owner and stale-state guarded, requiring sufficient evidence.

## Blocker 2: Autopilot Reel retry

Correct planning output budget (1500 suspected contributor, not proven); separately test truncated/invalid JSON in adapter. Allow bounded delayed retry only when planning failed, no video submitted and reservation refunded. New generation identity and exactly one live reservation per retry, with fresh pause/mode/opt-out/spend checks. Never auto-retry submitting, submission_uncertain, or provider-handle jobs. Exhaustion must offer working Retry. Probe B run 1: planning failure, 1 call, zero video jobs, 40 refunded, zero approval cards. Run 2 must have cumulative 2 planning calls, 1 video job, one 40-credit reservation.

## Blocker 3: Today performance

`tests/perf-regression.test.mjs`: coordinator state reads must overlap in ≤6 round trips; repeated `getOperatingData` per request must use <40 reads. Share a single request/owner-scoped readiness promise started concurrently with independent reads, passed to snapshot and coordinator. Never raise limits.

## All 14 new failures (209 total, 195 baseline)

1. `perf-regression.test.mjs` — `the coordinator's state reads overlap instead of serialising`: fix code, ≤6.
2. `perf-regression.test.mjs` — `repeated getOperatingData in one request shares ONE read set`: fix code, <40.
3. `perf-regression.test.mjs` — `getOperatingData does not re-read the businesses row the layouts resolved`: seed `automation_plan_channel_opt_outs: []`.
4. `performance-intelligence.test.mjs` — `MARA's planning request carries the measured context, and only reads it once per run`: seed business `{ id: "biz-a", owner_user_id: OWNER_A, automation_plan_channel_opt_outs: [] }`.
5. `wave-2-weekly-note.test.mjs` — `MARA gets the saved note once per new-content prompt; explicit onboarding context retains precedence`: add opt-out column and channel connection tables to fixture.
6. `approval-integrity.test.mjs` — `source guards: every editing path routes through the database invariant`: approval moved to `media-arrival.ts`; assert Autopilot approves exactly evaluated `contentVersion`, and service delegates.
7. `automation-emergency-pause.test.mjs` — `scheduled planning, paid media and internal approval all re-check pause/mode`: assert one check in service and one in media-arrival, plus paused behavior; old approval call assertion also needs updating.
8. `voom-operating-system.test.mjs` — `Autopilot auto-approval runs the one safety evaluator and clears Approvals`: SQL `approve_reviewed_post` closes matching card, never newer edited-content card; point old safety assertion to `held_for_review` in media-arrival.
9–10. `mara-video-abandoned-refund-pglite.test.mjs` — `uncertain provider acceptance (submitting) is failed but never auto-refunded` and `uncertain provider acceptance (submission_uncertain) is failed but never auto-refunded`: now held queued; assert `enforced === false`, status `queued`, reservation `reserved` at 40, second submission refused.
11. `product-truth-cleanup.test.mjs` — `historical unsupported preferred_channels round-trip verbatim through load and save`.
12. `settings-brand-description.test.mjs` — `no other Settings-saved field can be silently reset by load-then-save`.
For 11–12, channels written only via `save_plan_channel_preferences`: unrelated saves leave stored channels unchanged, Channels save passes historical values verbatim to RPC, stale save refused.
13. `redesign-batch-4c.test.mjs` — `Settings keeps every real save path and shows no control without a backend`.
14. `track-a-visibility.test.mjs` — `relevant discovery surfaces consume the common policy; deep links and saved values are not removed`.
For 13–14 replace literal `preferredChannels: channels` match with checks Channels sends chosen channels, opt-outs and expected values, other sections send stored channels. All replacements must remain equally strong.

## Smaller acceptance items

0112 upload collision: customer asset upsert vs `complete_workflow_image_generation` can deadlock (31–34/40 forced collisions); data remains correct but user error or generation/5-credit hold can persist. Bounded `40P01` retries around *both database operations*, never repeat provider call.

Readiness outage: keep existing plan visible, mark readiness unavailable, pause only new planning; unreadable is not disconnected or opted out.

## Autopilot approval results to preserve

New draft version 1 with uploaded image and matching receipt, call `completeAutopilotAfterMediaArrival`: Autopilot unchanged → `approved`; paused, Manual, Assisted, legacy mode or downgrade to Free → `autonomy_blocked`; Instagram opted out → `plan_channel_opted_out`; caption edited → `content_changed`.

## Required return

Exact descendant commit and tree with changed files; updated checksums, permissions, rollback; probe A/B output; 14 tests, prior 191 focused tests, typecheck; complete full-suite failures by file/test against Production; clearly state any incompleteness. Hosted staging acceptance follows independent review.

## Runnable probes

Synthetic in-memory data, no network. Save the fenced scripts below outside the repo and run `node <script> /absolute/path/to/repo`. Advance persisted delay fields as necessary. Probe A expected cases 1–5 RECOVERS, 6 BLOCKED; probe B run 2 plans=2, jobs=1, one live 40-credit reservation. Probe A scenario 5 stubs opt-out and must be supplemented with real service test. Probe B stubs content and covers media only. Probe time-advance lines were added in handoff and not previously run.

### Probe A: slot-recovery-probe.mjs

```js
const REPO=process.argv[2]; await import(`${REPO}/tests/helpers/server-only-shim.mjs`);
const {createSupabaseLite}=await import(`${REPO}/tests/helpers/pglite-supabase.mjs`);
const {ensureRollingPlan}=await import(`${REPO}/lib/voom/workflow/rolling-plan.ts`);
const {generateWorkflowPlannedContent}=await import(`${REPO}/lib/voom/workflow/service.ts`);
const {OpenAiCompatibleProvider}=await import(`${REPO}/lib/ai/openai-compatible.ts`);
const {db}=await createSupabaseLite(); const one=async(s,a=[])=>(await db.query(s,a)).rows[0];
const good={concept:'A useful idea',hook:'',caption:'A practical update',cta:'',hashtags:[],description:'',script:[],visualBrief:'A clean image'};
const ok=c=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(c)}}]}),{status:200,headers:{'content-type':'application/json'}});
const cases={
 '1 json_validate_failed on every try':()=>new Response(JSON.stringify({error:{code:'json_validate_failed',message:'x',failed_generation:'{'}}),{status:400}),
 '2 missing visual brief':()=>ok({...good,visualBrief:''}),
 '3 caption over 2200 characters':()=>ok({...good,caption:'x'.repeat(2300)}),
 '4 HTTP 401':()=>new Response('{}',{status:401}),
 '5 channel opted out, no provider call':null,
 '6 transport failure, outcome unknown':()=>{throw new TypeError('network')},
};
let n=0;
for(const [name,resp] of Object.entries(cases)){
 const o=`aaaaaaaa-0000-4000-8000-0000000000${10+n++}`;await db.query('insert into auth.users(id) values($1)',[o]);
 const b=(await one("insert into businesses(owner_user_id,plan,automation_level) values($1,'max','assisted') returning id",[o])).id;
 const p=(await one("insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,valid_from,valid_until) values($1,$2,'g','s','weekly',current_date,current_date+7) returning id",[o,b])).id;
 let calls=0,bad=true,drafts=[];globalThis.fetch=async()=>{calls++;return bad?resp():ok(good);};
 const provider=new OpenAiCompatibleProvider({provider:'local',baseUrl:'https://example.invalid',model:'t'});
 const ports={async ensurePlan(){return p},async listItems(){return drafts},async savePlanItems(){},async requestApproval(){},async ensureMedia(){return{ok:true}},async autoApproveAndSchedule(){return{approved:false}},
  async claimSlot(_p,slot){const l=await one('select * from claim_plan_slot_generation($1,$2,$3,60)',[o,p,slot.slotKey]);if(!l)return{status:'held'};const a=[o,p,slot.slotKey,l.lease_id,l.fence];return{status:'claimed',lease:{async verify(){},async release(){await db.query('select release_plan_slot_generation($1,$2,$3,$4)',a.slice(0,4))},
   async beginAttempt(){return (await one("select begin_plan_slot_attempt($1,$2,$3,$4,$5,'planning_only') r",a)).r},
   async finishAttempt(st,c,s){await db.query('select finish_plan_slot_attempt($1,$2,$3,$4,$5,$6,$7,$8)',[...a,st,c?JSON.stringify(c):null,s??null])}}}},
  async generateContent(slot){if(!resp&&bad)throw new Error('plan_channel_opted_out');return generateWorkflowPlannedContent({business:{brand_name:'B'},goal:'g',cadence:'weekly',timeZone:'UTC',slot,plannedConcepts:[],provider})},
  async createDraft({slot,content}){const i={draftId:'d',slotKey:slot.slotKey,channel:slot.channel,format:slot.format,contentType:slot.contentType,concept:content.concept,caption:content.caption,publishAt:slot.publishAt,status:'draft'};drafts.push(i);return i}};
 const input={now:new Date(),timeZone:'UTC',cadence:'weekly',mode:'assisted',goal:'g',selectedChannels:['instagram'],stage:'planning_only'};
 const r1=await ensureRollingPlan(ports,input);const c1=calls;bad=false;
 await db.query("update plan_slot_generation_attempts set retry_at=now()-interval '1 second' where owner_user_id=$1 and state='retry_wait'",[o]); // ADDED
 const r2=await ensureRollingPlan(ports,input);
 const st=await one('select state from plan_slot_generation_attempts where owner_user_id=$1',[o]);
 console.log(`${r2.created?'RECOVERS':'BLOCKED '} | ${name} | first=${r1.failures[0]?.code} calls=${c1} | second created=${r2.created} code=${r2.failures[0]?.code??'-'} | state=${st?.state}`);
}
await db.close();

```

### Probe B: reel-plan-failure-probe.mjs

```js
const REPO=process.argv[2]; await import(`${REPO}/tests/helpers/server-only-shim.mjs`);
const {createSupabaseLite}=await import(`${REPO}/tests/helpers/pglite-supabase.mjs`); const {nativeVideoDb}=await import(`${REPO}/tests/helpers/native-video-db.mjs`);
const {buildVideoGenerationPorts}=await import(`${REPO}/lib/mara/video-ports.ts`); const {startVideoGeneration}=await import(`${REPO}/lib/mara/video-generation.ts`);
const {ensureWorkflowMedia}=await import(`${REPO}/lib/voom/workflow/media.ts`); const {ensureRollingPlan}=await import(`${REPO}/lib/voom/workflow/rolling-plan.ts`);
const {db}=await createSupabaseLite(); const q=async(s,a=[])=>(await db.query(s,a)).rows; const O='aaaaaaaa-0000-4000-8000-000000000001';
await q('insert into auth.users(id) values($1)',[O]);await q("insert into businesses(owner_user_id,plan,automation_level,allow_automatic_paid_media) values($1,'max','autopilot',true)",[O]);
const conv=(await q('insert into mara_conversations(owner_user_id) values($1) returning id',[O]))[0].id; const d=(await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','T','C','draft') returning id",[O,conv]))[0].id;
const admin=nativeVideoDb(db,{standalone:true}); let bad=true,plans=0,jobs=0;
const startVideo=async(a)=>{const ports=buildVideoGenerationPorts({admin,provider:{name:'openrouter',createVideoJob:async()=>{jobs++;return{providerJobId:'j'}},pollVideoJob:async()=>({kind:'pending'})},imageProvider:{name:'f',generateImage:async()=>{throw Error('x')}},brand:{name:'t',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
 ports.planMedia=async()=>{plans++;if(bad)throw Object.assign(new Error('malformed'),{code:'malformed_response'});return{concept:'t',visualPrompt:'s',motionDirection:'m',durationSeconds:8,overlayJson:null,cta:null}};
 const r=await startVideoGeneration(ports,{ownerId:O,draftId:d,conversationId:conv,scope:'post',kind:'reel',concept:'t',script:'t',brief:'t',idempotencyKey:a.idempotencyKey??`video:post:${d}:${crypto.randomUUID()}`,generationId:a.generationId,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:.5,monthlySpendLimitUsd:null,source:'autopilot'});
 return r.ok?{ok:true,status:200,generation:r.generation}:{status:r.status,error:r.message,code:r.errorCode??r.code,generation:null}};
const req={ownerId:O,draftId:d,conversationId:conv,contentType:'reel',concept:'t',visualBrief:'b',mode:'autopilot',planId:'max',allowAutomaticPaidMedia:true};
let cards=0; const slotItem={draftId:d,channel:'instagram',format:'reel',contentType:'reel',concept:'t',caption:'C',status:'draft'}; let items=[];
const ports={async ensurePlan(){return'p'},async listItems(){return items},async savePlanItems(){},async generateContent(){return{concept:'t',caption:'C'}},async createDraft({slot}){const i={...slotItem,slotKey:slot.slotKey,publishAt:slot.publishAt,format:slot.format,contentType:slot.contentType};items=[i];return i},async requestApproval(){cards++},ensureMedia:()=>ensureWorkflowMedia(admin,req,{deps:{startVideo}}),async autoApproveAndSchedule(){return{approved:false,reason:'autopilot_awaiting_media'}}};
const input={now:new Date(),timeZone:'UTC',cadence:'weekly',mode:'autopilot',goal:'g',selectedChannels:['instagram']};
for(let run=1;run<=2;run++){
 // If your fix adds a retry delay, advance its saved time here before run 2.
 const r=await ensureRollingPlan(ports,input);
 console.log(`run ${run}: failure=${r.failures.map(f=>f.stage+':'+f.code)} cards=${cards} planCalls=${plans} jobs=${jobs} generations=${JSON.stringify(await q('select status,error_code from mara_media_generations where draft_id=$1',[d]))} credits=${JSON.stringify(await q('select status,credits from voom_credit_ledger'))}`);
 bad=false;}
await db.close();

```

## Diagnostic details from independent report

- Slot source: `rolling-plan.ts` around 438–456, service `assertPlanChannelAllowed` around 431–432, error collapse around 1017–1057, and 0110 `begin_plan_slot_attempt`. Owner message in `marketing-plan.ts` currently directs to support but 0114 operator release covers media only. For failures 1–4 and 6 first-run public code is `content_generation_failed`; case 5 is `plan_channel_opted_out`. Uncorrected run 2 returns `slot_generation_uncertain` for all six.
- Reel source: `video-ports.ts` originally `maxTokens: 1500`; `video-generation.ts` returns refunded `plan_failed`; `workflow/media.ts` returns `media_generation_requires_attention` for failed prior generation without an asset; `rolling-plan.ts` skips approval on media failure. The existing Retry surface was not browser-verified.
- Today measured at candidate: coordinator critical path 6.5 trips, 6.4 after fixture correction, versus ≤6; `getOperatingData` 44, 43 after fixture correction, versus <40. Production passes both.
- Fixture 5 readiness tables inferred by reviewer; supplied exact table correction: `automation_plan_channel_opt_outs text[] not null default array[]::text[]`.
- The prior Full suite reported 209 failures of which 195 also on Production; a previous figure of 53 was an incomplete partial run. Full-suite comparison must identify every file and test by name rather than simply report totals.
- The owner has explicitly overridden the old report's statement that preferred but disconnected channels should still be planned. Newly automated plans require connected, configured, operational eligibility; selected but disconnected onboarding channels are excluded.
