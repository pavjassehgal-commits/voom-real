import test from 'node:test';
import assert from 'node:assert/strict';
import {importApp} from './helpers/rendered-surface.mjs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {nativeVideoDb} from './helpers/native-video-db.mjs';
import {weeklyFixture,draft,cancel} from './helpers/weekly-approval-fixture.mjs';
const service=await importApp('lib/voom/workflow/weekly-review-service.ts');
test('default weekly service approves, mirrors, enqueues and records the exact version once',async()=>{
 const {db}=await createSupabaseLite();try{
  const f=await weeklyFixture(db),admin=nativeVideoDb(db,{standalone:true});
  const deps={snapshot:async()=>({today:'2099-01-01',planValidUntil:'2099-01-07',timeZone:'Asia/Dubai',items:[{draftId:f.id,contentVersion:f.version,localDate:'2099-01-01',publishAt:'2099-01-01T12:00:00Z',channel:'instagram',hasMedia:true,mediaPreviewUrl:'https://preview.invalid/test.png',approvalGranted:false,status:'ready_for_approval',queueStatus:null,connectionReady:true}]})};
  const input={action:'approve',batchId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',items:[{id:f.id,version:f.version,fingerprint:f.fingerprint}],totalCredits:0};
  const first=await service.executeWeeklyReview(admin,f.owner,input,deps);assert.equal(first.results[0].state,'succeeded',JSON.stringify(first));
  const d=await draft(db,f);assert.equal(d.status,'approved');assert.equal(Number(d.approved_content_version),f.version);assert.equal(d.content,'Reviewed caption');
  assert.equal(d.content_meta.planWeeklyBatches[input.batchId].state,'done');
  const q=(await db.query('select * from instagram_publish_queue where draft_id=$1',[f.id])).rows;assert.equal(q.length,1);assert.equal(q[0].status,'scheduled');assert.ok(q[0].calendar_item_id);
  const replay=await service.executeWeeklyReview(nativeVideoDb(db,{standalone:true}),f.owner,input,deps);assert.equal(replay.replayed,true);assert.deepEqual(replay.results,first.results);
  assert.equal((await db.query('select count(*)::int n from instagram_publish_queue where draft_id=$1',[f.id])).rows[0].n,1);
  await cancel(db,f);const current=await service.loadWeeklyReview(admin,f.owner,deps);assert.equal(current.rows[0].revoked,true,'withdrawal remains authoritative despite old snapshot approval props');
  assert.deepEqual(admin.errors,[]);
 }finally{await db.close();}
});
