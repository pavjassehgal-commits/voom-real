import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createSupabaseLite,migrationSql} from './helpers/pglite-supabase.mjs';
const APPLY=migrationSql('0104_tiktok_resumable_uploads.sql');
const BACK=await readFile(new URL('../supabase/rollbacks/0104_tiktok_resumable_uploads.sql',import.meta.url),'utf8');
for(const limit of [4194304,20971520,52428800])test(`0104 retains original ${limit} generic bytes and YouTube allowance, rollback restores exact definition and function`,async()=>{
 const {db}=await createSupabaseLite({stopBefore:'0104'});
 try{
  const rows=async(s,a=[])=>(await db.query(s,a)).rows;
  const [{conname,def}]=await rows("select conname,pg_get_constraintdef(oid) def from pg_constraint where conrelid='post_draft_assets'::regclass and pg_get_constraintdef(oid) ~ 'byte_size'");
  await db.exec(`alter table post_draft_assets drop constraint ${conname};alter table post_draft_assets add constraint ${conname} ${def.replace('20971520',String(limit))}`);
  const before=(await rows("select pg_get_constraintdef(oid) def from pg_constraint where conrelid='post_draft_assets'::regclass and conname=$1",[conname]))[0].def;
  const fn=(await rows("select prosrc from pg_proc where oid='public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)'::regprocedure"))[0].prosrc;
  await db.exec(APPLY);
  const after=(await rows("select pg_get_constraintdef(oid) def from pg_constraint where conrelid='post_draft_assets'::regclass and conname=$1",[conname]))[0].def;
  assert.ok(after.includes(String(limit)));assert.ok(after.includes('268435456'));assert.ok(after.includes('50000000'));
  await db.exec(BACK);
  assert.equal((await rows("select pg_get_constraintdef(oid) def from pg_constraint where conrelid='post_draft_assets'::regclass and conname=$1",[conname]))[0].def,before);
  assert.equal((await rows("select prosrc from pg_proc where oid='public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)'::regprocedure"))[0].prosrc,fn);
 }finally{await db.close();}
});
test('rollback refuses any issued session; no data or capabilities are erased',async()=>{
 const {db}=await createSupabaseLite();
 try{
  await db.exec("insert into tiktok_upload_sessions(owner_user_id,request_key,content_version,storage_path,display_name,byte_size,fingerprint) values(null,gen_random_uuid(),1,'test-only','x.mp4',1,repeat('a',64))");
  await assert.rejects(db.exec(BACK),/tiktok_upload_rollback_data_present/);await db.exec('rollback');
  assert.equal((await db.query('select count(*)::int n from tiktok_upload_sessions')).rows[0].n,1);
 }finally{await db.close();}
});
test('restrictive Storage policy shields new namespace even beside permissive authenticated policies',async()=>{
 const {db}=await createSupabaseLite({stopBefore:'0104'});
 try{
  await db.exec(`create table storage.objects(bucket_id text,name text);alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;grant select,insert,update,delete on storage.objects to authenticated;
    create policy broad on storage.objects for all to authenticated using(true) with check(true);
    insert into storage.objects values('mara-media','11111111-1111-4111-8111-111111111111/tiktok-uploads/private.mp4'),('mara-media','11111111-1111-4111-8111-111111111111/legacy.mp4')`);
  await db.exec(APPLY);await db.exec('set role authenticated');
  assert.equal((await db.query('select * from storage.objects')).rows.length,1);
  await assert.rejects(db.exec("insert into storage.objects values('mara-media','11111111-1111-4111-8111-111111111111/tiktok-uploads/forged.mp4')"),/row-level security/);
  await db.exec('reset role');
  await assert.rejects(db.exec(BACK),/tiktok_upload_rollback_objects_present/);await db.exec('rollback');
  await db.exec("delete from storage.objects where name ~ '/tiktok-uploads/'");await db.exec(BACK);
 }finally{await db.close();}
});
