import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {nativeVideoDb,mp4} from './helpers/native-video-db.mjs';
registerHooks({resolve(s,c,next){
  if(s==='@/lib/voom/server-data')return {shortCircuit:true,url:'data:text/javascript,export async function getCurrentUser(){return globalThis.__tikTokUpload.user}'};
  if(s==='@/utils/supabase/admin')return {shortCircuit:true,url:'data:text/javascript,export function createAdminClient(){return globalThis.__tikTokUpload.admin}'};
  return next(s,c);
}});
const {POST,GET}=await import('../app/api/posts/[id]/tiktok-video-upload/route.ts');
const {cleanupTikTokUploads}=await import('../lib/tiktok/upload-server.ts');
const {buildTikTokFlowPorts}=await import('../lib/tiktok/publish-worker.ts');
const {TIKTOK_UPLOAD_BUCKET:BUCKET,TIKTOK_DIRECT_UPLOAD_MAX_BYTES:MAX}=await import('../lib/tiktok/upload-rules.ts');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',D='33333333-3333-4333-8333-333333333333',S='44444444-4444-4444-8444-444444444444';
let db;before(async()=>{({db}=await createSupabaseLite());});after(()=>db?.close());
const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
function video(opts={},payload=128){const mdat=Buffer.alloc(8+payload);mdat.writeUInt32BE(mdat.length);mdat.write('mdat',4);return new Uint8Array(Buffer.concat([mp4(opts),mdat]));}
async function fixture(t) {
  await db.exec('begin');await q('insert into auth.users(id) values($1),($2)',[A,B]);
  await q('insert into businesses(owner_user_id) values($1),($2)',[A,B]);
  const [c]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[A]);
  for(const [id,kind,format] of [[D,'tiktok_video','video'],[S,'youtube_video','video']])await q("insert into mara_drafts(id,owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,content_meta,proposed_publish_at) values($1,$2,$3,$4,case when $4='tiktok_video' then 'tiktok' else 'youtube' end,case when $4='tiktok_video' then 'tiktok' else 'youtube' end,$5,'Keep title','Keep caption #tag','{\"privacy\":\"private\",\"madeForKids\":false,\"description\":\"Keep description\",\"script\":[\"Keep script\"]}','2099-01-01')",[id,A,c.id,kind,format]);
  const admin=nativeVideoDb(db),objects=new Map(),removed=[],signed=[];
  admin.rpc=async(name,args={})=>{
    assert.match(name,/^[a-z_]+$/);const entries=Object.entries(args);entries.forEach(([k])=>assert.match(k,/^[a-z_]+$/));
    const call=`public.${name}(${entries.map(([k],i)=>`${k}=>$${i+1}`).join(',')})`;
    await db.exec('savepoint upload_rpc');
    const composite=['begin_tiktok_upload','authorize_tiktok_upload','claim_tiktok_upload_validation','claim_tiktok_upload_cleanup'].includes(name);
    try{const rows=await q(composite?`select * from ${call}`:`select ${call} value`,entries.map(([,v])=>v));await db.exec('release savepoint upload_rpc');return {data:JSON.parse(JSON.stringify(composite?rows:rows[0]?.value)),error:null};}
    catch(e){await db.exec('rollback to savepoint upload_rpc;release savepoint upload_rpc');return {data:null,error:{message:e.message}};}
  };
  admin.storage={
    async getBucket(bucket){assert.equal(bucket,BUCKET);return {data:{public:false,file_size_limit:524288000,allowed_mime_types:["video/mp4"]},error:null};},
    from(bucket){return {
      async info(path){const bytes=objects.get(path);return bytes?{data:{size:bytes.length,contentType:'video/mp4'},error:null}:{data:null,error:{statusCode:'404'}};},
      async createSignedUploadUrl(path,options){assert.equal(bucket,BUCKET);assert.equal(options.upsert,false);signed.push(path);return {data:{token:`fake.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+7200})).toString('base64url')}.signature`,path},error:null};},
      async createSignedUrl(path,ttl){return {data:{signedUrl:`https://storage.invalid/${bucket}/${path}?ttl=${ttl}`},error:null};},
      async remove(paths){assert.equal(bucket,BUCKET);for(const p of paths){removed.push(p);objects.delete(p);}return {data:[],error:null};},
    };},
  };
  globalThis.__tikTokUpload={admin,user:{id:A},credits:JSON.parse(JSON.stringify(await q('select * from voom_credit_ledger order by id')))};
  const old=globalThis.fetch,oldUrl=process.env.NEXT_PUBLIC_SUPABASE_URL;process.env.NEXT_PUBLIC_SUPABASE_URL='https://synthetic.supabase.co';
  const reads=[];
  globalThis.fetch=async(url,options)=>{
    const u=new URL(url);assert.equal(u.hostname,'storage.invalid','No external/provider calls allowed');
    const path=u.pathname.split('/').slice(2).join('/'),bytes=objects.get(path);assert.ok(bytes,'Object required');
    const match=/^bytes=(\d+)-(\d+)$/.exec(options.headers.Range);assert.ok(match);const start=Number(match[1]),end=Number(match[2]);reads.push([start,end]);
    return new Response(bytes.slice(start,end+1),{status:206,headers:{'content-range':`bytes ${start}-${end}/${bytes.length}`}});
  };
  t.after(async()=>{globalThis.fetch=old;if(oldUrl===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;else process.env.NEXT_PUBLIC_SUPABASE_URL=oldUrl;delete globalThis.__tikTokUpload;await db.exec('rollback');});
  return {admin,objects,removed,signed,reads};
}
async function action(body,draft=D,extra={}){
  const response=await POST(new Request(`https://test.invalid/api/posts/${draft}/tiktok-video-upload`,{method:'POST',headers:{origin:'https://test.invalid','content-type':'application/json',...extra},body:JSON.stringify(body)}),{params:Promise.resolve({id:draft})});return {status:response.status,body:await response.json()};
}
async function begin(bytes=video(),draft=D,key=randomUUID()) {
  const result=await action({action:'start',key,name:'Original.mp4',size:bytes.length,fingerprint:'a'.repeat(64)},draft);assert.equal(result.status,200,JSON.stringify(result.body));
  const [row]=await q('select * from tiktok_upload_sessions where id=$1',[result.body.upload.id]);return row;
}
const attach=async(ctx,bytes=video(),draft=D)=>{const u=await begin(bytes,draft);ctx.objects.set(u.storage_path,bytes);const r=await action({action:'complete',uploadId:u.id},draft);assert.equal(r.status,200,JSON.stringify(r.body));return u;};
const noJobs=async()=>{for(const table of ['youtube_publish_queue','tiktok_publish_queue','instagram_publish_queue','linkedin_publish_queue','mara_media_generations'])assert.equal((await q(`select count(*)::int n from ${table}`))[0].n,0,table);assert.deepEqual(JSON.parse(JSON.stringify(await q('select * from voom_credit_ledger order by id'))),globalThis.__tikTokUpload.credits,'credits unchanged');};

