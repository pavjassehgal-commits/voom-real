import assert from 'node:assert/strict';
import test, {beforeEach} from 'node:test';
import {registerHooks} from 'node:module';
import {createClient} from '@supabase/supabase-js';
registerHooks({resolve(specifier, context, next) {
  const doubles = {
    '@/lib/voom/server-data': 'export async function getCurrentUser(){return globalThis.__setupUser ? {id:globalThis.__setupUser,email:"test@example.invalid"} : null}',
    '@/utils/supabase/server': 'export async function createClient(){return globalThis.__setupDb}',
    '@/utils/supabase/admin': 'export function createAdminClient(){return globalThis.__setupDb}',
    './workflow/read': 'export async function loadWorkflowSnapshot(){if(globalThis.__setupSnapshotError)throw Error("read");return globalThis.__setupSnapshot}',
  };
  return doubles[specifier] ? {url:'data:text/javascript,'+encodeURIComponent(doubles[specifier]),shortCircuit:true} : next(specifier,context);
}});
import {importApp, react, renderToStaticMarkup} from './helpers/rendered-surface.mjs';
const {readFile} = await import('node:fs/promises');
const setup = await importApp('lib/voom/setup.ts');
const {parseSetupDraft} = await importApp('lib/voom/setup-schema.ts');
const actions = await importApp('lib/voom/setup-actions.ts');
const {ThreeScreenOnboarding} = await importApp('components/voom/onboarding/ThreeScreenOnboarding.tsx');
const OWNER='77777777-7777-4777-8777-777777777777', OTHER='88888888-8888-4888-8888-888888888888';
let tables, writes, unavailable, race, trial, trialUnavailable;
function client() {
  return {
    auth:{signOut:async()=>{globalThis.__setupUser=null;return {error:null};},getClaims:async()=>({data:{claims:globalThis.__setupUser?{sub:globalThis.__setupUser}:null},error:null})},
    async rpc(name){if(name==='starter_credit_state')return trialUnavailable?{data:null,error:{code:'unavailable'}}:{data:{eligible:trial,remaining:trial?15:0,used:0},error:null};return {error:null}},
    storage:{from(){return {createSignedUrls:async paths=>({data:paths.map(path=>({path,signedUrl:'https://signed.invalid/'+path})),error:null})}}},
    from(table) {
      let op='read', payload, criteria=[];
      const result = () => {
        if (unavailable === table) return {data:null,error:{code:'unavailable'}};
        const rows=tables[table];
        const matches = row => criteria.every(([k,v])=>row[k]===v);
        const selected = rows.filter(matches);
        if (op==='read') return {data:table==='brand_kits'?selected.at(-1)??null:selected[0]??null,error:null};
        writes.push({table,op,payload:structuredClone(payload),criteria:[...criteria]});
        if(op==='upsert') {
          const found=rows.find(row=>row.user_id===payload.user_id);
          if(found)Object.assign(found,payload);else rows.push({...payload});
          return {data:payload,error:null};
        }
        if(op==='insert') {
          if(table==='businesses') {
            if(race){race=false;rows.push({id:'raced-business',plan:'free',automation_level:'manual',onboarding_completed:false,owner_user_id:payload.owner_user_id})}
            if(rows.some(row=>row.owner_user_id===payload.owner_user_id)) return {data:null,error:{code:'23505'}};
            const row={id:'business-1',plan:'free',onboarding_completed:false,...payload};if(trial&&row.automation_level==null)row.automation_level='assisted';rows.push(row);return {data:row,error:null};
          }
          if(rows.some(row=>row.owner_user_id===payload.owner_user_id&&row.version===payload.version))return {data:null,error:{code:'23505'}};
          rows.push(structuredClone(payload));return {data:payload,error:null};
        }
        selected.forEach(row=>Object.assign(row,payload));
        return {data:selected[0]??null,error:null};
      };
      const q={select(){return q},eq(k,v){criteria.push([k,v]);return q},order(){return q},limit(){return q},
        update(value){op='update';payload=value;return q},insert(value){op='insert';payload=value;return q},upsert(value){op='upsert';payload=value;return q},
        maybeSingle:async()=>result(),single:async()=>result(),then(resolve,reject){return Promise.resolve(result()).then(resolve,reject)}};
      return q;
    }
  };
}
const full = () => ({...setup.emptySetupDraft('Alex'), updatedAt:123,step:2,name:'Bean & Co.',description:'We roast coffee for our local community.',
  industry:'Restaurant / Café',goal:'More walk-in customers',offerings:['Coffee'],channels:['Instagram','LinkedIn'],weekNote:'Terrace opens Saturday.'});
