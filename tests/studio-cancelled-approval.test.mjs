import {existsSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importApp } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';
import { Script, runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const {readinessChecks}=await importApp('lib/voom/create-readiness.ts');
const {CreatePreview}=await importApp('components/voom/create/CreatePreview.tsx');
const {CreateSchedule}=await importApp('components/voom/create/CreateSchedule.tsx');
const {ModalProvider}=await importApp('lib/voom/modal.tsx');
const draft=status=>({id:status,contentVersion:7,timeZone:'Asia/Dubai',editor:'post',kind:'instagram_post',channel:'instagram',
 typeLabel:'Instagram Post',title:'Synthetic Studio post',caption:'Saved caption',description:null,hashtags:[],format:'1:1',
 previewUrl:null,mimeType:'image/png',mediaName:'synthetic.png',mediaReady:true,status,scheduledAt:null,
 privacy:null,madeForKids:null,tiktokPrivacy:null,tiktokConsent:false});
for(const status of ['rejected','draft','approved'])test(`Studio readiness and saved page markup: ${status}`,()=>{
 const record=draft(status),checks=readinessChecks(record);
 assert.equal(checks.every(c=>c.ok),status!=='rejected');
 for(const Component of [CreatePreview,CreateSchedule]){
  const html=renderToStaticMarkup(React.createElement(ModalProvider,null,React.createElement(Component,{draft:record,connected:true,checks})));
  if(status==='rejected'){
   assert.match(html,/Approval cancelled/);assert.match(html,/Create a new post/);
   assert.doesNotMatch(html,/Ready to approve|All 5 readiness checks passed|Owner — scheduling approves/);
   if(Component===CreatePreview){assert.doesNotMatch(html,/Continue to schedule/);assert.match(html,/Edit caption and media/);}
   else assert.match(html,/Save changes/);
  }else{
   assert.doesNotMatch(html,/Approval cancelled/);
   assert.match(html,Component===CreatePreview?/Ready to approve/:/All 5 readiness checks passed/);
  }
 }
 assert.equal(record.status,status,'rendering never changes persisted approval state');
});

// Execute the real Schedule handlers with controlled hooks and synthetic I/O.
const scheduling=await importApp('lib/voom/create-scheduling.ts');
const scheduleGuard=await importApp('lib/voom/schedule-guard.ts');
const timezone=await importApp('lib/voom/timezone.ts');
const readiness=await importApp('lib/voom/create-readiness.ts');
for(const status of ['rejected','draft','approved'])test(`Studio Schedule handlers preserve ${status} authority and save access`,async()=>{
 const record=draft(status),calls=[],slots=[];let cursor=0,tree;
 // Even accidentally stale readiness props cannot enable cancelled approval.
 const props={draft:record,connected:true,checks:readinessChecks({...record,status:'draft'})};
 const source=ts.transpileModule(readFileSync(new URL('../components/voom/create/CreateSchedule.tsx',import.meta.url),'utf8'),{
  fileName:'CreateSchedule.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText;
 const exports={};const routes=[];
 runInNewContext(source,{exports,Date,Intl,Event,window:{dispatchEvent(){}},
  fetch:async(url,opts)=>{const body=JSON.parse(opts.body);calls.push(body);return {ok:true,json:async()=>({post:{contentVersion:8},scheduled:true})};},
  require(name){
   if(name==='react/jsx-runtime')return jsx;
   if(name==='react')return {useEffect(){},useRef(initial){return {current:initial};},useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],v=>{slots[i]=v;}];}};
   if(name==='next/navigation')return {useRouter:()=>({push:p=>routes.push(p)})};
   if(name.endsWith('/modal'))return {useModal:()=>({open(){}})};
   if(name.endsWith('/create-readiness'))return readiness;
   if(name.endsWith('/create-scheduling'))return scheduling;
   if(name.endsWith('/schedule-guard'))return scheduleGuard;
   if(name.endsWith('/timezone'))return timezone;
   if(name.endsWith('/cx'))return {cx:(...values)=>values.filter(Boolean).join(' ')};
   return new Proxy({BTN:{}},{get:(obj,key)=>obj[key]??(()=>null)});
  }});
 const render=()=>{cursor=0;tree=exports.CreateSchedule(props);};
 const all=n=>Array.isArray(n)?n.flatMap(all):n?.props?[n,...all(n.props.children)]:[];
 const text=n=>Array.isArray(n)?n.map(text).join(''):n?.props?text(n.props.children):typeof n==='string'?n:'';
 const button=label=>all(tree).find(n=>n.type==='button'&&text(n).trim()===label);
 render();const at=new Date(Date.now()+86400000).toISOString();
 const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at)).replace(' ','T');
 all(tree).find(n=>n.props.type==='datetime-local').props.onChange({target:{value:parts}});render();
 assert.equal(button('Schedule post').props.disabled,status==='rejected');
 await button('Schedule post').props.onClick();await new Promise(r=>setTimeout(r,0));render();
 if(status==='rejected'){
  assert.equal(calls.length,0,'cancelled handler refuses even direct invocation');
  await button('Save changes').props.onClick();await new Promise(r=>setTimeout(r,0));
  assert.equal(calls.length,1);assert.deepEqual(Object.keys(calls[0]).sort(),['contentVersion','scheduledAt']);
  assert.deepEqual(routes,['/app/content/rejected']);
 }else{
  assert.equal(calls.length,2);assert.deepEqual(calls[1],{action:'approve',contentVersion:8});
 }
 assert.equal(record.status,status,'no client conversion to an approvable draft');
});

