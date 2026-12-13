import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {weeklyFixture,approve,queue,cancel} from './helpers/weekly-approval-fixture.mjs';
let h,db,a,b,planA,planB,week,previousWeek;
const signature='public.save_plan_weekly_note(uuid,uuid,date,text,text)';
const sqlCall='select public.save_plan_weekly_note($1,$2,$3,$4,$5) as value';
const call=async(note,previous='',owner=a.owner,plan=planA,date=week)=>
  (await db.query(sqlCall,[owner,plan,date,note,previous])).rows[0].value;
const summary=async()=> (await db.query('select source_summary from public.marketing_plans where id=$1',[planA])).rows[0].source_summary;
const setSummary=value=>db.query('update public.marketing_plans set source_summary=$2::jsonb where id=$1',[planA,JSON.stringify(value)]);
async function publicRows(){
  const tables=(await db.query("select tablename from pg_tables where schemaname='public' order by tablename")).rows;
  const result={};
  for(const {tablename} of tables){
    assert.match(tablename,/^[a-z0-9_]+$/);
    result[tablename]=(await db.query(`select to_jsonb(t) as value from public."${tablename}" t order by to_jsonb(t)::text`)).rows.map(row=>{
      if(tablename==='marketing_plans'&&row.value.id===planA){const value={...row.value};delete value.source_summary;delete value.updated_at;return value}
      return row.value;
    });
  }
  return result;
}
before(async()=>{
  h=await createSupabaseLite({stopBefore:'0086'});db=h.db;
  const beforeFunctions=(await db.query("select oid::regprocedure::text as name,pg_get_functiondef(oid) as definition from pg_proc where pronamespace='public'::regnamespace order by oid::regprocedure::text")).rows;
  await h.applyPending('0087');
  const afterFunctions=(await db.query("select oid::regprocedure::text as name,pg_get_functiondef(oid) as definition from pg_proc where pronamespace='public'::regnamespace and proname<>'save_plan_weekly_note' order by oid::regprocedure::text")).rows;
  assert.deepEqual(afterFunctions,beforeFunctions,'0086 must not replace any existing function, including 0085');
  await h.applyPending();
  // Supabase's pre-existing service grants are mirrored by the local scaffold.
  await db.exec('grant usage on schema public to anon,authenticated,service_role; grant select,update on public.businesses to service_role;');
  a=await weeklyFixture(db);b=await weeklyFixture(db);
  planA=(await db.query('select source_plan_id from public.mara_drafts where id=$1',[a.id])).rows[0].source_plan_id;
  planB=(await db.query('select source_plan_id from public.mara_drafts where id=$1',[b.id])).rows[0].source_plan_id;
  ({week,previous_week:previousWeek}=(await db.query("select date_trunc('week',clock_timestamp() at time zone 'Asia/Dubai')::date::text as week,(date_trunc('week',clock_timestamp() at time zone 'Asia/Dubai')::date-7)::text as previous_week")).rows[0]);
});
after(async()=>{await db.close()});

test('one new invoker function, service-only execute and real role enforcement',async()=>{
  const flags=(await db.query("select prosecdef,proconfig from pg_proc where oid=$1::regprocedure",[signature])).rows[0];
  assert.equal(flags.prosecdef,false);assert.deepEqual(flags.proconfig,['search_path=pg_catalog, public']);
  for(const role of ['anon','authenticated']){
    assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') as allowed',[role,signature])).rows[0].allowed,false);
    await db.exec(`set role ${role}`);
    try{await assert.rejects(()=>call('forbidden'),error=>error.code==='42501')}finally{await db.exec('reset role')}
  }
  assert.equal((await db.query("select count(*)::int as count from pg_proc, lateral aclexplode(proacl) acl where oid=$1::regprocedure and acl.grantee=0",[signature])).rows[0].count,0);
  await db.exec('set role service_role');
  try{assert.equal((await call('Service save')).state,'saved')}finally{await db.exec('reset role')}
});

test('foreign owner, foreign Plan and wrong business linkage cannot write or disclose notes',async()=>{
  const before=await summary();
  assert.deepEqual(await call('foreign','',a.owner,planB),{state:'not_found'});
  assert.deepEqual(await call('foreign','',b.owner,planA),{state:'not_found'});
  assert.deepEqual(await call('missing','',a.owner,'00000000-0000-4000-8000-000000000000'),{state:'not_found'});
  await db.query('update public.marketing_plans set business_id=(select id from businesses where owner_user_id=$2) where id=$1',[planA,b.owner]);
  assert.deepEqual(await call('wrong business'),{state:'not_found'});
  await db.query('update public.marketing_plans set business_id=(select id from businesses where owner_user_id=$2) where id=$1',[planA,a.owner]);
  assert.deepEqual(await summary(),before);
});