beforeEach(()=>{
  globalThis.__setupUser=OWNER;globalThis.__setupSnapshotError=false;
  globalThis.__setupSnapshot={today:'2026-12-02',planValidUntil:'2026-12-08',items:[{localDate:'2026-12-03',status:'draft',failedStage:null}]};
  tables={businesses:[],profiles:[],brand_kits:[],youtube_connections:[]};writes=[];unavailable=null;race=false;trial=false;trialUnavailable=false;globalThis.__setupDb=client();
});

test('exact three blueprint screens, decisions and cadence; required validation remains',()=>{
  assert.deepEqual(setup.SETUP_STEPS,['Show MARA your business','Did MARA get it right?','Where and how often?']);
  assert.ok(setup.setupBlocker(setup.emptySetupDraft(),0));
  assert.equal(setup.setupBlocker({...setup.emptySetupDraft(),site:'beanco.ae'},0),null);
  for(const key of ['name','description','industry','goal'])assert.ok(setup.setupBlocker({...full(),[key]:''},1),key);
  assert.ok(setup.setupBlocker({...full(),channels:[]},2));
  assert.equal(setup.setupBlocker(full(),2),null);
});
test('fresh signup loads an empty draft without creating a business',async()=>{
  const state=await actions.loadSetupState();assert.equal(state.ownerId,OWNER);assert.equal(state.completed,false);assert.equal(state.draft.step,0);assert.equal(state.hasYouTubeHistory,false);assert.deepEqual(writes,[]);
});
test('progress persists across refresh/sign-out/return without creating a business or overwriting confirmed kit fields',async()=>{
  tables.brand_kits.push({owner_user_id:OWNER,version:1,answers:{avoid:{words:['cheap']},notes:'Keep me'},brief:'Existing brief',assets:[]});
  assert.deepEqual(await actions.saveSetupProgress(OWNER,full()),{ok:true});
  assert.equal(tables.businesses.length,0);assert.equal(tables.profiles.length,0);
  globalThis.__setupUser=null;await assert.rejects(actions.loadSetupState());
  globalThis.__setupUser=OWNER;const state=await actions.loadSetupState();
  assert.deepEqual(state.draft,full());assert.equal(tables.brand_kits.at(-1).answers.notes,'Keep me');
  assert.equal(tables.brand_kits.at(-1).brief,'Existing brief');
});
test('identical progress retries reuse the same kit version',async()=>{
  await actions.saveSetupProgress(OWNER,full());await actions.saveSetupProgress(OWNER,full());assert.equal(tables.brand_kits.length,1);
});
test('owner mismatch and foreign asset paths fail before writes; switching accounts never restores another draft',async()=>{
  await actions.saveSetupProgress(OWNER,full());const count=writes.length;
  globalThis.__setupUser=OTHER;assert.equal((await actions.saveSetupProgress(OWNER,full())).ok,false);assert.equal(writes.length,count);
  assert.equal((await actions.loadSetupState()).draft.name,'');
  const raw=JSON.stringify({ownerId:OWNER,draft:full()});assert.equal(setup.localSetupDraft(raw,OTHER,setup.emptySetupDraft()).name,'');
  assert.equal(parseSetupDraft({...full(),assets:[{path:OWNER+'/product/11111111-1111-4111-8111-111111111111.jpg'}]},OTHER),null);
});
test('local recovery prefers a newer owner-bound draft and tolerates corrupt data',()=>{
  const saved={...full(),updatedAt:50},fresh={...full(),updatedAt:60,name:'New name'};
  assert.deepEqual(setup.localSetupDraft(JSON.stringify({ownerId:OWNER,draft:fresh}),OWNER,saved),fresh);
  assert.deepEqual(setup.localSetupDraft('{bad',OWNER,saved),saved);
  assert.deepEqual(setup.localSetupDraft(JSON.stringify({ownerId:OWNER,draft:{...fresh,channels:null}}),OWNER,saved),saved);
});
test('completed customers bypass draft reads and cannot be changed by stale progress or prepare calls',async()=>{
  tables.businesses.push({id:'existing',owner_user_id:OWNER,onboarding_completed:true});unavailable='brand_kits';
  assert.equal((await actions.loadSetupState()).completed,true);
  assert.equal((await actions.saveSetupProgress(OWNER,full())).ok,false);
  assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,false);assert.equal(writes.length,0);
  assert.equal(renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OWNER,completed:true,initial:full()})),'');
});
test('unavailable business/profile/kit reads fail closed rather than returning empty editable data',async()=>{
  for(const table of ['businesses','profiles','brand_kits','youtube_connections']){unavailable=table;await assert.rejects(actions.loadSetupState());}
  unavailable='brand_kits';assert.equal((await actions.saveSetupProgress(OWNER,full())).ok,false);assert.equal(tables.businesses.length,0);
});