const bundle=buildClientBundle(`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {ModalProvider} from './lib/voom/modal';
 import {CreatePreview} from './components/voom/create/CreatePreview';
 import {CreateSchedule} from './components/voom/create/CreateSchedule';
 import {readinessChecks} from './lib/voom/create-readiness';
 const id=location.pathname.split('/')[3];
 fetch('/fixture/'+id).then(r=>r.json()).then(draft=>{
  const Component=location.pathname.endsWith('/schedule')?CreateSchedule:CreatePreview;
  createRoot(document.querySelector('#root')).render(<ModalProvider><Component draft={draft} connected={true} checks={readinessChecks(draft)}/></ModalProvider>);
 });
`);
test('Studio cancelled approval browser fixture prepares',()=>{new Script(bundle);});

// Data URLs embed their bytes; only SVG image resources bypass the network guard.
const isInlineSvgImage=(url,type)=>type==='image' && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(url);
test('Studio network request classification permits only inline SVG images',()=>{
 const svg='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
 assert.equal(isInlineSvgImage(svg,'image'),true);
 for(const url of ['https://external.example/image.svg','http://external.example/api','data:text/html;base64,PHNjcmlwdD4=','data:image/svg+xml;base64,invalid!']){
  assert.equal(isInlineSvgImage(url,'image'),false,url);
 }
 assert.equal(isInlineSvgImage(svg,'script'),false);
});

