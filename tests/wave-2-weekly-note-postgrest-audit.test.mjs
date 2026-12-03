/** Real Supabase SDK request serialization, intercepted transport (no HTTP).
 * Actual database behavior is covered by wave-2-weekly-note-sql.test.mjs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {createClient} from '@supabase/supabase-js';
import {importApp} from './helpers/rendered-surface.mjs';
const {savePlanWeeklyNote}=await importApp('lib/voom/workflow/weekly-note-service.ts');
const {addDays,localDate}=await importApp('lib/voom/timezone.ts');
const {planNoteWeek}=await importApp('lib/voom/workflow/weekly-note.ts');
const OWNER='77777777-7777-4777-8777-777777777777';
const PLAN='11111111-1111-4111-8111-111111111111';
const NOW=new Date(),WEEK=planNoteWeek(localDate(NOW,'Asia/Dubai'));
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const client=fetch=>createClient('https://weekly-note-audit.invalid','test-only-key',{
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch},
});
function transport(summary,response={state:'saved',ownerId:OWNER,week:WEEK,note:'Updated note'},status=200){
  const calls=[];
  const db=client(async(input,options)=>{
    const url=new URL(String(input));calls.push({url,method:options.method,body:options.body?JSON.parse(options.body):undefined});
    if(options.method==='GET'&&url.pathname==='/rest/v1/businesses')return reply([{id:OWNER,timezone:'Asia/Dubai',main_goal:'Awareness',content_frequency:'3x_week',preferred_channels:['Instagram']}]);
    if(options.method==='GET'&&url.pathname==='/rest/v1/marketing_plans')return reply([{id:PLAN,source_summary:summary}]);
    if(options.method==='POST'&&url.pathname==='/rest/v1/rpc/save_plan_weekly_note')return reply(response,status);
    throw Error('Unexpected request in isolated transport test');
  });
  return {db,calls};
}
const save=db=>savePlanWeeklyNote(db,OWNER,{week:WEEK,note:'Updated note',previousNote:'x'.repeat(800)},NOW);

test('actual save uses bounded POST RPC with 2/52/520 weeks and unrelated large metadata',async t=>{
  const measurements=[];
  for(const weeks of [2,52,520]){
    const weeklyNotes=Object.fromEntries(Array.from({length:weeks},(_,index)=>[addDays(WEEK,-7*index),'x'.repeat(800)]));
    const {db,calls}=transport({engine:'rolling_plan_v3',unrelated:'keep'.repeat(10000),weeklyNotes});
    const saved=await save(db);assert.equal(saved.note,'Updated note');
    assert.equal(calls.length,3);assert.equal(calls.filter(call=>call.method==='PATCH').length,0);
    const rpc=calls.at(-1);
    assert.equal(rpc.method,'POST');assert.equal(rpc.url.pathname,'/rest/v1/rpc/save_plan_weekly_note');assert.equal(rpc.url.search,'');
    assert.deepEqual(rpc.body,{p_owner_user_id:OWNER,p_plan_id:PLAN,p_week:WEEK,p_note:'Updated note',p_previous_note:'x'.repeat(800)});
    assert.ok(calls.every(call=>!call.url.searchParams.has('source_summary')));
    measurements.push({weeks,urlBytes:Buffer.byteLength(rpc.url.href),bodyBytes:Buffer.byteLength(JSON.stringify(rpc.body))});
  }
  assert.equal(new Set(measurements.map(value=>value.urlBytes)).size,1);
  assert.equal(new Set(measurements.map(value=>value.bodyBytes)).size,1);
  t.diagnostic(JSON.stringify(measurements));
});

test('missing function, SQL failure, conflict, wrong week and malformed RPC results fail closed without PATCH fallback',async()=>{
  const scenarios=[
    [{code:'PGRST202',message:'Function not available'},404,/could not be saved/],
    [{code:'P0001',message:'Injected SQL failure'},400,/could not be saved/],
    [{state:'conflict'},200,/another tab/],
    [{state:'week_changed'},200,/week changed/],
    [{state:'not_found'},200,/Plan changed/],
    [{state:'invalid_state'},200,/Plan changed/],
    [{state:'invalid_note'},200,/800/],
    [{state:'saved',ownerId:'other',week:WEEK,note:'Updated note'},200,/Plan changed/],
    [{state:'saved',ownerId:OWNER,week:WEEK,note:'Wrong text'},200,/Plan changed/],
    [null,200,/Plan changed/],
  ];
  for(const [body,status,message] of scenarios){
    const {db,calls}=transport({weeklyNotes:{}},body,status);
    await assert.rejects(()=>save(db),message);
    assert.equal(calls.length,3);assert.equal(calls.some(call=>call.method==='PATCH'),false);
  }
});