test('YouTube resumes from owner preferences, confirmed kit answers or saved progress without read-time writes',async()=>{
  for(const source of ['business','kit','progress']){
    tables={businesses:[],profiles:[],brand_kits:[],youtube_connections:[]};writes=[];
    if(source==='business')tables.businesses.push({id:'existing',owner_user_id:OWNER,preferred_channels:['YouTube'],onboarding_completed:false});
    else tables.brand_kits.push({owner_user_id:OWNER,version:1,answers:source==='kit'?{channels:['YouTube']}:{[setup.SETUP_DRAFT_KEY]:{...full(),channels:['YouTube']}},assets:[]});
    const before=structuredClone(tables),state=await actions.loadSetupState();
    assert.equal(state.hasYouTubeHistory,true,source);assert.deepEqual(state.draft.channels,['YouTube']);
    assert.deepEqual(tables,before);assert.deepEqual(writes,[]);
    const markup=renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OWNER,completed:false,initial:{...state.draft,step:2},hasYouTubeHistory:state.hasYouTubeHistory}));
    assert.match(markup,/<input type="checkbox" checked=""\/>.*?YouTube/);
  }
});

test('own connected or disconnected YouTube remains reachable but is never selected automatically; foreign connection is invisible',async()=>{
  for(const status of ['connected','disconnected','reauth_required']){
    tables.youtube_connections=[{owner_user_id:OWNER,status,access_token_encrypted:'synthetic-ciphertext',channel_id:'synthetic-channel'}];
    const before=structuredClone(tables),state=await actions.loadSetupState();
    assert.equal(state.hasYouTubeHistory,true);assert.deepEqual(state.draft.channels,[]);
    assert.deepEqual(tables,before);assert.deepEqual(writes,[]);
  }
  globalThis.__setupUser=OTHER;const state=await actions.loadSetupState();assert.equal(state.hasYouTubeHistory,false);assert.deepEqual(state.draft.channels,[]);
  assert.equal((await actions.saveSetupProgress(OWNER,{...full(),channels:['YouTube']})).ok,false);assert.deepEqual(writes,[]);
});

test('legacy YouTube-only setup prepares/completes without touching connections and the saved selection survives reload',async()=>{
  tables.businesses.push({id:'existing',owner_user_id:OWNER,plan:'pro',preferred_channels:['YouTube'],onboarding_completed:false});
  tables.youtube_connections.push({owner_user_id:OWNER,status:'connected',channel_id:'legacy-channel',access_token_encrypted:'synthetic-ciphertext'});
  const connection=structuredClone(tables.youtube_connections),value={...full(),channels:['YouTube']};
  assert.equal(setup.setupBlocker(value,2),null);
  assert.equal((await actions.prepareSetupWeek(OWNER,value)).ok,true);
  assert.deepEqual(tables.businesses[0].preferred_channels,['YouTube']);assert.deepEqual((await actions.loadSetupState()).draft.channels,['YouTube']);
  assert.equal((await actions.completeSetupWeek(OWNER)).ok,true);assert.deepEqual(tables.youtube_connections,connection);
  assert.ok(writes.every(write=>['businesses','profiles','brand_kits'].includes(write.table)));
});

