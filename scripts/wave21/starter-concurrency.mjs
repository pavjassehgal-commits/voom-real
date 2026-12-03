/** Independent native sessions; refuses all existing or hosted database targets. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
for(const key of ['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','NODE_OPTIONS'])assert.ok(!process.env[key],`${key} forbidden; use env -i`);
const cluster=realpathSync(process.env.VOOM_STARTER_PG_ROOT??'');
assert.match(cluster,/^\/private\/tmp\/voom-starter-pg\.[A-Za-z0-9]+$/);
assert.equal(statSync(cluster).uid,process.getuid());assert.equal(statSync(cluster).mode&0o077,0);
const socket=path.join(cluster,'socket');assert.ok(statSync(path.join(socket,'.s.PGSQL.55438')).isSocket());
assert.ok(path.isAbsolute(process.env.VOOM_STARTER_PG_DRIVER??''));
const {Client}=createRequire(import.meta.url)(process.env.VOOM_STARTER_PG_DRIVER);
const connect=async database=>{const c=new Client({host:socket,port:55438,user:'voom_starter',database,password:()=>{throw Error('No password/pgpass allowed')},ssl:false,connectionTimeoutMillis:4000,statement_timeout:15000,lock_timeout:10000,idle_in_transaction_session_timeout:20000});await c.connect();return c};
const migrations=fileURLToPath(new URL('../../supabase/migrations/',import.meta.url));
let admin,first,second,passed=0,pid1,pid2;
const result=p=>p.then(value=>({value}),error=>({error}));
const debit=async(c,owner,id=randomUUID())=>(await c.query("select public.reserve_media_credits($1,$2,'image',5,'user_request') as value",[owner,id])).rows[0].value;
const action=async(c,name,owner,id)=>(await c.query(`select public.${name}_media_credits($1,$2) as value`,[owner,id])).rows[0].value;
const state=async(owner)=>(await admin.query('select public.starter_credit_state($1) as value',[owner])).rows[0].value;
const insertAuth=(c,owner)=>c.query('insert into auth.users(id,created_at) values($1,clock_timestamp()) on conflict(id) do nothing',[owner]);
async function fixture(){const owner=randomUUID();await insertAuth(admin,owner);await admin.query('insert into businesses(owner_user_id) values($1)',[owner]);return owner}
async function barrier(waiter=pid2,holder=pid1){const deadline=Date.now()+6000;while(Date.now()<deadline){if((await admin.query('select $2::int=any(pg_blocking_pids($1)) as blocked',[waiter,holder])).rows[0].blocked)return;await new Promise(resolve=>setTimeout(resolve,20))}throw Error('Required lock wait was not observed')}
async function run(name,fn){try{await fn();passed++;console.log(`PASS ${name}`)}finally{await Promise.allSettled([first.query('rollback'),second.query('rollback')])}}
try{
  const control=await connect('postgres');let database;
  try{
    const s=(await control.query("select inet_server_addr() as address,current_setting('data_directory') as data,current_setting('port') as port,current_setting('server_version') as version")).rows[0];
    assert.equal(s.address,null);assert.equal(realpathSync(s.data),path.join(cluster,'data'));assert.equal(s.port,'55438');
    const pid=readFileSync(path.join(cluster,'data/postmaster.pid'),'utf8').split('\n');assert.equal(pid[3],'55438');assert.equal(realpathSync(pid[4]),socket);
    assert.ok((await control.query('select datname from pg_database')).rows.every(row=>['postgres','template0','template1'].includes(row.datname)),'Fresh cluster required');
    database='voom_starter_'+randomUUID().replaceAll('-','');await control.query(`create database "${database}" template template0 encoding 'UTF8'`);
    console.log(`TARGET PostgreSQL ${s.version} ${socket}:55438/${database}`);
  }finally{await control.end()}
  admin=await connect(database);first=await connect(database);second=await connect(database);
  await admin.query(`create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
    create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
    grant usage on schema public,auth,storage to anon,authenticated,service_role;grant select on auth.users to service_role;`);
  const files=readdirSync(migrations).filter(file=>file.endsWith('.sql')).sort();assert.equal(files.at(-1),'0087_new_account_starter_images.sql');
  for(const file of files.filter(file=>file<'0087'))await admin.query(readFileSync(path.join(migrations,file),'utf8'));
  [pid1,pid2]=await Promise.all([first,second].map(async c=>(await c.query('select pg_backend_pid() as value')).rows[0].value));
  const migration=readFileSync(path.join(migrations,files.at(-1)),'utf8');
  await run('rollout waits for in-flight account insertion, excludes it and never backfills',async()=>{
    const old=randomUUID();await first.query('begin');await insertAuth(first,old);
    const applying=result(second.query(migration));await barrier();await first.query('commit');
    const complete=await applying;if(complete.error)throw complete.error;
    assert.equal((await state(old)).eligible,false);
    const fresh=await fixture();assert.equal((await state(fresh)).remaining,15);
  });
  console.log('MIGRATION SHA256 '+createHash('sha256').update(migration).digest('hex'));
  await run('concurrent creation of the same account issues exactly one receipt',async()=>{
    const owner=randomUUID();await first.query('begin');await insertAuth(first,owner);await second.query('begin');
    const pending=result(insertAuth(second,owner));await barrier();await first.query('commit');
    const done=await pending;if(done.error)throw done.error;await second.query('commit');
    assert.equal((await state(owner)).remaining,15);
    assert.equal((await admin.query('select count(*)::int as count from voom_credit_ledger where owner_user_id=$1',[owner])).rows[0].count,1);
  });
  await run('rolled-back account/grant creation permits one clean retry',async()=>{
    const owner=randomUUID();await first.query('begin');await insertAuth(first,owner);await second.query('begin');
    const pending=result(insertAuth(second,owner));await barrier();await first.query('rollback');
    const done=await pending;if(done.error)throw done.error;await second.query('commit');assert.equal((await state(owner)).remaining,15);
  });
  await run('simultaneous image reservations cannot overspend 15',async()=>{
    const owner=await fixture();await first.query('begin');assert.equal((await debit(first,owner)).ok,true);
    await second.query('begin');const pending=result(debit(second,owner));await barrier();await first.query('commit');
    assert.equal((await pending).value.ok,true);await second.query('commit');
    const last=await Promise.all([debit(first,owner),debit(second,owner)]);assert.equal(last.filter(value=>value.ok).length,1);assert.equal((await state(owner)).remaining,0);
  });
  await run('same-generation reservation retry consumes only five',async()=>{
    const owner=await fixture(),id=randomUUID();await first.query('begin');await debit(first,owner,id);await second.query('begin');
    const pending=result(debit(second,owner,id));await barrier();await first.query('commit');assert.equal((await pending).value.already,true);await second.query('commit');assert.equal((await state(owner)).remaining,10);
  });
  await run('settlement winning a refund race never restores a successful picture',async()=>{
    const owner=await fixture(),id=randomUUID();await debit(admin,owner,id);await first.query('begin');await action(first,'settle',owner,id);await second.query('begin');
    const pending=result(action(second,'refund',owner,id));await barrier();await first.query('commit');assert.equal((await pending).value.refunded,false);await second.query('commit');assert.equal((await state(owner)).remaining,10);
  });
  await run('refund winning settlement/cancellation races restores at most five',async()=>{
    const owner=await fixture(),id=randomUUID();await debit(admin,owner,id);await first.query('begin');await action(first,'refund',owner,id);await second.query('begin');
    const pending=result(action(second,'settle',owner,id));await barrier();await first.query('commit');assert.equal((await pending).value.settled,false);await second.query('commit');
    assert.equal((await action(admin,'refund',owner,id)).refunded,false);assert.equal((await state(owner)).remaining,15);
  });
  console.log(`RESULT ${passed}/7 independent-session starter checks PASS`);
}catch(error){console.error(error);process.exitCode=1}
finally{await Promise.allSettled([first,second,admin].filter(Boolean).map(c=>c.end()))}