const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('Studio real browser: cancelled state survives save, reload and navigation; draft/approved schedule normally',
 {skip:!existsSync(CHROME)&&'Google Chrome is not installed'},async t=>{
 const records=Object.fromEntries(['rejected','draft','approved'].map(s=>[s,draft(s)])),mutations=[],unexpected=[];
 const server=createServer(async(req,res)=>{
  const reply=(body,type='application/json',status=200)=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
  if(req.url==='/bundle.js')return reply(bundle,'text/javascript');
  if(req.url==='/favicon.ico')return reply('','text/plain',204);
  if(req.url.startsWith('/app/studio/')){
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'");
   return reply('<div id="root"></div><script src="/bundle.js"></script>','text/html');
  }
  if(req.url.startsWith('/fixture/'))return reply(JSON.stringify(records[req.url.split('/').at(-1)]));
  if(req.url.startsWith('/api/posts/')&&req.method==='PATCH'){
   const id=req.url.split('/').at(-1);let body='';for await(const chunk of req)body+=chunk;
   const input=JSON.parse(body);mutations.push({id,...input});
   if(input.action==='approve'){
    assert.notEqual(id,'rejected','cancelled records never request approval');
    assert.equal(input.contentVersion,records[id].contentVersion);
    records[id].status='approved';return reply(JSON.stringify({scheduled:true,post:records[id]}));
   }
   assert.equal(input.contentVersion,records[id].contentVersion);
   records[id]={...records[id],scheduledAt:input.scheduledAt,contentVersion:records[id].contentVersion+1};
   return reply(JSON.stringify({post:records[id]}));
  }
  unexpected.push(req.url);reply('{}','application/json',404);
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 // One ordered cleanup: a failed step here must never leave Chrome or the server running.
 let browser,directory;
 t.after(async()=>{
  try{await browser?.close();}finally{
   await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
   if(directory)await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
 });
 directory=await mkdtemp(path.join(tmpdir(),'voom-studio-'));
 browser=await puppeteer.launch({executablePath:CHROME,headless:true,
  timeout:20000,userDataDir:path.join(directory,'profile'),args:['--no-sandbox','--disable-background-networking','--disable-extensions']});
 const tab=await browser.newPage(),errors=[],external=[],violations=[];
 tab.on('pageerror',e=>errors.push(e.message));await tab.setRequestInterception(true);
 const origin=`http://127.0.0.1:${server.address().port}`;
 tab.on('request',r=>{if(r.url().startsWith(origin+'/')||isInlineSvgImage(r.url(),r.resourceType()))void r.continue();else{external.push(r.url());void r.abort();}});
 await tab.exposeFunction('recordCsp',detail=>violations.push(detail));
 await tab.evaluateOnNewDocument(()=>document.addEventListener('securitypolicyviolation',e=>window.recordCsp({directive:e.effectiveDirective,blocked:e.blockedURI})));
 const wait=async check=>{const end=Date.now()+5000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}assert.fail('Studio browser did not settle');};
 const click=async text=>tab.evaluate(text=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(text));if(!b)throw Error('Missing '+text);b.click();},text);
 for(const status of ['rejected','draft','approved']){
  await tab.goto(`${origin}/app/studio/${status}`);await wait(()=>tab.$('#preview-title'));
  assert.equal(await tab.evaluate(()=>document.body.textContent.includes('Approval cancelled')),status==='rejected');
  assert.equal(await tab.evaluate(()=>!![...document.querySelectorAll('a')].find(a=>a.textContent.includes('Continue to schedule'))),status!=='rejected');
  if(status==='rejected'){
   assert.equal(await tab.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Edit caption and media')).disabled),false);
  }
  await tab.goto(`${origin}/app/studio/${status}/schedule`);
  await wait(()=>tab.evaluate(()=>!!document.querySelector('input[type=datetime-local]')?.value));
  const scheduleDisabled=()=>tab.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Schedule post')).disabled);
  assert.equal(await scheduleDisabled(),status==='rejected');
  if(status==='rejected'){
   await click('Schedule post');assert.equal(mutations.length,0);
   await click('Save changes');await wait(()=>mutations.length===1);
   assert.equal(records.rejected.status,'rejected');assert.equal(mutations[0].action,undefined);
   await tab.reload();await wait(()=>tab.$('input[type=datetime-local]'));
   assert.equal(await scheduleDisabled(),true);
   assert.equal(await tab.evaluate(()=>document.body.textContent.includes('All 5 readiness checks passed')),false);
   await tab.goto(`${origin}/app/studio/rejected`);await wait(()=>tab.$('#preview-title'));
   assert.equal(await tab.evaluate(()=>document.body.textContent.includes('Approval cancelled')),true);
  }else{
   await click('Schedule post');await wait(()=>tab.$('#scheduled-title'));
   const calls=mutations.filter(m=>m.id===status);assert.equal(calls.length,2);
   assert.equal(calls[1].action,'approve');assert.equal(calls[1].contentVersion,calls[0].contentVersion+1);
  }
 }
 assert.deepEqual({errors,external,unexpected,violations},{errors:[],external:[],unexpected:[],violations:[]});
});