test('all fresh setup screens omit YouTube; prior selection and history reveal only the legacy option',async()=>{
  const {ONBOARDING_CHANNELS,onboardingChannels,Q_CHANNELS}=await importApp('lib/voom/onboardingData.ts');
  assert.deepEqual(onboardingChannels([]),ONBOARDING_CHANNELS);assert.equal(Q_CHANNELS.includes('YouTube'),true);
  assert.deepEqual(onboardingChannels(['YouTube']).map(value=>value.label),['Instagram','TikTok','LinkedIn','YouTube']);
  for(const step of [0,1,2]){
    const markup=renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OTHER,completed:false,initial:{...full(),step}}));
    assert.doesNotMatch(markup,/YouTube/);
  }
  const markup=renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OWNER,completed:false,initial:full(),hasYouTubeHistory:true}));
  assert.match(markup,/YouTube/);assert.equal((markup.match(/checked=""/g)??[]).length,3,'two selected channels plus cadence; YouTube stays unchecked');
});

test('actual SDK setup history read is owner-bound, identity-only and GET-only across account switches',async()=>{
  const calls=[];
  const sdk=createClient('https://setup-youtube-test.invalid','isolated-test-key',{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:async(input,options)=>{
    const url=new URL(String(input));calls.push({url,method:options.method});assert.equal(options.method,'GET');
    const data=url.pathname.endsWith('/youtube_connections')&&url.searchParams.get('owner_user_id')===`eq.${OWNER}`?[{owner_user_id:OWNER}]:[];
    return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  }}});
  globalThis.__setupDb={auth:client().auth,from:sdk.from.bind(sdk)};
  assert.equal((await actions.loadSetupState()).hasYouTubeHistory,true);
  globalThis.__setupUser=OTHER;assert.equal((await actions.loadSetupState()).hasYouTubeHistory,false);
  const connections=calls.filter(call=>call.url.pathname.endsWith('/youtube_connections'));
  assert.equal(connections.length,2);assert.deepEqual(connections.map(call=>call.url.searchParams.get('select')),['owner_user_id','owner_user_id']);
  assert.deepEqual(connections.map(call=>call.url.searchParams.get('owner_user_id')),[`eq.${OWNER}`,`eq.${OTHER}`]);
});
test('preparation preserves existing kit rules, facts, voice, unknown fields and business entitlement/consent',async()=>{
  tables.businesses.push({id:'existing',owner_user_id:OWNER,plan:'pro',automation_level:'assisted',onboarding_completed:false,monthly_ad_budget:'Existing budget',publishing_permission:'Existing consent'});
  tables.brand_kits.push({owner_user_id:OWNER,version:1,answers:{avoid:{rules:['No hype'],words:['cheap']},notes:'Keep',facts_confirmed:['Founded 2014'],voice_samples:{liked:['Hi']},future_field:{keep:true}},brief:'Previous',assets:[]});
  assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);
  const kit=tables.brand_kits.at(-1),business=tables.businesses[0];
  for(const key of ['avoid','notes','facts_confirmed','voice_samples','future_field'])assert.deepEqual(kit.answers[key],tables.brand_kits[0].answers[key],key);
  assert.equal(business.id,'existing');assert.equal(business.plan,'pro');assert.equal(business.automation_level,'assisted');
  assert.equal(business.monthly_ad_budget,'Existing budget');assert.equal(business.publishing_permission,'Existing consent');assert.equal(business.onboarding_completed,false);
});
test('fresh and repeated prepares create one business and never enable paid automation or complete setup early',async()=>{
  assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);
  assert.equal(tables.businesses.length,1);assert.equal(tables.businesses[0].onboarding_completed,false);assert.notEqual(tables.businesses[0].automation_level,'assisted');assert.notEqual(tables.businesses[0].automation_level,'autopilot');
});
test('a duplicate-key insert race reuses the unique owner business',async()=>{
  race=true;assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);assert.equal(tables.businesses.length,1);assert.equal(tables.businesses[0].id,'raced-business');
});
test('invalid required values never write business details',async()=>{
  assert.equal((await actions.prepareSetupWeek(OWNER,{...full(),description:'too short'})).ok,false);assert.equal(tables.businesses.length,0);
});
test('explicit first-week request is planning-only, owner-bound and carries only this run’s note',()=>{
  const request=setup.firstWeekRequest(OWNER,full());assert.equal(request.method,'POST');assert.equal(request.headers['X-VOOM-Owner'],OWNER);
  assert.deepEqual(JSON.parse(request.body),{stage:'planning_only',cadence:'3x_week',weeklyNote:'Terrace opens Saturday.'});
  assert.equal(setup.firstWeekReady({outcome:{state:'added'},snapshot:{items:[{}]}}),true);
  for(const body of [{outcome:{state:'failed'},snapshot:{items:[{}]}},{outcome:{state:'added'},snapshot:{items:[]}},{}])assert.equal(setup.firstWeekReady(body),false);
});
test('completion refuses missing/failed first weeks, then confirms real saved rows idempotently',async()=>{
  await actions.prepareSetupWeek(OWNER,full());
  globalThis.__setupSnapshot.items=[];assert.equal((await actions.completeSetupWeek(OWNER)).ok,false);
  globalThis.__setupSnapshotError=true;assert.equal((await actions.completeSetupWeek(OWNER)).ok,false);
  globalThis.__setupSnapshotError=false;globalThis.__setupSnapshot.items=[{localDate:'2026-12-03',status:'failed',failedStage:'rejected'}];assert.equal((await actions.completeSetupWeek(OWNER)).ok,false);
  assert.equal(tables.businesses[0].onboarding_completed,false);
  globalThis.__setupSnapshot.items=[{localDate:'2026-12-03',status:'draft',failedStage:null}];assert.deepEqual(await actions.completeSetupWeek(OWNER),{ok:true});assert.equal(tables.businesses[0].onboarding_completed,true);
  assert.deepEqual(await actions.completeSetupWeek(OWNER),{ok:true});assert.equal(tables.businesses.length,1);
});
test('the customer page uses the new journey and keeps unconfirmed facts separate',async()=>{
  const page=await readFile(new URL('../app/app/onboarding/page.tsx',import.meta.url),'utf8');assert.match(page,/ThreeScreenOnboarding/);assert.doesNotMatch(page,/<OnboardingWizard/);
  const source=await readFile(new URL('../components/voom/onboarding/ThreeScreenOnboarding.tsx',import.meta.url),'utf8');
  for(const label of ['Let MARA read it','Looks right','Build my first week','Anything to feature this week?'])assert.ok(source.includes(label));
  assert.match(source,/unconfirmedFacts:/);assert.match(source,/window.location.assign\('\/app\/plan'\)/, "successful handoff reloads owner-scoped shell state");assert.match(source,/disabled=\{disabled \|\| assetBusy\}/);
  const markup=renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OWNER,completed:false,initial:setup.emptySetupDraft()}));
  assert.match(markup,/Step 1 of 3/);assert.match(markup,/Show MARA your business/);assert.doesNotMatch(markup,/Step 1 of 11/);
});


