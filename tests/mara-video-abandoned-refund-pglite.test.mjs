/**
 * Abandoned-before-submission recovery against the real migrations (PGlite):
 * the single atomic transition plus the real refund_media_credits RPC must
 * refund an abandoned reservation exactly once under concurrent timeouts,
 * never refund an uncertain or accepted provider submission, and never touch
 * another tenant's row or ledger.
 */
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test, {before, after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {nativeVideoDb} from './helpers/native-video-db.mjs';
const {enforceVideoJobHardTimeout}=await import('../lib/mara/video-service.ts');
const {buildVideoGenerationPorts}=await import('../lib/mara/video-ports.ts');
const {advanceVideoGeneration}=await import('../lib/mara/video-generation.ts');

const OWNER='51111111-1111-4111-8111-111111111111', OTHER='52222222-2222-4222-8222-222222222222';
let db;
before(async()=>{({db}=await createSupabaseLite());});
after(()=>db?.close());
const query=async(sql,args=[])=>(await db.query(sql,args)).rows;
const NOW=Date.now();
const ago=(m)=>new Date(NOW-m*60_000).toISOString();

async function fixture(t,{providerStatus=null,providerJobId=null,status='queued',ageMinutes=15,ledgerStatus='reserved'}={}) {
  await db.exec('begin');t.after(()=>db.exec('rollback'));
  await query('insert into auth.users(id) values($1),($2)',[OWNER,OTHER]);
  const id=randomUUID();
  const [conv]=await query('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  await query(`insert into mara_media_generations(id,owner_user_id,conversation_id,media_type,generation_mode,prompt,aspect_ratio,status,provider,provider_job_id,provider_status,idempotency_key,attempt_count,created_at,updated_at)
    values($1,$2,$9,'video','text_to_video','synthetic','9:16',$3,$4,$5,$6,$7,0,$8,$8)`,
    [id,OWNER,status,providerJobId?'openrouter':null,providerJobId,providerStatus,`k-${id}`,ago(ageMinutes),conv.id]);
  await query("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request',$3)",[OWNER,id,ledgerStatus]);
  const admin=nativeVideoDb(db);
  const ledger=async()=>(await query('select status,credits from voom_credit_ledger where generation_id=$1',[id]));
  const gen=async()=>(await query('select status,error_code,provider_diagnostic from mara_media_generations where id=$1',[id]))[0];
  return {id,admin,ledger,gen,conversationId:conv.id};
}

test('concurrent timeouts on an abandoned reservation refund exactly once', async t=>{
  const f=await fixture(t);
  const results=await Promise.all(Array.from({length:6},()=>enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW})));
  assert.equal(results.filter(r=>r.enforced).length,1);
  assert.deepEqual(await f.ledger(),[{status:'refunded',credits:40}]);
  const g=await f.gen();
  assert.equal(g.status,'failed');assert.equal(g.error_code,'provider_timeout');assert.equal(g.provider_diagnostic.reason,'abandoned_before_submission');
  await enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW+60_000});
  assert.deepEqual(await f.ledger(),[{status:'refunded',credits:40}],'repeat enforcement never refunds twice');
});

test('timeout path via advanceVideoGeneration racing the route enforcement still refunds once', async t=>{
  const f=await fixture(t);
  const ports=buildVideoGenerationPorts({admin:f.admin,provider:{name:'openrouter',createVideoJob:async()=>{throw new Error('must not submit');},pollVideoJob:async()=>{throw new Error('must not poll');}},
    imageProvider:{name:'fake',generateImage:async()=>{throw new Error('no');}},brand:{name:'S',description:'t',industry:'t',targetCustomer:'t',mainGoal:'t',brandPersonality:'t'},plan:null});
  ports.now=()=>NOW;
  await Promise.all([advanceVideoGeneration(ports,OWNER,f.id,'reel'),advanceVideoGeneration(ports,OWNER,f.id,'reel'),enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW})]);
  assert.deepEqual(await f.ledger(),[{status:'refunded',credits:40}]);
  assert.equal((await f.gen()).status,'failed');
});

for (const providerStatus of ['submitting','submission_uncertain']) {
  test(`uncertain provider acceptance (${providerStatus}) is failed but never auto-refunded`, async t=>{
    const f=await fixture(t,{providerStatus});
    const r=await enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW});
    assert.equal(r.enforced,false);
    assert.equal((await f.gen()).status,'queued');
    assert.deepEqual(await f.ledger(),[{status:'reserved',credits:40}]);
    assert.notEqual((await f.gen()).provider_diagnostic?.reason,'abandoned_before_submission');
    await query("insert into businesses(owner_user_id,plan,automation_level) values($1,'max','assisted')",[OWNER]);
    const [draft]=await query("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','T','C','draft') returning id",[OWNER,f.conversationId]);
    await query('update mara_media_generations set draft_id=$1 where id=$2',[draft.id,f.id]);
    const next=randomUUID();
    await query("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request','reserved')",[OWNER,next]);
    const [claim]=await query("select claim_video_preparation($1,$2,$3,$4,$5,'user_request',0.5,null,false,'openrouter') as state",[OWNER,draft.id,next,`second-attempt-${next}`,f.conversationId]);
    assert.equal(claim.state,'active','uncertain submission prevents another provider job');
  });
}

test('an accepted provider job past its lifetime keeps its settled charge', async t=>{
  const f=await fixture(t,{status:'generating',providerJobId:'veo-job-1',providerStatus:'pending',ageMinutes:40,ledgerStatus:'settled'});
  await enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW});
  assert.deepEqual(await f.ledger(),[{status:'settled',credits:40}]);
});

test('an active start request (fresh queued row) is never failed or refunded', async t=>{
  const f=await fixture(t,{ageMinutes:2});
  const r=await enforceVideoJobHardTimeout(f.admin,OWNER,f.id,{now:NOW});
  assert.equal(r.enforced,false);
  assert.equal((await f.gen()).status,'queued');
  assert.deepEqual(await f.ledger(),[{status:'reserved',credits:40}]);
});

test("another tenant cannot time out or refund the owner's abandoned reservation", async t=>{
  const f=await fixture(t);
  const r=await enforceVideoJobHardTimeout(f.admin,OTHER,f.id,{now:NOW});
  assert.equal(r.enforced,false);assert.equal(r.row,null);
  assert.equal((await f.gen()).status,'queued');
  assert.deepEqual(await f.ledger(),[{status:'reserved',credits:40}]);
});
