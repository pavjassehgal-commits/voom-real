/** Native independent sessions. Fails closed unless target is a fresh local cluster. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkPostgrest} from './weekly-note-postgrest.mjs';
import {weeklyFixture} from '../../tests/helpers/weekly-approval-fixture.mjs';
for(const key of ['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','NODE_OPTIONS'])assert.ok(!process.env[key],`${key} forbidden; use env -i`);
const cluster=realpathSync(process.env.VOOM_NOTE_PG_ROOT??'');
assert.match(cluster,/^\/private\/tmp\/voom-weekly-note-pg\.[A-Za-z0-9]+$/);
assert.equal(statSync(cluster).uid,process.getuid());assert.equal(statSync(cluster).mode&0o077,0);
const socket=path.join(cluster,'socket');assert.ok(statSync(path.join(socket,'.s.PGSQL.55436')).isSocket());
assert.ok(path.isAbsolute(process.env.VOOM_NOTE_PG_DRIVER??''));
const {Client}=createRequire(import.meta.url)(process.env.VOOM_NOTE_PG_DRIVER);
const connect=async database=>{const c=new Client({host:socket,port:55436,user:'voom_weekly_note',database,
  password:()=>{throw Error('No password/pgpass allowed')},ssl:false,connectionTimeoutMillis:4000,
  statement_timeout:15000,lock_timeout:10000,idle_in_transaction_session_timeout:20000});await c.connect();return c};
const migrations=fileURLToPath(new URL('../../supabase/migrations/',import.meta.url));
const call=async(c,f,note,previous='')=>(await c.query('select public.save_plan_weekly_note($1,$2,$3,$4,$5) as value',[f.owner,f.plan,f.week,note,previous])).rows[0].value;
let admin,first,second,passed=0;
const result=p=>p.then(value=>({value}),error=>({error}));
const begin=async c=>{await c.query('begin');await c.query('set local role service_role')};
async function barrier(waiter,holder){
  const end=Date.now()+6000;
  while(Date.now()<end){if((await admin.query('select $2::int=any(pg_blocking_pids($1)) as blocked',[waiter,holder])).rows[0].blocked)return;await new Promise(resolve=>setTimeout(resolve,20))}
  throw Error('Required independent-session lock wait not observed');
}
async function fixture(){
  const f=await weeklyFixture(admin);
  f.plan=(await admin.query('select source_plan_id from mara_drafts where id=$1',[f.id])).rows[0].source_plan_id;
  f.week=(await admin.query("select date_trunc('week',clock_timestamp() at time zone 'Asia/Dubai')::date::text as value")).rows[0].value;
  return f;
}
async function run(name,fn){try{await fn();passed++;console.log(`PASS ${name}`)}finally{await Promise.allSettled([first.query('rollback'),second.query('rollback')])}}
try{
  const control=await connect('postgres');let database;
  try{
    const server=(await control.query("select inet_server_addr() as address,current_setting('data_directory') as data,current_setting('port') as port,current_setting('server_version') as version")).rows[0];
    assert.equal(server.address,null);assert.equal(realpathSync(server.data),path.join(cluster,'data'));assert.equal(server.port,'55436');
    const pid=readFileSync(path.join(cluster,'data/postmaster.pid'),'utf8').split('\n');assert.equal(pid[3],'55436');assert.equal(realpathSync(pid[4]),socket);
    assert.ok((await control.query('select datname from pg_database')).rows.every(row=>['postgres','template0','template1'].includes(row.datname)),'Fresh cluster required');
    database='voom_weekly_note_'+randomUUID().replaceAll('-','');await control.query(`create database "${database}" template template0 encoding 'UTF8'`);
    console.log(`TARGET PostgreSQL ${server.version} ${socket}:55436/${database}`);
  }finally{await control.end()}
  admin=await connect(database);first=await connect(database);second=await connect(database);
  await admin.query(`create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
    create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
    grant usage on schema public,auth,storage to anon,authenticated,service_role;grant select on auth.users to service_role;`);
  const files=readdirSync(migrations).filter(name=>name.endsWith('.sql')).sort();assert.equal(files.at(-1),'0086_atomic_plan_weekly_note.sql');
  for(const file of files)await admin.query(readFileSync(path.join(migrations,file),'utf8'));
  await admin.query('grant select,update on public.businesses to service_role'); // existing Supabase base grant
  console.log('MIGRATION SHA256 '+createHash('sha256').update(readFileSync(path.join(migrations,files.at(-1)))).digest('hex'));
  const [pid1,pid2]=await Promise.all([first,second].map(async c=>(await c.query('select pg_backend_pid() as pid')).rows[0].pid));
  await run('different stale saves serialize: one winner, one conflict',async()=>{
    const f=await fixture();await begin(first);assert.equal((await call(first,f,'First')).state,'saved');
    await begin(second);const pending=result(call(second,f,'Second'));await barrier(pid2,pid1);
    await first.query('commit');assert.equal((await pending).value.state,'conflict');await second.query('commit');
  });
  await run('same-note concurrent retry is idempotent',async()=>{
    const f=await fixture();await begin(first);await call(first,f,'Same');await begin(second);
    const pending=result(call(second,f,'Same'));await barrier(pid2,pid1);await first.query('commit');
    assert.equal((await pending).value.state,'saved');await second.query('commit');
  });
  await run('unrelated committed metadata survives a note writer waiting on the Plan lock',async()=>{
    const f=await fixture();await begin(first);
    await first.query("update marketing_plans set source_summary=source_summary||'{\"concurrent\":true}' where id=$1",[f.plan]);
    await begin(second);const pending=result(call(second,f,'Note'));await barrier(pid2,pid1);await first.query('commit');
    assert.equal((await pending).value.state,'saved');await second.query('commit');
    assert.equal((await admin.query('select source_summary from marketing_plans where id=$1',[f.plan])).rows[0].source_summary.concurrent,true);
  });
  await run('rolled-back note does not leak; waiting save succeeds from unchanged base',async()=>{
    const f=await fixture();await begin(first);await call(first,f,'Rolled back');await begin(second);
    const pending=result(call(second,f,'Committed'));await barrier(pid2,pid1);await first.query('rollback');
    assert.equal((await pending).value.state,'saved');await second.query('commit');
    assert.equal((await admin.query('select source_summary from marketing_plans where id=$1',[f.plan])).rows[0].source_summary.weeklyNotes[f.week],'Committed');
  });
  await run('wrong owner cannot lock or mutate another active Plan',async()=>{
    const f=await fixture(),other=await fixture();await begin(first);await call(first,f,'Held');await begin(second);
    assert.deepEqual(await call(second,{...f,owner:other.owner},'Foreign'),{state:'not_found'});
    await second.query('commit');await first.query('rollback');
  });
  console.log(`RESULT ${passed}/5 independent-session checks PASS`);
  if(process.env.VOOM_NOTE_POSTGREST_BIN){await checkPostgrest({admin,fixture,cluster,database,socket,binary:process.env.VOOM_NOTE_POSTGREST_BIN})}
  else console.log('HTTP NOT RUN: pass a local PostgREST binary as the optional fourth shell argument.');
}catch(error){console.error(error);process.exitCode=1}
finally{await Promise.allSettled([first,second,admin].filter(Boolean).map(c=>c.end()))}