test('50,000,000-byte video attaches privately, invalidates prior consent, preserves text/time, and hands off to both providers',async t=>{
  const c=await fixture(t);
  // Compute the exact decimal boundary from the container overhead.
  const exact=video({},MAX-video({},0).length);
  assert.equal(exact.length,MAX);
  await q(`update mara_drafts set content_meta=content_meta || '{"tiktokPost":{"old":true},"maraGeneratedVideo":true}'::jsonb where id=$1`,[D]);
  const before=(await q('select * from mara_drafts where id=$1',[D]))[0];
  const u=await attach(c,exact),after=(await q('select * from mara_drafts where id=$1',[D]))[0];
  for(const key of ['content','title','proposed_publish_at'])assert.deepEqual(after[key],before[key]);
  assert.equal(after.status,'draft');assert.equal(after.approved_content_version,null);
  assert.equal(after.content_meta.tiktokPost,undefined);assert.equal(after.content_meta.maraGeneratedVideo,undefined);
  assert.ok(after.content_version>before.content_version);
  assert.ok(c.reads.reduce((n,[a,b])=>n+b-a+1,0)<1024,'Full video never passes through validation');
  const ports=buildTikTokFlowPorts(c.admin,{},null,{},async()=>{},new Map());
  const asset=await ports.loadAsset(A,D);assert.equal(asset.byteSize,MAX);assert.equal(await ports.loadAsset(B,D),null);
  assert.deepEqual(new Uint8Array(await new Response(await ports.openMediaRange(asset.storagePath,0,15)).arrayBuffer()),exact.slice(0,16));
  const {postOnceValidMediaPath,supabasePostOnceMediaSigner}=await import('../lib/postonce/media-binding.ts');
  assert.equal(postOnceValidMediaPath(u.storage_path),true);
  assert.ok(await supabasePostOnceMediaSigner(c.admin)(u.storage_path,259200));
  assert.equal((await q('select public.postonce_valid_media_path($1) valid',[u.storage_path]))[0].valid,true);
  assert.equal((await action({action:'complete',uploadId:u.id})).status,200,'Lost completion response can be reread');
  assert.equal((await q('select content_version from mara_drafts where id=$1',[D]))[0].content_version,after.content_version);
  await noJobs();
});
test('start, authorize, complete enforce authentication, same origin, size, owner, kind, strict fields and immutable scoped path',async t=>{
  const c=await fixture(t),base={action:'start',key:randomUUID(),name:'x.mp4',size:123,fingerprint:'a'.repeat(64)};
  assert.equal((await action({...base,size:MAX+1})).status,413);
  for(const patch of [{name:'x.mov'},{size:0},{size:1.5},{fingerprint:'bad'},{path:'forged'},{businessId:B},{owner:A},{extra:'x'.repeat(5000)}])assert.ok((await action({...base,...patch})).status>=400);
  assert.equal((await action(base,D,{origin:'https://evil.invalid'})).status,403);
  assert.ok((await action(base,S)).status>=400);
  const u=await begin(),grant=await action({action:'authorize',uploadId:u.id});
  assert.equal(grant.status,200,JSON.stringify(grant));assert.equal(grant.body.authorization.bucket,'mara-media');
  assert.equal(grant.body.authorization.path,u.storage_path);assert.match(u.storage_path,new RegExp('^'+A+'/tiktok-uploads/[^/]+/'+D+'/'));
  assert.equal(c.signed.length,1);assert.ok(!JSON.stringify(grant).includes('service_role'));
  assert.ok((await action({action:'authorize',uploadId:u.id,path:'forged'})).status>=400);
  globalThis.__tikTokUpload.user={id:B};
  for(const name of ['authorize','complete','cancel'])assert.ok((await action({action:name,uploadId:u.id})).status>=400);
  const response=await GET(new Request(`https://test.invalid?uploadId=${u.id}`),{params:Promise.resolve({id:D})});assert.equal((await response.json()).upload,null);
  globalThis.__tikTokUpload.user=null;assert.equal((await action(base)).status,401);
});
test('interrupted upload is not attached; resume/check same immutable object; invalid MIME/size/container fail closed',async t=>{
  const c=await fixture(t),bytes=video({},5*1024*1024),u=await begin(bytes);
  assert.equal((await action({action:'complete',uploadId:u.id})).body.code,'upload_not_complete');
  assert.equal((await q('select status from tiktok_upload_sessions where id=$1',[u.id]))[0].status,'pending');
  assert.equal((await q('select count(*)::int n from post_draft_assets'))[0].n,0);
  c.objects.set(u.storage_path,bytes.slice(0,200));assert.equal((await action({action:'complete',uploadId:u.id})).status,400);
  assert.equal((await q('select status from tiktok_upload_sessions where id=$1',[u.id]))[0].status,'cancelled');
  const valid=await begin(bytes);c.objects.set(valid.storage_path,bytes);
  assert.equal((await action({action:'complete',uploadId:valid.id})).status,200);await noJobs();
});
test('wrong content type and forged MP4 container never create an approved asset',async t=>{
  const c=await fixture(t),u=await begin(new Uint8Array(100));c.objects.set(u.storage_path,new Uint8Array(100));
  assert.equal((await action({action:'complete',uploadId:u.id})).status,400);
  const v=await begin();c.objects.set(v.storage_path,video());
  c.admin.storage.from=()=>({info:async()=>({data:{size:video().length,contentType:'image/png'},error:null})});
  assert.equal((await action({action:'complete',uploadId:v.id})).status,400);
  assert.equal((await q('select count(*)::int n from post_draft_assets'))[0].n,0);
});
test('changed draft, expiry, cancellation and lease loss never attach or reapprove',async t=>{
  const c=await fixture(t),u=await begin();c.objects.set(u.storage_path,video());
  await q("update mara_drafts set content='Edited in another tab' where id=$1",[D]);
  assert.equal((await action({action:'complete',uploadId:u.id})).body.code,'upload_draft_changed');
  assert.equal((await action({action:'cancel',uploadId:u.id})).status,200);
  assert.ok((await action({action:'authorize',uploadId:u.id})).status>=400);
  const v=await begin();await q("update tiktok_upload_sessions set expires_at=now()-interval '1 second' where id=$1",[v.id]);
  assert.equal((await action({action:'complete',uploadId:v.id})).body.code,'upload_expired');
  assert.equal((await q('select count(*)::int n from post_draft_assets'))[0].n,0);await noJobs();
});
test('new workspace identity cannot reauthorize or attach an old workspace session',async t=>{
  const c=await fixture(t),u=await begin();c.objects.set(u.storage_path,video());
  await q('delete from businesses where owner_user_id=$1',[A]);await q('insert into businesses(owner_user_id) values($1)',[A]);
  for(const name of ['authorize','complete'])assert.ok((await action({action:name,uploadId:u.id})).status>=400);
});
test('path substitution and cross-draft reuse are rejected at the database boundary',async t=>{
  const c=await fixture(t),u=await attach(c);
  const r=await c.admin.rpc('attach_tiktok_uploaded_video',{p_owner:A,p_draft:D,p_version:u.content_version,p_path:B+'/tiktok-uploads/forged.mp4',p_name:'x.mp4',p_bytes:123});assert.match(r.error.message,/invalid_asset/);
  const reused=await c.admin.from('post_draft_assets').insert({owner_user_id:A,draft_id:S,storage_path:u.storage_path,display_name:'x.mp4',mime_type:'video/mp4',byte_size:u.byte_size,origin:'uploaded_existing',status:'uploaded'});assert.match(reused.error.message,/tiktok_upload_invalid_asset/);
});

