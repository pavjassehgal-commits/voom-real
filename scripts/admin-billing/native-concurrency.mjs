/** Independent native sessions; refuses all existing or hosted database targets. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
for(const key of ['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','NODE_OPTIONS'])assert.ok(!process.env[key],`${key} forbidden; use env -i`);
const cluster=realpathSync(process.env.VOOM_ADMIN_PG_ROOT??'');
assert.match(cluster,/^\/private\/tmp\/voom-admin-pg\.[A-Za-z0-9]+$/);
assert.equal(statSync(cluster).uid,process.getuid());assert.equal(statSync(cluster).mode&0o077,0);
const socket=path.join(cluster,'socket');assert.ok(statSync(path.join(socket,'.s.PGSQL.55439')).isSocket());
assert.ok(path.isAbsolute(process.env.VOOM_ADMIN_PG_DRIVER??''));
const {Client}=createRequire(import.meta.url)(process.env.VOOM_ADMIN_PG_DRIVER);
const connect=async database=>{const c=new Client({host:socket,port:55439,user:'voom_admin',database,password:()=>{throw Error('No password/pgpass allowed')},ssl:false,connectionTimeoutMillis:4000,statement_timeout:15000,lock_timeout:10000,idle_in_transaction_session_timeout:20000});await c.connect();return c};
const migrations=fileURLToPath(new URL('../../supabase/migrations/',import.meta.url));
let admin,first,second,passed=0,pid1,pid2;
const result=p=>p.then(value=>({value}),error=>({error}));
const debit=async(c,owner,id=randomUUID(),credits=5)=>(await c.query("select public.reserve_media_credits($1,$2,'image',$3,'user_request') as value",[owner,id,credits])).rows[0].value;
const grant=async(c,owner,key=randomUUID(),plan=null,expected=null,credits=50)=>(await c.query("select to_jsonb(public.admin_change_user_billing($1,$2,'Native acceptance only','Isolated tester',$3::public.voom_admin_plan,$4::public.voom_admin_plan,$5)) as value",[key,owner+'@example.invalid',plan,expected,credits])).rows[0].value;
const balance=async owner=>(await admin.query('select public.media_credit_balance($1) as value',[owner])).rows[0].value;
const refund=async(c,owner,id)=>(await c.query('select public.refund_media_credits($1,$2) as value',[owner,id])).rows[0].value;
async function fixture(){const owner=randomUUID();await admin.query("insert into auth.users(id,email,created_at) values($1,$2,'2000-01-01')",[owner,owner+'@example.invalid']);await admin.query("insert into businesses(owner_user_id,plan,automation_level) values($1,'free','manual')",[owner]);return owner}
async function barrier(waiter=pid2,holder=pid1){const deadline=Date.now()+6000;while(Date.now()<deadline){if((await admin.query('select $2::int=any(pg_blocking_pids($1)) as blocked',[waiter,holder])).rows[0].blocked)return;await new Promise(resolve=>setTimeout(resolve,20))}throw Error('Required lock wait was not observed')}
async function run(name,fn){try{await fn();passed++;console.log(`PASS ${name}`)}finally{await Promise.allSettled([first.query('rollback'),second.query('rollback')])}}
try{
  const control=await connect('postgres');let database;
  try{
    const s=(await control.query("select inet_server_addr() as address,current_setting('data_directory') as data,current_setting('port') as port,current_setting('server_version') as version")).rows[0];
    assert.equal(s.address,null);assert.equal(realpathSync(s.data),path.join(cluster,'data'));assert.equal(s.port,'55439');
    const pid=readFileSync(path.join(cluster,'data/postmaster.pid'),'utf8').split('\n');assert.equal(pid[3],'55439');assert.equal(realpathSync(pid[4]),socket);
    assert.ok((await control.query('select datname from pg_database')).rows.every(row=>['postgres','template0','template1'].includes(row.datname)),'Fresh cluster required');
    database='voom_admin_'+randomUUID().replaceAll('-','');await control.query(`create database "${database}" template template0 encoding 'UTF8'`);
    console.log(`TARGET PostgreSQL ${s.version} ${socket}:55439/${database}`);
  }finally{await control.end()}
  admin=await connect(database);first=await connect(database);second=await connect(database);
  await admin.query(`create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
    create role supabase_auth_admin nologin;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
    grant usage on schema public,auth,storage to anon,authenticated,service_role;grant select on auth.users to service_role;`);
  const files=readdirSync(migrations).filter(file=>file.endsWith('.sql')).sort();assert.equal(files.at(-1),'0093_admin_plan_credit_grants.sql');
  for(const file of files)await admin.query(readFileSync(path.join(migrations,file),'utf8'));
  [pid1,pid2]=await Promise.all([first,second].map(async c=>(await c.query('select pg_backend_pid() as value')).rows[0].value));
  console.log('MIGRATION SHA256 '+createHash('sha256').update(readFileSync(path.join(migrations,files.at(-1)))).digest('hex'));
  await run('installation creates zero admin requests or gifts',async()=>{assert.equal((await admin.query('select count(*)::int n from voom_admin_billing_changes')).rows[0].n,0)});
  await run('duplicate RPC key waits and returns exactly one receipt and gift',async()=>{
    const o=await fixture(),key=randomUUID();await first.query('begin');const receipt=await grant(first,o,key);await second.query('begin');
    const p=result(grant(second,o,key));await barrier();await first.query('commit');assert.deepEqual((await p).value,receipt);await second.query('commit');assert.equal((await balance(o)).bonusRemaining,50);
  });
  await run('duplicate Table Editor insert waits and refuses a second grant',async()=>{
    const o=await fixture(),key=randomUUID();await first.query('begin');await grant(first,o,key);await second.query('begin');
    const p=result(second.query("insert into voom_admin_billing_changes(request_key,target_email,reason,operator_label,bonus_credits) values($1,$2,'Native acceptance only','Isolated tester',50)",[key,o+'@example.invalid']));await barrier();await first.query('commit');assert.match((await p).error.message,/already_applied/);await second.query('rollback');assert.equal((await balance(o)).bonusRemaining,50);
  });
  await run('uncommitted gift blocks reservation until funding commits',async()=>{
    const o=await fixture();await first.query('begin');await grant(first,o);await second.query('begin');const p=result(debit(second,o));await barrier();await first.query('commit');assert.equal((await p).value.ok,true);await second.query('commit');assert.equal((await balance(o)).bonusRemaining,45);
  });
  await run('plan change waits for reservation and preserves consumed gift',async()=>{
    const o=await fixture();await grant(admin,o);await first.query('begin');assert.equal((await debit(first,o)).ok,true);await second.query('begin');const p=result(grant(second,o,randomUUID(),'max','free',0));await barrier();await first.query('commit');assert.equal((await p).value.plan_after,'max');await second.query('commit');assert.equal((await balance(o)).bonusRemaining,45);
  });
  await run('stale competing plan requests reject without a partial gift',async()=>{
    const o=await fixture();await first.query('begin');await grant(first,o,randomUUID(),'pro','free',0);await second.query('begin');const p=result(grant(second,o,randomUUID(),'max','free',50));await barrier();await first.query('commit');assert.match((await p).error.message,/plan_changed/);await second.query('rollback');assert.equal((await balance(o)).plan,'pro');assert.equal((await balance(o)).bonusRemaining,0);
  });
  for(const giftFirst of [true,false])await run(`gift/refund race with ${giftFirst?'gift':'refund'} first retains all funding`,async()=>{
    const o=await fixture(),id=randomUUID();await grant(admin,o);await debit(admin,o,id,40);await first.query('begin');await (giftFirst?grant(first,o):refund(first,o,id));await second.query('begin');const p=result(giftFirst?refund(second,o,id):grant(second,o));await barrier();await first.query('commit');const done=await p;if(done.error)throw done.error;await second.query('commit');assert.equal((await balance(o)).bonusRemaining,100);assert.equal((await refund(admin,o,id)).refunded,false);
  });
  await run('simultaneous reservations cannot overspend gifted funds',async()=>{
    const o=await fixture();await grant(admin,o,randomUUID(),null,null,5);await first.query('begin');assert.equal((await debit(first,o)).ok,true);await second.query('begin');const p=result(debit(second,o));await barrier();await first.query('commit');assert.equal((await p).value.ok,false);await second.query('commit');assert.equal((await balance(o)).bonusRemaining,0);
  });
  await run('trusted service insert fills receipt; customer roles are denied',async()=>{
    const o=await fixture();await first.query('begin;set local role service_role');const receipt=await grant(first,o);assert.equal(receipt.target_user_id,o);assert.equal(receipt.credit_balance_after.bonusRemaining,50);await first.query('commit');
    for(const role of ['anon','authenticated']){await second.query('begin;set local role '+role);await assert.rejects(()=>grant(second,o),/permission denied/);await second.query('rollback')}
  });
  console.log(`RESULT ${passed}/10 independent-session admin billing checks PASS`);
}catch(error){console.error(error);process.exitCode=1}
finally{await Promise.allSettled([first,second,admin].filter(Boolean).map(c=>c.end()))}