test('saved uploads resume with freshly signed previews and existing confirmed assets survive preparation',async()=>{
  const asset = id => ({id,kind:'product',path:`${OWNER}/product/${id}.jpg`,mimeType:'image/jpeg',byteSize:100,
    description:'Coffee',chips:[],look:'',describedBy:'owner'});
  const prior=asset('11111111-1111-4111-8111-111111111111'),added=asset('22222222-2222-4222-8222-222222222222');
  tables.brand_kits.push({owner_user_id:OWNER,version:1,answers:{},brief:'Existing',assets:[prior]});
  const draft={...full(),assets:[added]};
  assert.equal(parseSetupDraft(draft,OTHER),null);
  assert.equal((await actions.saveSetupProgress(OWNER,draft)).ok,true);
  const state=await actions.loadSetupState();
  assert.deepEqual(state.draft.assets,[added]);assert.ok(state.previews[added.path].startsWith('https://signed.invalid/'));
  assert.equal((await actions.prepareSetupWeek(OWNER,draft)).ok,true);
  assert.deepEqual(new Set(tables.brand_kits.at(-1).assets.map(item=>item.path)),new Set([prior.path,added.path]));
});
test('all three actual screens render their blueprint headings and decisions',()=>{
  for(const step of [0,1,2]) {
    const markup=renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:OWNER,completed:false,initial:{...full(),step}}));
    assert.ok(markup.includes(setup.SETUP_STEPS[step].replaceAll('&','&amp;')) || (step===1 && markup.includes('Did MARA get it right?')));
    assert.ok(markup.includes(`Step ${step+1}`));
    if(step===1)for(const label of ['Sells','For','Goal','Sounds','Looks right'])assert.ok(markup.includes(label));
    if(step===2)for(const label of ['Instagram','TikTok','LinkedIn','1 a week','3 a week','Daily','Build my first week'])assert.ok(markup.includes(label));
  }
});

