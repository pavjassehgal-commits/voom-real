/** Offline evidence for the migration proposal, not validation of a completed fix.
 * Real Supabase/PostgREST client serialization; fetch is intercepted, no HTTP.
 * PGlite demonstrates why updated_at alone is not a strict replacement version.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createClient} from '@supabase/supabase-js';
import {PGlite} from '@electric-sql/pglite';
import {importApp} from './helpers/rendered-surface.mjs';
const {savePlanWeeklyNote}=await importApp('lib/voom/workflow/weekly-note-service.ts');
const {addDays}=await importApp('lib/voom/timezone.ts');
const OWNER='77777777-7777-4777-8777-777777777777';
const PLAN='11111111-1111-4111-8111-111111111111';
const WEEK='2026-11-30';
const reply=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
const client=fetch=>createClient('https://weekly-note-audit.invalid','test-only-key',{
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch},
});

test('candidate PATCH puts full history in its URL and keeps every old week',async t=>{
  const results=[];
  for(const weeks of [2,52,520]){
    const weeklyNotes=Object.fromEntries(Array.from({length:weeks},(_,index)=>[addDays(WEEK,-7*index),'x'.repeat(800)]));
    const summary={engine:'rolling_plan_v3',unrelated:{keep:'metadata'},weeklyNotes};
    let patch;
    const db=client(async(input,options)=>{
      const url=new URL(String(input));
      if(options.method==='GET'&&url.pathname==='/rest/v1/businesses')return reply([{id:OWNER,timezone:'Asia/Dubai',main_goal:'Awareness',content_frequency:'3x_week',preferred_channels:['Instagram']}]);
      if(options.method==='GET'&&url.pathname==='/rest/v1/marketing_plans')return reply([{id:PLAN,source_summary:summary}]);
      if(options.method==='PATCH'&&url.pathname==='/rest/v1/marketing_plans'){
        patch={url,body:JSON.parse(options.body)};return reply([{id:PLAN}]);
      }
      throw Error('Unexpected request in offline audit');
    });
    await savePlanWeeklyNote(db,OWNER,{week:WEEK,note:'Updated note',previousNote:'x'.repeat(800)},new Date('2026-12-03T08:00:00Z'));
    assert.equal(patch.url.searchParams.get('source_summary'),'eq.'+JSON.stringify(summary));
    assert.equal(Object.keys(patch.body.source_summary.weeklyNotes).length,weeks);
    assert.deepEqual(patch.body.source_summary.unrelated,{keep:'metadata'});
    results.push({weeks,urlBytes:Buffer.byteLength(patch.url.href),bodyBytes:Buffer.byteLength(JSON.stringify(patch.body))});
  }
  assert.ok(results[2].urlBytes>results[0].urlBytes*100);
  t.diagnostic(JSON.stringify(results));
});

test('proposed RPC serializes notes in a bounded POST body, without a JSON filter',async t=>{
  let request;
  const db=client(async(input,options)=>{
    request={url:new URL(String(input)),method:options.method,body:JSON.parse(options.body)};
    return reply({state:'saved'});
  });
  await db.rpc('save_plan_weekly_note',{
    p_owner_user_id:OWNER,p_plan_id:PLAN,p_week:WEEK,p_note:'x'.repeat(800),p_previous_note:'y'.repeat(800),
  });
  assert.equal(request.method,'POST');
  assert.equal(request.url.pathname,'/rest/v1/rpc/save_plan_weekly_note');
  assert.equal(request.url.search,'');
  assert.deepEqual(Object.keys(request.body).sort(),['p_note','p_owner_user_id','p_plan_id','p_previous_note','p_week']);
  assert.equal('source_summary' in request.body,false);
  t.diagnostic(JSON.stringify({urlBytes:Buffer.byteLength(request.url.href),bodyBytes:Buffer.byteLength(JSON.stringify(request.body))}));
});

test('existing timestamp trigger can leave a stale updated_at token valid after another write',async()=>{
  const db=new PGlite();
  try{
    const migration=await readFile(new URL('../supabase/migrations/0001_profiles_and_businesses.sql',import.meta.url),'utf8');
    const trigger=migration.match(/create or replace function public\.set_updated_at\(\)[\s\S]*?\$\$;/)?.[0];
    assert.ok(trigger);
    await db.exec(trigger);
    await db.exec(`create table audit_plan(id int primary key,source_summary jsonb,updated_at timestamptz default now());
      create trigger stamp before update on audit_plan for each row execute function public.set_updated_at();`);
    // now() is the transaction start time. This legal write sequence proves
    // the timestamp is not a unique change token, without assuming collisions.
    await db.exec(`begin;insert into audit_plan values(1,'{"weeklyNotes":{},"unrelated":"original"}',now());
      create temporary table stale_snapshot as select * from audit_plan;
      update audit_plan set source_summary=source_summary||'{"unrelated":"concurrent"}';`);
    const result=await db.query(`update audit_plan as current set source_summary=stale.source_summary||'{"weeklyNotes":{"2026-11-30":"new note"}}'
      from stale_snapshot as stale where current.id=stale.id and current.updated_at=stale.updated_at returning current.source_summary`);
    assert.equal(result.rows.length,1,'stale timestamp still matched');
    assert.equal(result.rows[0].source_summary.unrelated,'original','concurrent metadata would be lost');
    await db.exec('rollback');
  }finally{await db.close()}
});