test('PostOnce display distinguishes confirmed queue states, absence and stale versions without changing Direct Post locks',async t=>{
  const c=await fixture(t);
  await q("update mara_drafts set status='approved',approval_origin='user' where id=$1",[D]);
  const version=(await q('select content_version from mara_drafts where id=$1',[D]))[0].content_version;
  const from=c.admin.from.bind(c.admin);let rows=[];
  c.admin.from=table=>{
    if(table!=='postonce_tiktok_publish_queue')return from(table);
    const chain={select(){return chain},eq(){return chain},in(){return chain},then(resolve){resolve({data:rows,error:null})}};return chain;
  };
  const {getSocialDraft}=await import('../lib/social/server-drafts.ts');
  const {postOnceTikTokDraftLocks,postOnceTikTokDraftStates}=await import('../lib/postonce/in-flight.ts');
  assert.equal((await getSocialDraft(c.admin,A,D)).publishStateLabel,'Approved — queue sync not confirmed');
  for(const [status,label,sent] of [
    ['scheduled','Scheduled — publishes through the TikTok queue',false],['sending','Scheduled — publishes through the TikTok queue',false],
    ['provider_processing','TikTok is processing the video',true],['published','Published on TikTok',true],
    ['failed','TikTok publishing failed',false],['cancelled','Cancelled',false],
    ['send_uncertain','Confirming with TikTok',true],['unresolved','Not confirmed by TikTok — Voom is checking',true]]){
    rows=[{draft_id:D,status,approved_content_version:version,first_sent_at:sent?'2026-12-15':null}];
    assert.equal((await getSocialDraft(c.admin,A,D)).publishStateLabel,label,status);
    assert.equal((await postOnceTikTokDraftLocks(c.admin,A,[D])).has(D),sent,status+' editing lock');
  }
  rows=[{draft_id:D,status:'scheduled',approved_content_version:version-1,first_sent_at:null}];
  assert.equal((await postOnceTikTokDraftStates(c.admin,A,[D])).has(D),false,'old approval is not current scheduled success');
  rows=[{draft_id:D,status:'scheduled',approved_content_version:version,first_sent_at:null},
    {draft_id:D,status:'provider_processing',approved_content_version:version-1,first_sent_at:'2026-12-15'}];
  assert.equal((await postOnceTikTokDraftStates(c.admin,A,[D])).get(D),'provider_processing','never hide provider ownership');
});
test('SQL RPCs and session rows are unavailable to browser roles',async t=>{
  await fixture(t);
  for(const role of ['anon','authenticated']){
    const [r]=await q(`select has_function_privilege($1,'public.begin_tiktok_upload(uuid,uuid,uuid,text,bigint,text)','EXECUTE') allowed,
      has_table_privilege($1,'public.tiktok_upload_sessions','SELECT') readable`,[role]);
    assert.equal(r.allowed,false);assert.equal(r.readable,false);
  }
});
async function approvedPostOnce(c) {
  const u=await attach(c),[b]=await q('select id from businesses where owner_user_id=$1',[A]);
  await q('select public.record_postonce_tiktok_connection($1,$2,$3,$4,null,null)',[A,b.id,'voom-b-'+'a'.repeat(32),'acct_upload_test']);
  const consent={version:1,creatorOpenId:'postonce:acct_upload_test',creatorNickname:null,declaration:'music',consentedAt:'2026-12-15T08:00:00Z',videoDurationSec:6,fingerprint:'a'.repeat(64),settings:{privacy:'SELF_ONLY',allowComment:true,allowDuet:false,allowStitch:false,commercial:false,yourBrand:false,brandedContent:false,aiGenerated:false}};
  await q("update mara_drafts set status='approved',approval_origin='user',content_meta=content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1",[D,JSON.stringify(consent)]);
  const [d]=await q('select * from mara_drafts where id=$1',[D]);
  await q('select public.sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',[A,D,d.content_version,'2099-01-01',d.content,JSON.stringify({consent,privacyLevel:'SELF_ONLY',disableComment:false,disableDuet:true,disableStitch:true,brandContentToggle:false,brandOrganicToggle:false,isAigc:false}),'voom-post-'+'a'.repeat(32)]);
  return u;
}
test('replacement of scheduled PostOnce media cancels old queue and consent without sending',async t=>{
  const c=await fixture(t);await approvedPostOnce(c);
  assert.equal((await q('select status from postonce_tiktok_publish_queue'))[0].status,'scheduled');
  await attach(c,video({},256));
  assert.equal((await q('select status from postonce_tiktok_publish_queue'))[0].status,'cancelled');
  const [d]=await q('select status,approved_content_version,content_meta from mara_drafts where id=$1',[D]);
  assert.equal(d.status,'draft');assert.equal(d.approved_content_version,null);assert.equal(d.content_meta.tiktokPost,undefined);
});
test('a provider claim arriving during upload prevents attachment, preserving approved media and consent',async t=>{
  const c=await fixture(t),old=await approvedPostOnce(c),u=await begin(video({},256));c.objects.set(u.storage_path,video({},256));
  // Test-only simulated claim, no worker/authorization/provider invocation.
  await db.exec('set session_replication_role=replica');
  await q("update postonce_tiktok_publish_queue set status='sending',claim_token=gen_random_uuid(),claimed_at=now()");
  await db.exec('set session_replication_role=origin');
  assert.equal((await action({action:'complete',uploadId:u.id})).body.code,'upload_provider_owned');
  assert.equal((await q('select storage_path from post_draft_assets where draft_id=$1',[D]))[0].storage_path,old.storage_path);
  const [d]=await q('select status,content_meta from mara_drafts where id=$1',[D]);assert.equal(d.status,'approved');assert.ok(d.content_meta.tiktokPost);
});
test('cleanup waits past token/TUS lifetime and never removes attached media',async t=>{
  const c=await fixture(t),u=await attach(c),pending=await begin(video({},256));
  assert.deepEqual(await cleanupTikTokUploads(c.admin),{checked:0,removed:0});
  await action({action:'cancel',uploadId:pending.id});
  assert.deepEqual(await cleanupTikTokUploads(c.admin),{checked:0,removed:0});
  await q("update tiktok_upload_sessions set cleanup_after=now()-interval '1 second'");
  assert.deepEqual(await cleanupTikTokUploads(c.admin),{checked:1,removed:1});
  assert.deepEqual(c.removed,[pending.storage_path]);assert.ok(c.objects.has(u.storage_path));
});

