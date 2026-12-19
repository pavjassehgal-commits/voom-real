import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';

test('merged 0103 -> 0104 and uploader rollback preserve S6 function bodies, ACLs and stop', async () => {
  const {db,applyPending}=await createSupabaseLite({stopBefore:'0104'});
  const s6=async()=> (await db.query(`select proname,md5(prosrc) body,proacl::text acl from pg_proc
    where pronamespace='public'::regnamespace and proname in
    ('grant_postonce_tiktok_send_authorization','begin_postonce_tiktok_send') order by proname`)).rows;
  const stop=async()=> (await db.query('select * from postonce_tiktok_emergency_stop')).rows;
  try {
    const before=await s6(), stopped=await stop();
    assert.equal(before.length,2);
    await applyPending('0105');
    assert.deepEqual(await s6(),before);
    assert.deepEqual(await stop(),stopped);
    const acl=(await db.query(`select has_table_privilege('authenticated','public.tiktok_upload_sessions','SELECT') browser,
      has_table_privilege('service_role','public.tiktok_upload_sessions','SELECT') service_read,
      has_table_privilege('service_role','public.tiktok_upload_sessions','DELETE') service_delete`)).rows[0];
    assert.deepEqual(acl,{browser:false,service_read:true,service_delete:false});
    await db.exec(await readFile(new URL('../supabase/rollbacks/0104_tiktok_resumable_uploads.sql',import.meta.url),'utf8'));
    assert.deepEqual(await s6(),before);
    assert.deepEqual(await stop(),stopped);
  } finally {await db.close();}
});