test('first-week outage messaging names generation unavailability and saved setup, not a preserved existing plan',()=>{
 const failure={outcome:{state:'failed'},snapshot:{items:[]},error:"Your existing plan hasn't been changed. Try again."};
 assert.equal(setup.firstWeekReady(failure),false);
 const message=setup.firstWeekFailureMessage(failure,503);
 assert.match(message,/Content generation is temporarily unavailable/);assert.match(message,/setup progress is saved/);assert.match(message,/Retry/);assert.doesNotMatch(message,/existing plan/);
 assert.match(setup.firstWeekFailureMessage(failure,429),/wait a few minutes/);
 assert.equal(setup.firstWeekFailureMessage({error:'Your account changed. Reload setup.'},409),'Your account changed. Reload setup.');
});

test('onboarding sign-out uses authenticated logout, resumes durable progress and refuses a switched owner',async()=>{
 await actions.saveSetupProgress(OWNER,full());await actions.signOutSetup(OWNER);assert.equal(globalThis.__setupUser,null);await assert.rejects(actions.loadSetupState());
 globalThis.__setupUser=OTHER;await assert.rejects(actions.signOutSetup(OWNER),/account changed/);assert.equal(globalThis.__setupUser,OTHER);assert.equal((await actions.loadSetupState()).draft.name,'');
 globalThis.__setupUser=OWNER;assert.deepEqual((await actions.loadSetupState()).draft,full());
});


test('new-cohort setup defaults Assisted; resume and concurrent insert fallback preserve a chosen Manual mode',async()=>{
  trial=true;assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);
  assert.equal(tables.businesses[0].automation_level,'assisted');
  tables.businesses[0].automation_level='manual';
  assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);assert.equal(tables.businesses[0].automation_level,'manual');
  tables.businesses=[];race=true;
  assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,true);assert.equal(tables.businesses[0].automation_level,'manual');
  const updates=writes.filter(write=>write.table==='businesses'&&write.op==='update');
  assert.ok(updates.every(write=>!('automation_level' in write.payload)),'setup updates cannot reapply defaults');
  assert.equal(writes.some(write=>write.table==='voom_credit_ledger'),false,'onboarding never grants or rewrites credits');
});
test('unavailable cohort evidence blocks new Assisted initialization without a business write',async()=>{
  trialUnavailable=true;assert.equal((await actions.prepareSetupWeek(OWNER,full())).ok,false);assert.equal(tables.businesses.length,0);
});
const modeRoute=await importApp('app/api/automation-mode/route.ts');
test('mode API admits only the new Free cohort and never admits Autopilot, forged ownership or absent sessions',async()=>{
  tables.businesses.push({id:'existing',owner_user_id:OWNER,plan:'free',automation_level:'manual',onboarding_completed:false});
  const request=value=>new Request('http://local/api/automation-mode',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  assert.equal((await modeRoute.PATCH(request({mode:'assisted'}))).status,403);
  trial=true;assert.equal((await modeRoute.PATCH(request({mode:'assisted'}))).status,200);
  assert.equal(tables.businesses[0].automation_level,'assisted');
  assert.equal((await modeRoute.PATCH(request({mode:'autopilot'}))).status,403);
  assert.equal((await modeRoute.PATCH(request({mode:'manual',ownerId:OTHER}))).status,400);
  globalThis.__setupUser=OTHER;assert.equal((await modeRoute.PATCH(request({mode:'manual'}))).status,503);
  assert.equal(tables.businesses[0].automation_level,'assisted');
  globalThis.__setupUser=null;assert.equal((await modeRoute.PATCH(request({mode:'manual'}))).status,401);
});


test('Assisted controls unlock only for a verified starter cohort; Autopilot stays locked',async()=>{
  const {AutomationMode}=await importApp('components/voom/operating/AutomationMode.tsx');
  const render=starterEligible=>renderToStaticMarkup(react.createElement(AutomationMode,{initial:'assisted',plan:'free',starterEligible}));
  const eligible=render(true),legacy=render(false);
  assert.equal((eligible.match(/<button\b[^>]*\sdisabled=""/g)??[]).length,1);
  assert.equal((legacy.match(/<button\b[^>]*\sdisabled=""/g)??[]).length,2);
  assert.match(eligible,/Starter pictures require explicit requests and your final approval/);
});
