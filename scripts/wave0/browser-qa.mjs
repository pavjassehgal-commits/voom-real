/** One-command, loopback-only browser QA. No .env, database or provider clients. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BASE_CANDIDATE = '8a2295a94eb0284cfe285c87302e7083575c239c';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ID = '33333333-3333-4333-8333-333333333333';
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 8e6 });
const SHA=git('rev-parse', 'HEAD').trim();
git('merge-base','--is-ancestor',BASE_CANDIDATE,SHA);
// Pin the exact browser-tested source while allowing the local finalization
// commit to change HEAD. All other application/migration/helper files stay pinned.
const testedSource={
  'lib/brand/assets.ts':'85821e19966cb5e7df208377dd6151b78923c008',
  'lib/brand/assets-client.ts':'8e7e61379d2de6ad162f0ed5817d120649d8a846',
  'lib/voom/store.tsx':'7698e2b486e3c4d942924e78d6389eb573b9ed7a',
};
for(const [file,blob] of Object.entries(testedSource))assert.equal(git('hash-object','--',file).trim(),blob,`Untested source change: ${file}`);
git('diff', '--exit-code', BASE_CANDIDATE, '--', 'app', 'components', 'lib', 'utils', 'supabase', 'tests/helpers', ...Object.keys(testedSource).map(file=>':!'+file));
assert.ok(existsSync(CHROME), 'Installed Chrome is missing; no downloads are allowed');
for (const key of Object.keys(process.env)) {
  if (/SUPABASE|OPENROUTER|GROQ|TIKTOK|RESEND|VERCEL|DATABASE_URL|NODE_OPTIONS/i.test(key)) {
    throw Error(`Unsafe inherited environment variable ${key}; use the clean-environment launch command`);
  }
}
process.chdir(ROOT);
process.env.VOOM_SKIP_BROWSER_PROVISION = '1';
process.env.VOOM_CHROMIUM_PATH = CHROME;
globalThis.fetch = async () => { throw Error('Node-side external HTTP is forbidden'); };
const { documentFrom, withClientBundle, importApp, findBrowser } = await import('../../tests/helpers/rendered-surface.mjs');
const { buildClientBundle } = await import('../../tests/helpers/client-bundle.mjs');
const fixtures = await importApp('tests/helpers/workspace-surfaces.tsx');
const { YOUTUBE_UPLOAD_DEFAULT_EFFECTIVE_MAX_BYTES } = await importApp('lib/youtube/upload-rules.ts');
const puppeteer = (await import('puppeteer-core')).default;
assert.equal(findBrowser().executable, CHROME);

const entries = [
  ['Create', 'components/voom/modals/CreateContentModal.tsx'],
  ['Plan', 'components/voom/operating/PlanItemCard.tsx'],
  ['Calendar', 'app/app/(shell)/calendar/page.tsx'],
  ['Approvals', 'components/voom/operating/ApprovalsBoard.tsx'],
  ['Library', 'components/voom/content/ContentLibrary.tsx'],
  ['Content details', 'components/voom/content/ContentDetailActions.tsx'],
];
const launchers = entries.map(([label, file], index) => {
  const source = readFileSync(path.join(ROOT, file), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(n) {
    if (!expression && ts.isCallExpression(n) && ['open', 'openModal'].includes(n.expression.getText(ast))
      && n.getText(ast).includes('<SocialEditorModal')) expression = n.getText(ast);
    ts.forEachChild(n, visit);
  }
  visit(ast); assert.ok(expression, `No real SocialEditor launch expression in ${file}`);
  return `<button data-qa-entry="${index}" onClick={()=>{${expression};}}>${label}</button>`;
}).join('\n');

const bundle = buildClientBundle(`
 import React,{useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';
 import {VoomProvider} from './lib/voom/store';
 import {ModalProvider,useModal} from './lib/voom/modal';
 import {ModalHost} from './components/voom/ui/Modal';
 import {SocialEditorModal} from './components/voom/modals/SocialEditorModal';
 import {PostEditorModal} from './components/voom/modals/PostEditorModal';
 import {PlanWorkspace} from './components/voom/operating/PlanWorkspace';
 import {Topbar,useWorkflowCounts} from './components/voom/shell/Topbar';
 import {TodayDashboard} from './components/voom/today/TodayDashboard';
 import {LinkedInWorkspace} from './components/voom/linkedin/LinkedInWorkspace';
 import {buildTodayView} from './lib/voom/today-view';
 import {watchAccountBoundary} from './lib/voom/account-boundary';
 import {workflowCountStore} from './lib/voom/workflow-counts';
 function Controls(){
   const {open}=useModal(),openModal=open;const id=${JSON.stringify(ID)},editor='social';
   const body={id},item={id,draftId:id,editor},event={item},draft={id,draftId:id,channel:'tiktok'};
   const onChanged=()=>{},refresh=()=>{},router={refresh(){}};
   return <nav data-qa-controls>${launchers}<button data-qa-post onClick={()=>open(<PostEditorModal postId={id}/>)}>Instagram editor</button></nav>;
 }
 function Badge(){const v=useWorkflowCounts();return <output data-qa-badge>{v.attention}</output>}
 function Boundary({owner}){useEffect(()=>watchAccountBoundary({onAuthStateChange(cb){
   window.__qa.auth=cb;window.__qa.authReady=true;return {data:{subscription:{unsubscribe(){}}}};
 }},owner,()=>workflowCountStore.setOwner(null),href=>window.location.assign(href+'?qa='+window.__QA_CONFIG__.caseId)),[owner]);return null;}
 function Home({model}){
   const n=model.attention.counts;const view=buildTodayView(model.snapshot,{needsApproval:[],pendingDecisionCount:n.approvals,
     problemCount:n.problems,mediaWaitCount:n.mediaWaits,waitingForMedia:[],failed:[],missed:[],next:null},null);
   return <section data-qa-home><TodayDashboard firstName="Synthetic" greeting="Hello" dateLabel="Fixture day" weekNumber={1}
     view={view} performance={{headline:null}} metrics={{engagement:null,engagementChangePct:null,reach:null,views:null,daily:[],measuredPosts:0}}
     ideas={[]} ideaCount={0} channels={[]} recent={[]} automationMode="manual" automationPlan="max"/></section>;
 }
 function App(){const c=window.__QA_CONFIG__;const [model,setModel]=useState(c.projection);
   useEffect(()=>{window.__qa=window.__qa||{};window.__qa.setProjection=setModel;window.__qa.ready=true;},[]);
   if(!c.owner)return <div data-qa-login>Signed out fixture</div>;
   return <VoomProvider key={c.owner} initialDisplayName="Synthetic" initialEmail="synthetic@example.invalid" initialBusiness={c.business}>
     <ModalProvider><Boundary owner={c.owner}/><div data-qa-owner={c.owner}><Controls/>
       {c.mode==='attention'&&<><Topbar/><Badge/><Home model={model}/><section data-qa-plan><PlanWorkspace key={c.owner} ownerId={c.owner}
         initial={model.snapshot} attentionDecisions={[]} attentionOutsideHorizon={[]} channelReadiness={[]}/></section></>}
       {c.mode==='linkedin'&&<LinkedInWorkspace/>}<ModalHost/></div></ModalProvider></VoomProvider>;
 }
 window.__qa={};createRoot(document.getElementById('qa-root')).render(<App/>);
`);
const baseHtml = withClientBundle(await documentFrom('<div id="qa-root"></div>'), bundle);
if (process.argv.includes('--check')) {
  // The modal shell precedes draft controls. Reproduce delayed readiness:
  // selecting/uploading before the third poll must fail this regression.
  let readinessPolls=0,uploadedFile;
  await upload({evaluate:async()=>++readinessPolls>=3,$:async()=>{
    assert.ok(readinessPolls>=3,'Upload must wait for draft controls');
    return {uploadFile:async file=>{uploadedFile=file;},dispose:async()=>{}};
  }},'synthetic-readiness.mp4');
  assert.equal(readinessPolls,3);assert.equal(uploadedFile,'synthetic-readiness.mp4');
  console.log('UPLOAD READINESS CHECK OK: delayed draft controls are awaited before file selection.');
  const uploadUrl=new URL(`http://127.0.0.1/api/posts/${ID}/video-upload`);
  assert.deepEqual(youtubeUploadStatusFixture('GET',uploadUrl,'youtube'),{upload:null,maxBytes:YOUTUBE_UPLOAD_DEFAULT_EFFECTIVE_MAX_BYTES});
  for(const [method,url,kind] of [['POST',uploadUrl,'youtube'],['GET',uploadUrl,'tiktok'],
    ['GET',new URL(uploadUrl.href+'?uploadId=unexpected'),'youtube'],
    ['GET',new URL(uploadUrl.href.replace(ID,A)),'youtube']]){
    assert.equal(youtubeUploadStatusFixture(method,url,kind),undefined,'Unspecified upload operations must remain rejected');
  }
  console.log('UPLOAD FIXTURE CHECK OK: empty YouTube session contract; other methods, drafts, channels and session queries remain rejected.');
  assert.doesNotMatch(bundle,/node_modules[/\\]zod[/\\]/,'Zod must stay outside the Wave 0 client fixture graph');
  console.log('CSP BUNDLE CHECK OK: real Wave 0 client graph contains no Zod dependency or capability probe. Browser CSP/network checks remain enforced.');
  const { createElement:h }=await import('react');
  const { renderToStaticMarkup }=await import('react-dom/server');
  const { VoomProvider }=await importApp('lib/voom/store.tsx');
  const { ModalProvider }=await importApp('lib/voom/modal.tsx');
  const { Topbar }=await importApp('components/voom/shell/Topbar.tsx');
  const { TodayDashboard }=await importApp('components/voom/today/TodayDashboard.tsx');
  const { PlanWorkspace }=await importApp('components/voom/operating/PlanWorkspace.tsx');
  const { buildTodayView }=await importApp('lib/voom/today-view.ts');
  const snap=fixtures.planSnapshot({today:'2099-01-01',items:[],mode:'manual',selectedChannels:[]});
  const view=buildTodayView(snap,{needsApproval:[],pendingDecisionCount:1,problemCount:0,mediaWaitCount:0,waitingForMedia:[],failed:[],missed:[],next:null},null);
  const html=renderToStaticMarkup(h(VoomProvider,{initialDisplayName:'Synthetic',initialEmail:'synthetic@example.invalid',initialBusiness:fixtures.businessRecord({owner_user_id:A})},
    h(ModalProvider,null,h(Topbar),h(TodayDashboard,{firstName:'Synthetic',greeting:'Hello',dateLabel:'Fixture',weekNumber:1,view,
      performance:{headline:null},metrics:{engagement:null,engagementChangePct:null,reach:null,views:null,daily:[],measuredPosts:0},ideas:[],ideaCount:0,channels:[],recent:[],automationMode:'manual',automationPlan:'max'}),
      h(PlanWorkspace,{ownerId:A,initial:snap,attentionDecisions:[],attentionOutsideHorizon:[],channelReadiness:[]}))));
  assert.ok(html.includes('1 item needs your approval'));assert.ok(html.includes('Waiting on you'));
  console.log(`PREPARATION OK: six real entry expressions, component graph, CSS and browser dependency resolved for ${SHA}. No browser/server/test started.`);
  process.exit(0);
}

const token = randomUUID();
const cases = new Map();
const report = { candidate: SHA, baseCandidate: BASE_CANDIDATE, testedSource, localCorrection: 'Zod-free VoomProvider asset helpers', nativeGate: '12/12 PostgreSQL 17.6, user-reported; not rerun',
  scope: 'Actual Chrome DOM/media with real components and original six launch expressions. Next runtime, auth, server-prop refresh and APIs are isolated doubles; no live Next/Supabase integration.',
  results: [], externalRequests: [], cspViolations: [], unexpectedRequests: [], browserErrors: [] };
const dir = mkdtempSync(path.join(tmpdir(), 'voom-wave0-browser-'));
mkdirSync(path.join(dir, 'home')); mkdirSync(path.join(dir, 'profile'));
let server, browser, origin, activeContext;
const clone = x => JSON.parse(JSON.stringify(x));
function newFixture(config={}) {
  const f = { caseId: randomUUID(), owner: A, mode:'editor', timeZone:'Asia/Dubai', kind:'tiktok', phase:'loaded',
    logs:[], requestDiagnostics:[], deferred:[], held:[], holdWorkflow:false, counts:1, failSave:false, uncertainUpload:false, staleConsent:false,
    media:null, uploads:0, confirmations:[], ...config };
  f.draft = { id:ID, kind:f.kind==='tiktok'?'tiktok_video':'youtube_video',typeLabel:f.kind==='tiktok'?'TikTok Video':'YouTube Video',
    channel:f.kind,format:'video',title:'Synthetic video',caption:'Saved synthetic caption',description:'Description',concept:'Fixture',script:['Fixture beat'],
    status:'draft',scheduledAt:null,contentVersion:1,privacy:'unlisted',madeForKids:false,containsSyntheticMedia:false,
    publishStateLabel:'Draft',tiktokPost:null,asset:null, ...config.draft };
  f.post = { id:ID,contentVersion:1,timeZone:f.timeZone,kind:'instagram_post',typeLabel:'Instagram Post',concept:'Fixture post',
    caption:'Saved Instagram caption',cta:'',hashtags:[],format:'1:1',origin:'own_asset',originLabel:'Own asset',
    internalState:'draft',internalStateLabel:'Draft',scheduledAt:null,visual:null,visualReady:true,mediaBrief:'',...config.post };
  f.projection = () => {
    const item=fixtures.planItem({draftId:ID,status:'needs_approval',statusLabel:'Needs approval',approvalGranted:false,
      concept:'Synthetic approval',publishAt:'2099-01-01T12:00:00Z',slotDate:'2099-01-01',localDate:'2099-01-01'});
    return {ownerId:f.owner,snapshot:fixtures.planSnapshot({today:'2099-01-01',mode:'manual',items:f.counts?[item]:[],selectedChannels:[]}),
      attention:{counts:{approvals:f.counts,problems:0,mediaWaits:0,needsYou:f.counts},approvals:[],problems:[],mediaWaits:[]}};
  };
  cases.set(f.caseId,f);return f;
}
function json(res, body, status=200) { if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));} }
async function body(req) {const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>5*1024*1024)throw Error('Fixture request exceeded cap');chunks.push(c);}return Buffer.concat(chunks);}
function youtubeUploadStatusFixture(method,url,kind){
  if(method==='GET'&&kind==='youtube'&&url.pathname===`/api/posts/${ID}/video-upload`&&!url.search){
    return {upload:null,maxBytes:YOUTUBE_UPLOAD_DEFAULT_EFFECTIVE_MAX_BYTES};
  }
}
async function route(req,res){
  if(req.headers['x-wave0-fixture']!==token){res.writeHead(403);res.end();return;}
  const url=new URL(req.url,origin);const id=url.searchParams.get('qa')||req.headers['x-wave0-case'];
  const f=cases.get(id);
  if(!f){res.writeHead(404);res.end();return;}
  const p=url.pathname,method=req.method;
  if(method==='GET'&&(p==='/'||p==='/app'||p==='/login')){
    const cfg={caseId:f.caseId,owner:f.owner,mode:f.mode,projection:f.projection(),
      business:fixtures.businessRecord({owner_user_id:f.owner,timezone:f.timeZone,automation_level:'manual'})};
    const init=`<script>window.__QA_CONFIG__=${JSON.stringify(cfg).replaceAll('<','\\u003c')};</script>`;
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; frame-src 'none'; form-action 'none'; base-uri 'none'"});
    res.end(baseHtml.replace('<div id="qa-root">',init+'<div id="qa-root">'));return;
  }
  if(method==='GET'&&p==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(method==='GET'&&p===`/media/${f.caseId}.mp4`&&f.media){
    const total=f.media.length;const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
    const start=m?Number(m[1]):0,end=m&&m[2]?Math.min(Number(m[2]),total-1):total-1;
    if(start>end||start>=total){res.writeHead(416);res.end();return;}
    res.writeHead(m?206:200,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':end-start+1,
      ...(m?{'Content-Range':`bytes ${start}-${end}/${total}`}:{})});res.end(f.media.subarray(start,end+1));return;
  }
  if(method==='GET'&&/\.(svg|png|jpe?g|webp|gif|ico|woff2?)$/.test(p)){
    const file=path.resolve(ROOT,'public','.'+p);const root=path.resolve(ROOT,'public')+path.sep;
    if(file.startsWith(root)&&existsSync(file)&&realpathSync(file).startsWith(realpathSync(path.join(ROOT,'public'))+path.sep)&&statSync(file).isFile()){
      const ext=path.extname(p);const mime={'.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2'};
      res.writeHead(200,{'Content-Type':mime[ext]});res.end(readFileSync(file));return;
    }
  }
  let data;
  if(method==='PATCH'||(method==='POST'&&!p.endsWith('/asset')))data=JSON.parse((await body(req)).toString()||'{}');
  f.logs.push({method,path:p,body:data});
  const uploadStatus=youtubeUploadStatusFixture(method,url,f.kind);
  if(uploadStatus){json(res,uploadStatus);return;}
  if(p==='/api/integrations/instagram/status'&&method==='GET'){json(res,{connection:{connected:false}});return;}
  if(p==='/api/voom/workflow'&&method==='GET'){
    const value=clone(f.projection());if(f.holdWorkflow){f.held.push(()=>json(res,value));return;}json(res,value);return;
  }
  if(p===`/api/posts/${ID}`){
    if(method==='GET'){json(res,{post:f.post});return;}
    if(method==='PATCH'){
      if(f.failSave){json(res,{error:'Synthetic save failed; draft unchanged'},503);return;}
      if(data.action==='approve'){f.post.internalState='approved';f.post.internalStateLabel='Approved';}
      else{f.post={...f.post,...data,mediaBrief:data.brief??f.post.mediaBrief,contentVersion:f.post.contentVersion+1};}
      json(res,{post:f.post});return;
    }
  }
  if(p===`/api/posts/${ID}/asset`&&method==='POST'){
    const bytes=await body(req);const request=new Request(origin+p,{method:'POST',headers:req.headers,body:bytes});
    const form=await request.formData(),file=form.get('file');assert.ok(file&&file.name.endsWith('.mp4')&&file.size>0&&file.size<=4*1024*1024);
    f.media=Buffer.from(await file.arrayBuffer());f.uploads++;f.draft.contentVersion++;
    f.draft.status='draft';f.draft.tiktokPost=null;f.draft.asset={displayName:file.name,mimeType:'video/mp4',previewUrl:`${origin}/media/${f.caseId}.mp4`};
    json(res,f.uncertainUpload?{error:'Synthetic ambiguous attachment response'}:{draft:f.draft},f.uncertainUpload?503:200);return;
  }
  if(p===`/api/social-drafts/${ID}`){
    if(method==='GET'){
      if(f.phase==='loading'){f.deferred.push(()=>json(res,{draft:f.draft}));return;}
      if(f.phase==='error'){json(res,{error:'Synthetic read failed'},503);return;}
      if(f.owner!==A){json(res,{error:'Synthetic owner boundary'},404);return;}json(res,{draft:f.draft});return;
    }
    if(method==='PATCH'){
      if(f.failSave){json(res,{error:'Synthetic save failed; draft unchanged'},503);return;}
      if(data.contentVersion!==f.draft.contentVersion){json(res,{error:'Draft changed; reopen and review the latest saved version'},409);return;}
      const changed=['title','caption','scheduledAt'].some(k=>data[k]!==undefined&&data[k]!==f.draft[k]);
      f.draft={...f.draft,...data,status:data.decision??f.draft.status,contentVersion:f.draft.contentVersion+(changed?1:0)};
      json(res,{draft:f.draft});return;
    }
  }
  if(p===`/api/social-drafts/${ID}/tiktok-post`){
    if(method==='GET'){json(res,{creator:{nickname:'Synthetic account',username:'synthetic',avatarUrl:null,privacyOptions:['SELF_ONLY'],
      commentDisabled:false,duetDisabled:false,stitchDisabled:false,maxVideoPostDurationSec:180},appAudited:false,caption:f.draft.caption,
      scheduledAt:null,settings:null,contentVersion:f.draft.contentVersion,video:f.draft.asset?{...f.draft.asset,publishable:true}:null});return;}
    if(method==='POST'){
      f.confirmations.push(data);
      if(f.staleConsent){f.staleConsent=false;f.draft.contentVersion++;f.draft.caption='Newer synthetic caption';json(res,{error:'Draft changed; reopen and review the latest version'},409);return;}
      assert.equal(data.contentVersion,f.draft.contentVersion);assert.equal(data.consent,true);assert.equal(data.privacy,'SELF_ONLY');
      assert.ok(data.videoDurationSec>0);f.draft.tiktokPost={settings:{privacy:data.privacy},creatorNickname:'Synthetic account'};
      json(res,{message:'Fixture consent saved; no provider was invoked.'});return;
    }
  }
  if(p==='/api/integrations/linkedin/status'&&method==='GET'){json(res,{connection:{configured:true,connected:true,id:'synthetic-connection',memberSub:'synthetic-member',displayName:'Synthetic LinkedIn'}});return;}
  if(p==='/api/integrations/linkedin/drafts'&&method==='GET'){json(res,{drafts:[{id:ID,content:'Saved LinkedIn caption',status:'draft',content_version:1,proposed_publish_at:null}],queue:[]});return;}
  if(p===`/api/integrations/linkedin/drafts/${ID}`&&method==='PATCH'){assert.equal(data.action,'approve');assert.equal(data.confirmed,true);json(res,{message:'Fixture saved; no provider invoked.'});return;}
  const diagnostic=f.requestDiagnostics.findLast(r=>r.method===method&&r.url===url.href);
  report.unexpectedRequests.push({case:f.caseId,method,path:p,url:url.href,body:data??null,initiator:diagnostic?.initiator??null});json(res,{error:'Route is not allow-listed by browser fixture'},501);
}

// H.264 encoder + a tiny unfragmented MP4 mux: finite duration and actual
// decodable samples, not the structural/non-playable ingestion-test fixture.
async function makeMp4(){
  if(!globalThis.VideoEncoder)throw Error('Chrome WebCodecs H.264 encoder is unavailable');
  const config={codec:'avc1.42001E',width:128,height:160,bitrate:150000,framerate:10,latencyMode:'realtime',avc:{format:'avc'}};
  if(!(await VideoEncoder.isConfigSupported(config)).supported)throw Error('Chrome cannot encode the local H.264 fixture');
  const samples=[];let description,error;
  const encoder=new VideoEncoder({output(chunk,meta){const b=new Uint8Array(chunk.byteLength);chunk.copyTo(b);samples.push(b);if(meta.decoderConfig?.description)description=new Uint8Array(meta.decoderConfig.description);},error:e=>{error=e;}});
  encoder.configure(config);const canvas=document.createElement('canvas');canvas.width=128;canvas.height=160;
  const ctx=canvas.getContext('2d');
  for(let i=0;i<10;i++){ctx.fillStyle=`hsl(${i*35} 75% 45%)`;ctx.fillRect(0,0,128,160);const frame=new VideoFrame(canvas,{timestamp:i*100000,duration:100000});encoder.encode(frame,{keyFrame:true});frame.close();}
  await encoder.flush();encoder.close();if(error)throw error;if(!description||samples.length!==10)throw Error('MP4 fixture encoding incomplete');
  const str=s=>new TextEncoder().encode(s),zero=n=>new Uint8Array(n);
  const cat=(...a)=>{const b=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let p=0;for(const x of a){b.set(x,p);p+=x.length;}return b;};
  const u32=n=>{const b=zero(4);new DataView(b.buffer).setUint32(0,n);return b;};
  const u16=n=>{const b=zero(2);new DataView(b.buffer).setUint16(0,n);return b;};
  const box=(s,...a)=>{const b=cat(...a);return cat(u32(b.length+8),str(s),b);};
  const full=(s,flags,...a)=>box(s,u32(flags),...a);
  const matrix=cat(...[65536,0,0,0,65536,0,0,0,1073741824].map(u32));
  const ftyp=box('ftyp',str('isom'),u32(512),str('isomiso2avc1mp41'));
  function moov(offset){
    const mvhd=full('mvhd',0,u32(0),u32(0),u32(1000),u32(1000),u32(65536),u16(256),zero(10),matrix,zero(24),u32(2));
    const tkhd=full('tkhd',7,u32(0),u32(0),u32(1),u32(0),u32(1000),zero(16),matrix,u32(128*65536),u32(160*65536));
    const mdhd=full('mdhd',0,u32(0),u32(0),u32(1000),u32(1000),u16(0x55c4),u16(0));
    const hdlr=full('hdlr',0,u32(0),str('vide'),zero(12),str('VideoHandler\0'));
    const avc1=box('avc1',zero(6),u16(1),zero(16),u16(128),u16(160),u32(0x00480000),u32(0x00480000),u32(0),u16(1),zero(32),u16(24),u16(65535),box('avcC',description));
    const stbl=box('stbl',full('stsd',0,u32(1),avc1),full('stts',0,u32(1),u32(10),u32(100)),
      full('stsc',0,u32(1),u32(1),u32(10),u32(1)),full('stsz',0,u32(0),u32(10),...samples.map(s=>u32(s.length))),full('stco',0,u32(1),u32(offset)));
    const minf=box('minf',full('vmhd',1,zero(8)),box('dinf',full('dref',0,u32(1),full('url ',1))),stbl);
    return box('moov',mvhd,box('trak',tkhd,box('mdia',mdhd,hdlr,minf)));
  }
  const m=moov(0);return Array.from(cat(ftyp,moov(ftyp.length+m.length+8),box('mdat',...samples)));
}

// Puppeteer's WaitTask builds browser predicates with new Function, which
// emits a script-src CSP "eval" violation. Poll from Node instead: execute the
// supplied function directly through CDP, keeping the fixture CSP unchanged.
async function waitForDom(page,predicate,{timeout=8000}={},...args){
  assert.equal(typeof predicate,'function','Only function predicates are permitted');
  const deadline=Date.now()+timeout;
  do{
    if(await page.evaluate(predicate,...args))return;
    await new Promise(resolve=>setTimeout(resolve,25));
  }while(Date.now()<deadline);
  throw Error(`DOM condition timed out after ${timeout}ms: ${predicate.toString().slice(0,140)}`);
}
async function waitForSelector(page,selector,{hidden=false,timeout=8000}={}){
  await waitForDom(page,(s,h)=>h?!document.querySelector(s):Boolean(document.querySelector(s)),{timeout},selector,hidden);
}
async function field(page,label,value){
  await waitForDom(page,label=>[...document.querySelectorAll('label')].some(l=>l.firstElementChild?.textContent.trim()===label&&l.querySelector('input,textarea,select')),{timeout:8000},label);
  return page.evaluate((label,value)=>{const l=[...document.querySelectorAll('label')].find(l=>l.firstElementChild?.textContent.trim()===label),e=l.querySelector('input,textarea,select');
    if(value===null)return e.value;const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},label,value);
}
async function button(page,label,click=true){
  for(const b of await page.$$('button'))if(await b.evaluate((e,t)=>e.textContent.trim()===t&&e.getClientRects().length>0,label)){
    if(!click)return b;await b.click();return;
  }
  throw Error(`Button not found: ${label}`);
}
async function close(page,leaveSheet=false){
  const handle=await page.evaluateHandle(()=>{const h=document.querySelector('.voom-m-backdrop h2');return h?.parentElement.parentElement.querySelector('button');});
  const e=handle.asElement();assert.ok(e,'Visible modal Close control is missing');await e.click();await handle.dispose();
  if(!leaveSheet)await waitForSelector(page,'.voom-m-backdrop',{hidden:true});
  else await waitForSelector(page,'input[aria-label="Upload TikTok video"]');
}
async function check(page,label){
  const h=await page.evaluateHandle(text=>[...document.querySelectorAll('label')].find(l=>l.innerText.trim().startsWith(text)&&l.querySelector('input[type=checkbox]'))?.querySelector('input[type=checkbox]'),label);
  assert.ok(h.asElement(),`Checkbox ${label} is missing`);await h.asElement().click();await h.dispose();
}
async function waitText(page,text){await waitForDom(page,t=>document.body.innerText.includes(t),{timeout:8000},text);}
async function waitNode(predicate){const end=Date.now()+8000;while(!predicate()){if(Date.now()>end)throw Error('Fixture request barrier timed out');await new Promise(r=>setTimeout(r,10));}}
async function bounded(promise,ms,label){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`${label} timed out`)),ms);})]);}finally{clearTimeout(timer);}}
async function open(page,index=0){await page.click(`[data-qa-entry="${index}"]`);await waitForSelector(page,'.voom-m-backdrop');}
async function openPost(page){
  await page.click('[data-qa-post]');await field(page,'Caption',null);
  // Loading a non-default business timezone intentionally triggers a second
  // authoritative load. Do not type while that response is still in flight.
  await page.waitForNetworkIdle({idleTime:100,timeout:5000});
}
async function playable(page){
  await waitForDom(page,()=>{const v=document.querySelector('.voom-m-backdrop video');return v&&v.readyState>=3&&Number.isFinite(v.duration)&&v.duration>0;},{timeout:10000});
  await page.$eval('.voom-m-backdrop video',async v=>{v.currentTime=0;await v.play();});
  await waitForDom(page,()=>document.querySelector('.voom-m-backdrop video').currentTime>0.05,{timeout:8000});
  await page.$eval('.voom-m-backdrop video',v=>v.pause());
}
async function upload(page,file){
  const selector='input[aria-label="Upload TikTok video"]';
  await waitForDom(page,s=>{const e=document.querySelector(s);return Boolean(e&&!e.disabled);},{timeout:8000},selector);
  const e=await page.$(selector);assert.ok(e,'Loaded TikTok upload input is missing');
  try{await e.uploadFile(file);}finally{await e.dispose();}
}
const tests=[];const test=(name,config,run)=>tests.push({name,config,run});
for(let i=0;i<entries.length;i++)for(const phase of ['loading','error','loaded'])test(`Close: ${entries[i][0]} / ${phase}`,{phase},async(page,f)=>{
  const before=await page.evaluate(()=>({url:location.href,length:history.length}));await open(page,i);
  if(phase==='error')await waitText(page,'Synthetic read failed');if(phase==='loaded')await field(page,'Caption',null);
  await close(page);assert.deepEqual(await page.evaluate(()=>({url:location.href,length:history.length})),before);
});
test('Instagram unsaved caption, failed save, saved-version approval',{},async(page,f)=>{
  await openPost(page);await field(page,'Caption','Unsaved Instagram caption');await button(page,'Approve');
  await waitText(page,'Save your changes');assert.equal(f.logs.filter(r=>r.method==='PATCH').length,0);
  f.failSave=true;await button(page,'Save Draft');await waitText(page,'Synthetic save failed');assert.equal(await field(page,'Caption',null),'Unsaved Instagram caption');
  assert.equal(f.post.caption,'Saved Instagram caption');f.failSave=false;await button(page,'Save Draft');await waitText(page,'Saved as a draft.');
  const version=f.post.contentVersion;await button(page,'Approve');await waitText(page,'Approved inside Voom.');
  assert.deepEqual(f.logs.filter(r=>r.body?.action==='approve').at(-1).body,{action:'approve',contentVersion:version});
});
test('Social typed caption survives failed approval; exact caption/version on retry',{kind:'youtube'},async(page,f)=>{
  await open(page);await field(page,'Caption','Exact typed YouTube caption');f.failSave=true;await button(page,'Approve');await waitText(page,'Synthetic save failed');
  assert.equal(await field(page,'Caption',null),'Exact typed YouTube caption');assert.equal(f.draft.status,'draft');f.failSave=false;
  await button(page,'Approve');await waitForDom(page,()=>!Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Approve'));
  const req=f.logs.filter(r=>r.method==='PATCH').at(-1).body;assert.equal(req.caption,'Exact typed YouTube caption');assert.equal(req.decision,'approved');assert.equal(req.contentVersion,1);
});
test('Dubai business midnight/year boundary on Los Angeles device',{kind:'youtube'},async(page,f)=>{
  await page.emulateTimezone('America/Los_Angeles');await open(page);await field(page,'Schedule (optional)','2099-01-01T00:00');
  const saved=page.waitForResponse(r=>r.request().method()==='PATCH');await button(page,'Save draft');await saved;
  assert.equal(f.logs.filter(r=>r.method==='PATCH').at(-1).body.scheduledAt,'2098-12-31T20:00:00.000Z');
});
for(const [name,date,time,message] of [['DST gap','2035-03-11','02:30','does not exist'],['new DST fold','2035-11-04','01:30','occurs twice']])test(name,{timeZone:'America/New_York'},async(page,f)=>{
  await openPost(page);await field(page,'Schedule date',date);await field(page,'Time',time);await button(page,'Save Draft');
  await waitText(page,message);assert.equal(f.logs.filter(r=>r.method==='PATCH').length,0);
});
test('Unchanged later DST occurrence preserves seconds/milliseconds',{timeZone:'America/New_York',post:{scheduledAt:'2035-11-04T06:30:42.123Z'}},async(page,f)=>{
  await page.emulateTimezone('Asia/Dubai');await openPost(page);assert.equal(await field(page,'Time',null),'01:30');
  await button(page,'Save Draft');await waitText(page,'Saved as a draft.');assert.equal(f.logs.filter(r=>r.method==='PATCH').at(-1).body.scheduledAt,'2035-11-04T06:30:42.123Z');
});
test('LinkedIn uses business timezone and explicit consent',{mode:'linkedin'},async(page,f)=>{
  await waitForSelector(page,'#linkedin-schedule');await page.$eval('#linkedin-schedule',e=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'2099-01-01T14:30');e.dispatchEvent(new Event('input',{bubbles:true}));});
  await waitForDom(page,()=>Array.from(document.querySelectorAll('button')).some(e=>e.textContent.trim()==='Approve and schedule'));
  const approval=await button(page,'Approve and schedule',false);assert.equal(await approval.evaluate(e=>e.disabled),true);await approval.dispose();
  const cb=await page.$('input[type=checkbox]');assert.ok(cb);await cb.click();await button(page,'Approve and schedule');await waitText(page,'Fixture saved');
  assert.equal(f.logs.find(r=>r.body?.action==='approve').body.scheduledAt,'2099-01-01T10:30:00.000Z');
});
test('Home/Plan/bell agree after refresh; late reads cannot restore stale counts',{mode:'attention'},async(page,f)=>{
  await waitText(page,'1 item needs your approval');await waitForDom(page,()=>document.querySelector('[data-qa-badge]').textContent==='1');
  f.counts=99;f.holdWorkflow=true;await page.evaluate(()=>window.dispatchEvent(new Event('voom:data-changed')));
  await waitForDom(page,()=>document.body.innerText.includes('Updating Plan attention'));
  await waitNode(()=>f.held.length>=2);
  await page.evaluate(()=>{window.__qa.seenCounts=[];new MutationObserver(()=>{
    const l=Array.from(document.querySelectorAll('[data-qa-plan] div')).find(e=>e.textContent==='Waiting on you');
    window.__qa.seenCounts.push([document.querySelector('[data-qa-badge]')?.textContent,l?.previousElementSibling?.textContent]);
  }).observe(document.body,{subtree:true,childList:true,characterData:true});});
  f.counts=0;f.holdWorkflow=false;await page.evaluate(model=>{window.__qa.setProjection(model);window.dispatchEvent(new Event('voom:data-changed'));},f.projection());
  for(const release of f.held.splice(0))release();
  await waitForDom(page,()=>{const l=Array.from(document.querySelectorAll('[data-qa-plan] div')).find(e=>e.textContent==='Waiting on you');return l&&l.previousElementSibling.textContent==='0'&&document.querySelector('[data-qa-badge]').textContent==='0';});
  assert.equal(await page.$eval('[data-qa-home]',e=>e.innerText.includes('needs your approval')),false);
  assert.equal(await page.$eval('[data-qa-plan]',e=>e.innerText.includes('99')),false);
  assert.equal(await page.evaluate(()=>window.__qa.seenCounts.some(row=>row.includes('99'))),false,'A stale count briefly flashed in the DOM');
});
test('Same-owner refresh retains dirty editor; owner change discards it',{mode:'attention'},async(page,f)=>{
  await open(page);await field(page,'Caption','Private owner A text');await page.evaluate(owner=>window.__qa.auth('TOKEN_REFRESHED',{user:{id:owner}}),A);
  assert.equal(await field(page,'Caption',null),'Private owner A text');
  f.counts=99;f.holdWorkflow=true;await page.evaluate(()=>window.dispatchEvent(new Event('voom:data-changed')));await waitNode(()=>f.held.length>=2);
  f.owner=B;f.counts=0;f.holdWorkflow=false;
  await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.evaluate(owner=>window.__qa.auth('SIGNED_IN',{user:{id:owner}}),B)]);
  await waitForSelector(page,`[data-qa-owner="${B}"]`);assert.equal(await page.$('.voom-m-backdrop'),null);
  for(const release of f.held.splice(0))release();
  assert.equal(await page.evaluate(()=>document.body.innerText.includes('Private owner A text')),false);
  await waitForDom(page,()=>document.querySelector('[data-qa-badge]').textContent==='0');
});
test('Sign-out removes an open editor and old owner state',{},async(page,f)=>{
  await open(page);await field(page,'Caption','Private sign-out text');f.owner=null;
  await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.evaluate(()=>window.__qa.auth('SIGNED_OUT',null))]);
  await waitForSelector(page,'[data-qa-login]');assert.equal(await page.$('.voom-m-backdrop'),null);assert.equal(await page.evaluate(()=>document.body.innerText.includes('Private sign-out text')),false);
});
test('TikTok upload, retained typing, save, reopen and actual playback',{},async(page,f,file)=>{
  await open(page);await field(page,'Caption','Typed during attachment');await upload(page,file);await waitText(page,'Video saved privately.');
  assert.equal(await field(page,'Caption',null),'Typed during attachment');assert.equal(f.confirmations.length,0);
  const saved=page.waitForResponse(r=>r.request().method()==='PATCH');await button(page,'Save draft');await saved;
  await waitForDom(page,()=>Array.from(document.querySelectorAll('button')).some(e=>e.textContent.trim()==='Save draft'&&!e.disabled));
  assert.equal(f.draft.caption,'Typed during attachment');await close(page);await open(page);assert.equal(await field(page,'Caption',null),'Typed during attachment');
  await playable(page);assert.equal(f.uploads,1);assert.equal(f.confirmations.length,0);
});
test('Ambiguous TikTok upload blocks duplicate POST and recovers stored video',{uncertainUpload:true},async(page,f,file)=>{
  await open(page);await field(page,'Caption','Unsaved recovery caption');await upload(page,file);await waitText(page,'Check saved draft');
  assert.equal(await page.$eval('input[aria-label="Upload TikTok video"]',e=>e.disabled),true);assert.equal(f.uploads,1);
  await button(page,'Check saved draft');await waitText(page,'Saved video recovered');assert.equal(await field(page,'Caption',null),'Unsaved recovery caption');
  assert.equal(f.uploads,1);await playable(page);
});
test('TikTok setting changes reset consent; stale response requires renewed review',{staleConsent:true},async(page,f,file)=>{
  await open(page);await upload(page,file);await waitText(page,'Video saved privately.');await button(page,'Post to TikTok…');await waitText(page,'Posting to TikTok as');await playable(page);
  await field(page,'Who can view this video','SELF_ONLY');await check(page,"I've reviewed this video");
  assert.equal(await (await button(page,'Post to TikTok',false)).evaluate(e=>e.disabled),false);
  await check(page,'Comment');assert.equal(await (await button(page,'Post to TikTok',false)).evaluate(e=>e.disabled),true);
  await check(page,"I've reviewed this video");await button(page,'Post to TikTok');await waitText(page,'Draft changed; reopen');
  assert.equal(f.confirmations.length,1);assert.equal(f.confirmations[0].allowComment,true);
  await close(page,true);await close(page);await open(page);await field(page,'Caption',null);
  await button(page,'Post to TikTok…');await waitText(page,'Posting to TikTok as');await playable(page);
  assert.equal(await field(page,'Caption',null),'Newer synthetic caption');
  assert.equal(f.confirmations.length,1,'Reopening must not submit renewed consent');
  assert.equal(await (await button(page,'Post to TikTok',false)).evaluate(e=>e.disabled),true);
  await field(page,'Who can view this video','SELF_ONLY');await check(page,"I've reviewed this video");await button(page,'Post to TikTok');await waitText(page,'Fixture consent saved');
  assert.equal(f.confirmations.length,2);assert.equal(f.confirmations[1].contentVersion,f.draft.contentVersion);
  assert.equal(f.confirmations[1].allowComment,false);assert.equal(f.confirmations[1].consent,true);
});

try {
  server=createServer((req,res)=>{route(req,res).catch(error=>{report.unexpectedRequests.push({error:error.message,path:req.url});json(res,{error:'Fixture assertion failed'},500);});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});origin=`http://127.0.0.1:${server.address().port}`;
  browser=await puppeteer.launch({executablePath:CHROME,headless:true,timeout:20000,userDataDir:path.join(dir,'profile'),
    env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:path.join(dir,'home'),TMPDIR:dir},
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync',
      '--no-first-run','--disable-extensions','--autoplay-policy=no-user-gesture-required','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  console.log(`Candidate ${SHA}; Chrome ${await browser.version()}; fixture ${origin}`);
  async function pageFor(f){
    activeContext=await browser.createBrowserContext();const page=await activeContext.newPage();await page.setViewport({width:1280,height:900});
    await page.setExtraHTTPHeaders({'X-Wave0-Fixture':token,'X-Wave0-Case':f.caseId});await page.setRequestInterception(true);
    page.on('request',req=>{const u=req.url();
      if(u.startsWith(origin+'/api/'))f.requestDiagnostics.push({method:req.method(),url:u,initiator:req.initiator()});
      if(u.startsWith(origin+'/')||u.startsWith('data:')||u.startsWith('blob:'))void req.continue();
      else{report.externalRequests.push({case:f.caseId,url:u,resourceType:req.resourceType(),initiator:req.initiator()});void req.abort('blockedbyclient');}});
    page.on('pageerror',error=>report.browserErrors.push({case:f.caseId,error:error.message}));
    page.on('console',message=>{
      if(!message.text().startsWith('QA_CSP_BLOCKED:'))return;
      const raw=message.text().slice('QA_CSP_BLOCKED:'.length);
      let details;try{details=JSON.parse(raw);}catch{details={blockedURI:raw};}
      report.cspViolations.push({case:f.caseId,...details});
    });
    await page.evaluateOnNewDocument(()=>document.addEventListener('securitypolicyviolation',e=>console.error('QA_CSP_BLOCKED:'+JSON.stringify({
      blockedURI:e.blockedURI,effectiveDirective:e.effectiveDirective,sourceFile:e.sourceFile,
      lineNumber:e.lineNumber,columnNumber:e.columnNumber,disposition:e.disposition,sample:e.sample,
    }))));
    await page.goto(`${origin}/?qa=${f.caseId}${f.mode==='linkedin'?'&draft='+ID:''}`,{waitUntil:'domcontentloaded'});
    await waitForDom(page,()=>window.__qa?.ready&&window.__qa?.authReady,{timeout:12000});return page;
  }
  const generator=newFixture();const generatorPage=await pageFor(generator);const mp4=Buffer.from(await bounded(generatorPage.evaluate(makeMp4),20000,'Local MP4 fixture generation'));
  assert.ok(mp4.length>100&&mp4.length<4*1024*1024);const videoFile=path.join(dir,'synthetic.mp4');writeFileSync(videoFile,mp4);
  await activeContext.close();activeContext=null;cases.delete(generator.caseId);
  for(const t of tests){
    const f=newFixture(t.config);let page;const before={external:report.externalRequests.length,csp:report.cspViolations.length,unexpected:report.unexpectedRequests.length,errors:report.browserErrors.length};
    try {
      page=await pageFor(f);await bounded(t.run(page,f,videoFile),60000,t.name);
      assert.equal(report.externalRequests.length,before.external,'External request attempted');
      assert.equal(report.cspViolations.length,before.csp,'Fixture CSP violation (see source details in report)');
      assert.equal(report.unexpectedRequests.length,before.unexpected,'Unexpected fixture API request');
      assert.equal(report.browserErrors.length,before.errors,'Browser JavaScript error');
      report.results.push({name:t.name,status:'PASS',requests:f.logs});console.log(`PASS ${t.name}`);
    }catch(error){
      report.results.push({name:t.name,status:'FAIL',error:error.message,requests:f.logs});console.error(`FAIL ${t.name}: ${error.message}`);
      if(!page||report.externalRequests.length>before.external||report.cspViolations.length>before.csp||report.unexpectedRequests.length>before.unexpected||report.browserErrors.length>before.errors)throw error;
    }
    finally{
      if(page){try{await page.screenshot({path:path.join(dir,`${String(report.results.length).padStart(2,'0')}.png`)});}catch{}}
      f.deferred.forEach(release=>release());f.held.forEach(release=>release());
      if(activeContext)await activeContext.close();activeContext=null;cases.delete(f.caseId);
    }
  }
  const failed=report.results.filter(r=>r.status!=='PASS').length;
  assert.equal(report.results.length,tests.length);assert.equal(failed,0,`${failed} browser cases failed`);
  assert.equal(report.externalRequests.length,0);assert.equal(report.cspViolations.length,0);assert.equal(report.unexpectedRequests.length,0);assert.equal(report.browserErrors.length,0);
  console.log(`PASS ${tests.length}/${tests.length} isolated real-browser cases. No provider traffic. Live protected-staging integration remains a separate gate.`);
}catch(error){report.fatal=error.message;process.exitCode=1;console.error(`BROWSER QA FAILED/BLOCKED: ${error.message}`);}
finally{
  for(const f of cases.values()){f.deferred.forEach(r=>r());f.held.forEach(r=>r());}
  if(activeContext)await activeContext.close().catch(()=>{});if(browser)await browser.close().catch(()=>{});
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2));console.log(`Evidence: ${dir}/report.json`);
}
