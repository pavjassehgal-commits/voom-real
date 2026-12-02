import assert from 'node:assert/strict';
import test from 'node:test';
import {importApp} from './helpers/rendered-surface.mjs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {nativeVideoDb} from './helpers/native-video-db.mjs';
const {executeWeeklyReview,readWeeklyRequestStatus}=await importApp('lib/voom/workflow/weekly-review-service.ts');

test('weekly attempt receipts persist in PostgreSQL, preserve content/approval versions and prevent replay after client recreation',async()=>{
  const {db}=await createSupabaseLite();
  const owner='77777777-7777-4777-8777-777777777777',id='11111111-1111-4111-8111-111111111111';
  try{
    await db.query('insert into auth.users(id) values($1)',[owner]);
    const conv=(await db.query('insert into mara_conversations(owner_user_id) values($1) returning id',[owner])).rows[0].id;
    await db.query("insert into mara_drafts(id,owner_user_id,conversation_id,kind,channel,title,content,status,content_meta) values($1,$2,$3,'instagram_post','instagram','Weekly post','Saved customer caption','draft','{\"keep\":\"prior information\"}')",[id,owner,conv]);
    const words={id,version:1,fingerprint:'a'.repeat(64),title:'Weekly post',caption:'Saved customer caption',mediaBrief:'Photo',description:'',script:[],channel:'instagram',reviewed:false,hasMedia:false,imageSupported:true,credits:5,remaining:20,entitled:true};
    const item={draftId:id,contentVersion:1,localDate:'2030-01-02',status:'planned',channel:'instagram',hasMedia:false,approvalGranted:false,queueStatus:null};
    let calls=0;
    const deps={snapshot:async()=>({today:'2030-01-01',planValidUntil:'2030-01-07',items:[item]}),readWords:async()=>words,act:async()=>{calls++;return {words,message:'Words confirmed only.'}}};
    const input={action:'words',batchId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',items:[{id,version:1,fingerprint:words.fingerprint}],totalCredits:0};
    const first=await executeWeeklyReview(nativeVideoDb(db,{standalone:true}),owner,input,deps);
    assert.equal(first.results[0].state,'succeeded');assert.equal(calls,1);
    const saved=(await db.query('select content_meta,content_version,approved_content_version,status,content from mara_drafts where id=$1',[id])).rows[0];
    assert.equal(saved.content_meta.keep,'prior information');assert.equal(saved.content_meta.planWeeklyBatches[input.batchId].state,'done');
    assert.equal(Number(saved.content_version),1);assert.equal(saved.approved_content_version,null);assert.equal(saved.status,'draft');assert.equal(saved.content,'Saved customer caption');
    const duplicate=await executeWeeklyReview(nativeVideoDb(db,{standalone:true}),owner,input,deps);
    assert.equal(duplicate.replayed,true);assert.equal(calls,1);
    const status=await readWeeklyRequestStatus(nativeVideoDb(db,{standalone:true}),owner,input);assert.equal(status.results[0].state,'succeeded');assert.equal(calls,1);
  }finally{await db.close();}
});