test('cleanup skips a protected head without starving a later orphan in a one-item batch',async t=>{
  const c=await fixture(t),attached=await attach(c),orphan=await begin(video({},256));
  await action({action:'cancel',uploadId:orphan.id});
  await q("update tiktok_upload_sessions set cleanup_after=now()-interval '2 days' where id=$1",[attached.id]);
  await q("update tiktok_upload_sessions set cleanup_after=now()-interval '1 day' where id=$1",[orphan.id]);
  const r=await c.admin.rpc('claim_tiktok_upload_cleanup',{p_limit:1});assert.equal(r.error,null);
  assert.equal(r.data.length,1);assert.equal(r.data[0].id,orphan.id);
  assert.equal((await q('select status from tiktok_upload_sessions where id=$1',[attached.id]))[0].status,'attached');
});

test('unsafe Storage bucket settings never issue an upload capability',async t=>{
  const c=await fixture(t),u=await begin();
  for(const data of [{public:true,file_size_limit:524288000,allowed_mime_types:['video/mp4']},
    {public:false,file_size_limit:49_999_999,allowed_mime_types:['video/mp4']},
    {public:false,allowed_mime_types:['video/mp4']},
    {public:false,file_size_limit:524288000,allowed_mime_types:['image/png']}]){
    c.admin.storage.getBucket=async()=>({data,error:null});
    assert.equal((await action({action:'authorize',uploadId:u.id})).body.code,'upload_storage_not_ready');
  }
  assert.equal(c.signed.length,0);
});