test('520 historical weeks prune to current/previous even on idempotent save; repeated saves stay bounded',async()=>{
  const legacy=(await db.query("select jsonb_object_agg(to_char($1::date-7*i,'YYYY-MM-DD'),repeat('x',800)) as value from generate_series(0,519) i",[week])).rows[0].value;
  await setSummary({engine:'rolling_plan_v3',unrelated:{nested:['keep']},weeklyNotes:legacy});
  assert.equal((await call('x'.repeat(800),'older')).state,'saved');
  assert.deepEqual(Object.keys((await summary()).weeklyNotes).sort(),[week,previousWeek].sort());
  assert.equal((await summary()).weeklyNotes[previousWeek],'x'.repeat(800));
  let prior='x'.repeat(800);
  for(let index=0;index<30;index++){
    const note=`Edit ${index}`;
    assert.equal((await call(note,prior)).state,'saved');prior=note;
    const value=await summary();assert.equal(Object.keys(value.weeklyNotes).length,2);assert.deepEqual(value.unrelated,{nested:['keep']});
  }
});

test('competing stale snapshots have one winner, same-note retries succeed, clearing stays empty',async()=>{
  await setSummary({weeklyNotes:{[week]:'Base',[previousWeek]:'Previous'},keep:'metadata'});
  // PGlite serializes these transactions. Native independent-session lock
  // waits are intentionally covered by the separate prepared native runner.
  const outcomes=await Promise.all([call('First','Base'),call('Second','Base')]);
  assert.deepEqual(outcomes.map(value=>value.state).sort(),['conflict','saved']);
  const winner=(await summary()).weeklyNotes[week];
  assert.equal((await call(winner,'Base')).state,'saved');
  assert.equal((await call(' \n\t\u00a0\ufeff',winner)).state,'saved');
  assert.equal((await summary()).weeklyNotes[week],'');
  assert.equal((await summary()).weeklyNotes[previousWeek],'Previous');
});

test('database validates UTF-16 limits and refuses stale/future week, null and corrupt retained state',async()=>{
  await setSummary({weeklyNotes:{}});
  assert.equal((await call('😀'.repeat(400))).state,'saved');
  for(const note of ['a'.repeat(801),'😀'.repeat(401),null])assert.equal((await call(note,'😀'.repeat(400))).state,'invalid_note');
  assert.equal((await call('next','',a.owner,planA,previousWeek)).state,'week_changed');
  const future=(await db.query('select ($1::date+7)::text as value',[week])).rows[0].value;
  assert.equal((await call('next','',a.owner,planA,future)).state,'week_changed');
  for(const bad of [null,[],{[week]:null},{[previousWeek]:42},{[week]:'😀'.repeat(401)}]){
    await setSummary({weeklyNotes:bad,keep:true});const before=await summary();
    assert.equal((await call('new')).state,'invalid_state');assert.deepEqual(await summary(),before);
  }
});

test('timezone fallback matches the application; superseded plans and missing accounts fail closed',async()=>{
  for(const zone of [null,'Not/A_Zone','  Asia/Dubai  ','\nAsia/Dubai\n']){
    await db.query('update businesses set timezone=$2 where owner_user_id=$1',[a.owner,zone]);
    await setSummary({weeklyNotes:{}});assert.equal((await call('Timezone')).state,'saved');
  }
  await db.query("update businesses set timezone='Asia/Dubai' where owner_user_id=$1",[a.owner]);
  await db.query("update marketing_plans set status='superseded' where id=$1",[planA]);
  assert.equal((await call('No')).state,'not_found');
  await db.query("update marketing_plans set status='active' where id=$1",[planA]);
  assert.equal((await call('No','','00000000-0000-4000-8000-000000000000')).state,'not_found');
});

test('SQL failure and explicit transaction rollback retain the old note and unpruned history',async()=>{
  const old={weeklyNotes:{[week]:'Before',[previousWeek]:'Previous','2000-01-03':'Old'},keep:{yes:true}};
  await setSummary(old);
  await db.exec("create function public.weekly_note_test_fail() returns trigger language plpgsql as $$begin raise exception 'injected_weekly_note_failure';end$$; create trigger weekly_note_test_fail before update on marketing_plans for each row execute function weekly_note_test_fail();");
  try{await assert.rejects(()=>call('After','Before'),/injected_weekly_note_failure/)}finally{await db.exec('drop trigger weekly_note_test_fail on marketing_plans;drop function weekly_note_test_fail()')}
  assert.deepEqual(await summary(),old);
  await db.exec('begin');assert.equal((await call('After','Before')).state,'saved');await db.exec('rollback');
  assert.deepEqual(await summary(),old);
  assert.equal((await call('After','Before')).state,'saved');
});

test('real existing drafts, approval versions/revocations, media, credits and queues remain byte-for-byte unchanged',async()=>{
  await approve(db,a);await queue(db,a);await cancel(db,a);
  const before=await publicRows();await setSummary({weeklyNotes:{}});
  assert.equal((await call('Isolated weekly note')).state,'saved');
  assert.equal((await call('Edited','Isolated weekly note')).state,'saved');
  assert.equal((await call('','Edited')).state,'saved');
  assert.deepEqual(await publicRows(),before);
});
