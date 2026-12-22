import assert from 'node:assert/strict';
import test, {before, beforeEach, after} from 'node:test';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {PGlite} from '@electric-sql/pglite';
import {importApp} from './helpers/rendered-surface.mjs';

// Only authentication and the rolling engine are doubled. The real workflow
// service, prompt builder, note service and API run against PostgreSQL (PGlite).
// The engine's existing planning-only regression suite is run separately.
registerHooks({resolve(s,c,next){
  const code = s === '@/lib/voom/server-data' ? 'export async function getCurrentUser(){return globalThis.__noteUser ? {id:globalThis.__noteUser}:null}'
    : s === '@/utils/supabase/admin' ? 'export function createAdminClient(){return globalThis.__noteDb}'
    : s === './rolling-plan' && c.parentURL?.endsWith('/lib/voom/workflow/service.ts') ? `export async function ensureRollingPlan(ports,input){
      globalThis.__noteRuns.push(input);
      const date=globalThis.__noteSlotDate??'2026-12-03';
      return {generated:await ports.generateContent({date,publishAt:date+'T14:00:00Z',channel:'instagram',format:'post',contentType:'post'})};
    }` : null;
  return code ? {url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true}:next(s,c);
}});
const notes=await importApp('lib/voom/workflow/weekly-note-service.ts');
const pure=await importApp('lib/voom/workflow/weekly-note.ts');
const workflow=await importApp('lib/voom/workflow/service.ts');
const route=await importApp('app/api/plan/weekly-note/route.ts');
const A='77777777-7777-4777-8777-777777777777',B='88888888-8888-4888-8888-888888888888';
const NOW=new Date(), WEEK=pure.planNoteWeek(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dubai'}).format(NOW));
let pg, db, writes, failRead, beforeUpdate;
const ident = value => {assert.match(value,/^[a-z_]+$/);return `"${value}"`};
function client(){return {async rpc(name,args){
  assert.equal(name,'save_plan_weekly_note');
  if(beforeUpdate){const fn=beforeUpdate;beforeUpdate=null;await fn()}
  writes.push('marketing_plans');
  try{const result=await pg.query('select public.save_plan_weekly_note($1,$2,$3,$4,$5) as value',[args.p_owner_user_id,args.p_plan_id,args.p_week,args.p_note,args.p_previous_note]);return {data:result.rows[0].value,error:null}}catch(error){return {data:null,error}}
},from(table){
  let filters=[],patch,insert,fields='*',ordering='',limit='';
  const q={
    select(value='*'){fields=value;return q},eq(k,v){filters.push([k,v]);return q},
    order(k,{ascending}={}){ordering=` order by ${ident(k)} ${ascending===false?'desc':'asc'}`;return q},limit(n){limit=` limit ${Number(n)}`;return q},
    update(value){patch=value;return q},insert(value){insert=value;return q},
    async execute(single){
      if(failRead && table==='marketing_plans' && !patch && !insert)return {data:null,error:{message:'unavailable'}};
      if(beforeUpdate && patch){const fn=beforeUpdate;beforeUpdate=null;await fn()}
      const args=[];
      const param=(key,value)=>{args.push(Array.isArray(value) && key==='selected_channels' ? '{'+value.join(',')+'}' : typeof value==='object'?JSON.stringify(value):value);return `$${args.length}${key==='source_summary'||['planned_posts','planned_campaigns','recommendations'].includes(key)?'::jsonb':''}`};
      const columns=fields==='*'?'*':fields.split(',').map(ident).join(',');
      const where=filters.length?' where '+filters.map(([key,value])=>`${ident(key)} = ${param(key,value)}`).join(' and '):'';
      let sql;
      if(patch){const set=Object.entries(patch).map(([key,value])=>`${ident(key)}=${param(key,value)}`).join(',');sql=`update ${ident(table)} set ${set}${where} returning ${columns}`;writes.push(table)}
      else if(insert){const keys=Object.keys(insert);sql=`insert into ${ident(table)} (${keys.map(ident).join(',')}) values (${keys.map(key=>param(key,insert[key])).join(',')}) returning ${columns}`;writes.push(table)}
      else sql=`select ${columns} from ${ident(table)}${where}${ordering}${limit}`;
      try{const {rows}=await pg.query(sql,args);return {data:single?rows[0]??null:rows,error:null}}catch(error){return {data:null,error}}
    },maybeSingle(){return q.execute(true)},single(){return q.execute(true)},then(resolve,reject){return q.execute(false).then(resolve,reject)},
  };return q;
}}}
before(async()=>{
  pg=new PGlite();
  await pg.exec(`create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create role anon;create role authenticated;create role service_role;
    create function public.set_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now();return new;end$$;
    create table businesses(id uuid primary key,owner_user_id uuid,timezone text,main_goal text,content_frequency text,preferred_channels text[],brand_name text,brand_description text,industry text,target_customer text[],brand_personality text[],automation_level text,automation_paused_at timestamptz,plan text,automation_plan_channel_opt_outs text[] not null default array[]::text[],onboarding_completed boolean not null default false);
    create table instagram_connections(owner_user_id uuid,username text,display_name text,account_type text,profile_picture_url text,scopes text[],status text,token_expires_at timestamptz,last_synced_at timestamptz,connected_at timestamptz);
    create table tiktok_connections(owner_user_id uuid,open_id text,display_name text,avatar_url text,creator_username text,scopes text[],status text,access_token_expires_at timestamptz,refresh_token_expires_at timestamptz,default_privacy text,last_synced_at timestamptz,connected_at timestamptz);
    create table youtube_connections(owner_user_id uuid,channel_id text,channel_title text,channel_handle text,thumbnail_url text,scopes text[],status text,access_token_expires_at timestamptz,default_privacy text,default_made_for_kids boolean,last_synced_at timestamptz,connected_at timestamptz);
    create table brand_kits(owner_user_id uuid,version int,answers jsonb,brief text,assets jsonb);
    create table mara_conversations(id uuid default gen_random_uuid(),owner_user_id uuid,title text);`);
  await pg.exec(await readFile(new URL('../supabase/migrations/0009_marketing_plans.sql',import.meta.url),'utf8'));
  await pg.exec(await readFile(new URL('../supabase/migrations/0086_atomic_plan_weekly_note.sql',import.meta.url),'utf8'));
});
beforeEach(async()=>{
  await pg.exec('truncate marketing_plans,businesses,auth.users,brand_kits,mara_conversations cascade');
  for(const id of [A,B]){
    await pg.query('insert into auth.users values ($1)',[id]);
    await pg.query(`insert into businesses values ($1,$1,'Asia/Dubai','Grow awareness','3x_week',array['Instagram'],'Bean & Co.','Fresh coffee and beans','Cafe',array['Neighbours'],array['Warm'],'assisted',null,'pro',array[]::text[])`,[id]);
    await pg.query("insert into mara_conversations(owner_user_id,title) values ($1,'Voom marketing workflow')",[id]);
  }
  db=client();writes=[];failRead=false;beforeUpdate=null;
  globalThis.__noteDb=db;globalThis.__noteUser=A;globalThis.__noteRuns=[];
  globalThis.__noteSlotDate=WEEK;
});
after(async()=>{await pg.close()});
const save=(note,previousNote='',owner=A,week=WEEK)=>notes.savePlanWeeklyNote(db,owner,{week,note,previousNote},NOW);
const read=(owner=A,now=NOW)=>notes.readPlanWeeklyNote(db,owner,now);

test('save before first Build persists per owner/week without content or credit writes',async()=>{
  await save(' Terrace opens Saturday. ');
  assert.equal((await read()).note,'Terrace opens Saturday.');
  assert.equal((await notes.readPlanWeeklyNote(client(),A,NOW)).note,'Terrace opens Saturday.','new session/client');
  assert.equal((await read(B)).note,'');
  await save('Beans on Sunday.','',B);
  assert.equal((await read()).note,'Terrace opens Saturday.');
  assert.equal((await read(B)).note,'Beans on Sunday.');
  assert.deepEqual([...new Set(writes)],['marketing_plans']);
  const plan=(await pg.query('select * from marketing_plans where owner_user_id=$1',[A])).rows[0];
  assert.deepEqual(plan.planned_posts,[]);assert.deepEqual(plan.planned_campaigns,[]);
  assert.equal(plan.source_summary.engine,'rolling_plan_v3');
});
test('editing and clearing only change source_summary and updated_at; unrelated metadata survives',async()=>{
  await save('Old note');
  await pg.query(`update marketing_plans set planned_posts='[{"id":"saved","version":7}]',source_summary=source_summary||'{"other":"keep"}' where owner_user_id=$1`,[A]);
  const before=(await pg.query('select * from marketing_plans where owner_user_id=$1',[A])).rows[0];
  await save('New note','Old note');await save(' \n ','New note');
  const after=(await pg.query('select * from marketing_plans where owner_user_id=$1',[A])).rows[0];
  for(const key of Object.keys(before).filter(key=>!['source_summary','updated_at'].includes(key)))assert.deepEqual(after[key],before[key],key);
  assert.equal((await read()).note,'');assert.equal(after.source_summary.other,'keep');
  assert.deepEqual([...new Set(writes)],['marketing_plans']);
});
test('server enforces 800 characters before writes and preserves whitespace-as-empty',async()=>{
  await save('  ');assert.equal(writes.length,0,'empty note needs no plan header');
  await save('a'.repeat(800));assert.equal((await read()).note.length,800);
  const count=writes.length;
  await assert.rejects(()=>save('a'.repeat(801),'a'.repeat(800)),/800/);
  assert.equal(writes.length,count);
  await save('\t  ','a'.repeat(800));assert.equal((await read()).note,'');
});
test('account timezone controls Monday rollover and the database refuses a stale or future business week',async()=>{
  await save('This week');
  const nextWeek=(await importApp('lib/voom/timezone.ts')).addDays(WEEK,7);
  const beforeRollover=new Date(`${nextWeek}T00:00:00+04:00`);
  beforeRollover.setMilliseconds(-1);
  const afterRollover=new Date(`${nextWeek}T00:00:00+04:00`);
  assert.equal((await read(A,beforeRollover)).note,'This week');
  assert.equal((await read(A,afterRollover)).note,'');
  await assert.rejects(()=>notes.savePlanWeeklyNote(db,A,{week:WEEK,note:'Late',previousNote:'This week'},afterRollover),/week changed/);
  await assert.rejects(()=>notes.savePlanWeeklyNote(db,A,{week:nextWeek,note:'Early',previousNote:''},afterRollover),/week changed/);
  assert.equal(pure.planNoteWeek('2027-01-01'),'2026-12-28');
});
test('stale tabs cannot overwrite; compare-and-swap preserves concurrent metadata',async()=>{
  await save('First');
  beforeUpdate=()=>pg.query(`update marketing_plans set source_summary=source_summary||'{"concurrent":true}' where owner_user_id=$1`,[A]);
  await save('Second','First');
  assert.equal((await pg.query('select source_summary from marketing_plans where owner_user_id=$1',[A])).rows[0].source_summary.concurrent,true);
  await assert.rejects(()=>save('Stale','First'),/another tab/);
  assert.equal((await read()).note,'Second');
  beforeUpdate=()=>pg.query(`update marketing_plans set source_summary=jsonb_set(source_summary,'{weeklyNotes,${WEEK}}','"Winner"') where owner_user_id=$1`,[A]);
  await assert.rejects(()=>save('Loser','Second'),/another tab/);
  assert.equal((await read()).note,'Winner');
});
test('failed reads fail closed instead of overwriting the saved note',async()=>{
  await save('Keep');failRead=true;const count=writes.length;
  await assert.rejects(read,/could not be read/);await assert.rejects(()=>save('Replace','Keep'),/could not be read/);
  assert.equal(writes.length,count);failRead=false;assert.equal((await read()).note,'Keep');
});
test('MARA gets the saved note once per new-content prompt; explicit onboarding context retains precedence',async()=>{
  await save('Terrace opens Saturday.');
  const prompts=[];
  const planningDeps={performanceContext:async()=>null,provider:{structured:async request=>{
    prompts.push(request.messages);return request.parse({concept:'Terrace coffee',caption:'Join us for fresh coffee.',visualBrief:'Our terrace'});
  }}};
  const run=extra=>workflow.runOwnerWorkflow(db,{ownerId:A,now:NOW,stage:'planning_only',trigger:'replenish',creatableDates:[],planningDeps,...extra});
  await run({});
  assert.equal(JSON.parse(prompts[0][1].content).weeklyNote,'Terrace opens Saturday.');
  assert.equal(JSON.stringify(prompts[0]).split('Terrace opens Saturday.').length-1,1);
  await run({weeklyNote:'Onboarding launch'});assert.equal(JSON.parse(prompts[1][1].content).weeklyNote,'Onboarding launch');
  await run({weeklyNote:'  '});assert.equal('weeklyNote' in JSON.parse(prompts[2][1].content),false);
  await run({now:new Date(`${(await importApp('lib/voom/timezone.ts')).addDays(WEEK,7)}T08:00:00Z`)});assert.equal('weeklyNote' in JSON.parse(prompts[3][1].content),false);
  globalThis.__noteSlotDate=(await importApp('lib/voom/timezone.ts')).addDays(WEEK,7);
  await run({});assert.equal('weeklyNote' in JSON.parse(prompts[4][1].content),false,'current-week offer must not leak into next-week slots in the rolling horizon');
  await assert.rejects(()=>run({weeklyNoteWeek:'2000-01-03'}),/week changed/);
  assert.equal(prompts.length,5);
  assert.equal(globalThis.__noteRuns[0].stage,'planning_only');
});
test('API rejects no session, mismatched account, invalid note; body ownership cannot cross tenants',async()=>{
  const request=(method='GET',body,owner=A)=>new Request('http://local/api/plan/weekly-note',{method,headers:{'X-VOOM-Owner':owner,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  globalThis.__noteUser=null;assert.equal((await route.GET(request())).status,401);
  globalThis.__noteUser=A;assert.equal((await route.GET(request('GET',null,B))).status,409);
  assert.equal((await route.PUT(request('PUT',{week:WEEK,note:'a'.repeat(801),previousNote:''}))).status,400);
  assert.equal(writes.length,0);
  const current=await (await route.GET(request())).json();
  const result=await route.PUT(request('PUT',{week:current.week,note:'Account A',previousNote:'',ownerId:B}));assert.equal(result.status,200);
  assert.equal((await (await route.GET(request())).json()).note,'Account A');
  globalThis.__noteUser=B;assert.equal((await (await route.GET(request('GET',null,B))).json()).note,'');
  const response=await route.GET(request('GET',null,B));assert.equal(response.headers.get('cache-control'),'no-store');
});
