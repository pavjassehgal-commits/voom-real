/** Explicit local-only runner; never loads dotenv, hosted URLs or provider services. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,realpathSync,statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {weeklyFixture,draft,review,approve,weeklyApprove,queue,cancel} from '../../tests/helpers/weekly-approval-fixture.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const candidate='41543aa9bf16ff4aa40279a4b2d4fd6b2ea9329f';
const cluster=realpathSync(process.env.VOOM_SLICE6_PG_ROOT??'');
assert.match(cluster,/^\/private\/tmp\/voom-wave1-slice6-pg\.[A-Za-z0-9]+$/);
assert.equal(statSync(cluster).uid,process.getuid());assert.equal(statSync(cluster).mode&0o077,0);
const socket=path.join(cluster,'socket');assert.ok(statSync(path.join(socket,'.s.PGSQL.55435')).isSocket());
for(const key of ['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGPASSFILE','PGSERVICE','PGSERVICEFILE','PGOPTIONS','NODE_OPTIONS'])assert.ok(!process.env[key],`${key} must be unset; use env -i`);
assert.ok(path.isAbsolute(process.env.VOOM_SLICE6_PG_DRIVER??''));
const {Client}=createRequire(import.meta.url)(process.env.VOOM_SLICE6_PG_DRIVER);
const connect=async database=>{const client=new Client({host:socket,port:55435,database,user:'voom_slice6',password:()=>{throw Error('Password auth forbidden');},ssl:false,connectionTimeoutMillis:4000,statement_timeout:15000,lock_timeout:10000,idle_in_transaction_session_timeout:20000});await client.connect();return client;};
const bootstrap=`create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create schema storage;create table storage.buckets(id text primary key,name text,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
grant usage on schema public,auth,storage to anon,authenticated,service_role;grant select on auth.users to service_role;`;
const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:root,encoding:'utf8',env:{PATH:'/usr/bin:/bin',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
let admin,first,second,passed=0;
async function begin(c){await c.query('begin');await c.query('set local role service_role');}
const outcome=p=>p.then(value=>({value}),error=>({error}));
async function barrier(waiter,holder){
 const deadline=Date.now()+6000;
 while(Date.now()<deadline){if((await admin.query('select $2::int=any(pg_blocking_pids($1)) blocked',[waiter,holder])).rows[0].blocked)return;await new Promise(resolve=>setTimeout(resolve,20));}
 throw Error('Required lock wait was not observed');
}
async function run(name,fn){try{await fn();passed++;console.log(`PASS ${name}`);}finally{await Promise.allSettled([first.query('rollback'),second.query('rollback')]);}}
try{
 const control=await connect('postgres');let database;
 try{
  const s=(await control.query("select inet_server_addr() address,current_setting('data_directory') data,current_setting('port') port,current_setting('server_version') version")).rows[0];
  assert.equal(s.address,null);assert.equal(realpathSync(s.data),path.join(cluster,'data'));assert.equal(s.port,'55435');
  const pid=readFileSync(path.join(cluster,'data/postmaster.pid'),'utf8').split('\n');assert.equal(pid[3],'55435');assert.equal(realpathSync(pid[4]),socket);
  assert.ok((await control.query('select datname from pg_database')).rows.every(r=>['postgres','template0','template1'].includes(r.datname)),'Use a FRESH dedicated cluster');
  database='voom_wave1_slice6_'+randomUUID().replaceAll('-','');await control.query(`create database "${database}" template template0 encoding 'UTF8'`);
  console.log(`TARGET PostgreSQL ${s.version} ${socket}:55435/${database}`);
 }finally{await control.end();}
 admin=await connect(database);first=await connect(database);second=await connect(database);
 await admin.query(bootstrap);
 const baseline=git('ls-tree','-r','--name-only',candidate,'supabase/migrations').trim().split('\n').filter(p=>p.endsWith('.sql')).sort();
 assert.ok(baseline.at(-1).endsWith('0084_tiktok_approval_sync.sql'));
 for(const file of baseline)await admin.query(git('show',`${candidate}:${file}`));
 const sql=readFileSync(path.join(root,'supabase/migrations/0085_cancelled_approval_versions.sql'),'utf8');await admin.query(sql);
 console.log(`MIGRATION SHA256 ${createHash('sha256').update(sql).digest('hex')}`);
 const pids=await Promise.all([first,second].map(async c=>(await c.query('select pg_backend_pid() pid')).rows[0].pid));
 await run('cancellation wins against legacy same-version approval',async()=>{
  const f=await weeklyFixture(admin);await approve(admin,f);await queue(admin,f);await begin(first);await cancel(first,f);
  await begin(second);const pending=outcome(approve(second,f));await barrier(pids[1],pids[0]);await first.query('commit');assert.match((await pending).error?.message??'',/approval_version_revoked/);await second.query('rollback');
  assert.equal((await admin.query('select status from instagram_publish_queue where draft_id=$1',[f.id])).rows[0].status,'cancelled');
 });
 await run('approval wins then cancellation remains terminal',async()=>{
  const f=await weeklyFixture(admin);await approve(admin,f);await queue(admin,f);await begin(first);await approve(first,f);await begin(second);const pending=outcome(cancel(second,f));await barrier(pids[1],pids[0]);await first.query('commit');assert.ok(!(await pending).error);await second.query('commit');await assert.rejects(approve(admin,f),/approval_version_revoked/);
 });
 for(const kind of ['reject','edit','script','duplicate'])await run(`${kind} wins before weekly approval`,async()=>{
  const f=await weeklyFixture(admin);await begin(first);
  if(kind==='reject')await first.query('select public.reject_reviewed_post($1,$2)',[f.owner,f.id]);
  if(kind==='edit')await first.query("update mara_drafts set content='Concurrent edit' where id=$1",[f.id]);
  if(kind==='script')await first.query("update mara_drafts set content_meta=content_meta||'{\"script\":[\"Concurrent\"]}' where id=$1",[f.id]);
  if(kind==='duplicate')await weeklyApprove(first,f);
  await begin(second);const pending=outcome(weeklyApprove(second,f));await barrier(pids[1],pids[0]);await first.query('commit');assert.match((await pending).error?.message??'',/approval_content_changed/);await second.query('rollback');
  assert.equal((await draft(admin,f)).status,kind==='duplicate'?'approved':kind==='reject'?'rejected':'draft');
 });
 await run('weekly approval wins then concurrent rejection withdraws it',async()=>{
  const f=await weeklyFixture(admin);await begin(first);await weeklyApprove(first,f);await begin(second);const pending=outcome(second.query('select public.reject_reviewed_post($1,$2)',[f.owner,f.id]));await barrier(pids[1],pids[0]);await first.query('commit');assert.ok(!(await pending).error);await second.query('commit');assert.equal((await draft(admin,f)).status,'rejected');await assert.rejects(approve(admin,f),/approval_invalid_state|approval_version_revoked/);
 });
 await run('same-version direct old draft writer cannot outrun queue cancellation',async()=>{
  const f=await weeklyFixture(admin);await approve(admin,f);await queue(admin,f);await begin(first);await cancel(first,f);await begin(second);const pending=outcome(second.query("update mara_drafts set status='approved' where id=$1",[f.id]));await barrier(pids[1],pids[0]);await first.query('commit');assert.match((await pending).error?.message??'',/approval_version_revoked/);await second.query('rollback');
 });
 await run('fresh explicit new-version review works after withdrawal',async()=>{
  const f=await weeklyFixture(admin);await approve(admin,f);await queue(admin,f);await cancel(admin,f);await admin.query("update mara_drafts set content='New reviewed caption' where id=$1",[f.id]);await review(admin,f);await approve(admin,f);assert.equal((await draft(admin,f)).status,'approved');
 });
 console.log(`RESULT ${passed}/9 PASS; native independent-session PostgreSQL; no provider/hosted traffic`);
}finally{await Promise.allSettled([first?.end(),second?.end(),admin?.end()]);}
