import assert from 'node:assert/strict';
import test from 'node:test';
import {importApp} from './helpers/rendered-surface.mjs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {weeklyFixture} from './helpers/weekly-approval-fixture.mjs';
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
    const deps={snapshot:async()=>({today:'2030-01-01',planValidUntil:'2030-01-07',items:[item]}),readWords:async()=>words,confirm:async()=>{calls++;return 'Words confirmed only.'}};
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

test('default words batch preserves review authority without rereading picture quotes after confirmation',async()=>{
 const {db}=await createSupabaseLite();try{
  const f=await weeklyFixture(db),admin=nativeVideoDb(db,{standalone:true}),queries={};
  const from=admin.from.bind(admin);admin.from=table=>{queries[table]=(queries[table]??0)+1;return from(table);};
  // The balance is one read-only database function since 0087.
  const rpc=admin.rpc.bind(admin);admin.rpc=(name,args)=>{queries[name]=(queries[name]??0)+1;return rpc(name,args);};
  const deps={snapshot:async()=>({today:'2099-01-01',planValidUntil:'2099-01-07',items:[{draftId:f.id,contentVersion:f.version,localDate:'2099-01-01',status:'planned',channel:'instagram',hasMedia:true,approvalGranted:false,queueStatus:null}]})};
  const input={action:'words',batchId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',items:[{id:f.id,version:f.version,fingerprint:f.fingerprint}],totalCredits:0};
  const result=await executeWeeklyReview(admin,f.owner,input,deps);assert.equal(result.results[0].state,'succeeded',JSON.stringify(result));
  for(const table of ['businesses','post_draft_assets','media_credit_balance'])assert.equal(queries[table],1,table+' is only read during initial preflight');
  const row=(await db.query('select * from mara_drafts where id=$1',[f.id])).rows[0];assert.equal(row.status,'draft');assert.equal(row.approved_content_version,null);assert.equal(row.content_meta.planWordsReview.fingerprint,f.fingerprint);assert.equal(row.content_meta.planWeeklyBatches[input.batchId].state,'done');
  const replay=await executeWeeklyReview(admin,f.owner,input,deps);assert.equal(replay.replayed,true);assert.equal(queries.media_credit_balance,1);for(const name of ['reserve_media_credits','settle_media_credits','refund_media_credits','voom_credit_ledger'])assert.equal(queries[name],undefined,name);assert.deepEqual(admin.errors,[]);
 }finally{await db.close();}
});
