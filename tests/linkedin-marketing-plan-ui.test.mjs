/** Synthetic, loopback-only real Chromium checks. No real APIs or credentials. */
import assert from "node:assert/strict";
import test from "node:test";
import { documentFrom, importApp, measureRenderedPages, react, withClientBundle } from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";
const {renderToString}=await import("react-dom/server");
const {createElement:h}=react;
const {PlanWorkspace,PlanOutcomeNotice}=await importApp("components/voom/operating/PlanWorkspace.tsx");
const {LinkedInWorkspace}=await importApp("components/voom/linkedin/LinkedInWorkspace.tsx");
const {ModalProvider}=await importApp("lib/voom/modal.tsx");
const {ModalHost}=await importApp("components/voom/ui/Modal.tsx");
const {VoomProvider}=await importApp("lib/voom/store.tsx");
const fixture=await importApp("tests/helpers/workspace-surfaces.tsx");
const DRAFT="33333333-3333-4333-8333-333333333333";
const item=fixture.planItem({draftId:DRAFT,channel:"linkedin",format:"text",channelLabel:"LinkedIn",contentType:"text",
  contentTypeLabel:"LinkedIn Text Post",concept:"A practical business lesson",caption:"A professional insight for business owners.",
  status:"planned",statusLabel:"Draft — explicit LinkedIn approval required",hasMedia:false,mediaFromMara:false,
  sourcePlanId:"synthetic-plan",sourcePlanItemKey:`${fixture.TODAY}|linkedin_text`,script:[],queueStatus:null});
const snapshot={...fixture.planSnapshot(),selectedChannels:["instagram","tiktok","youtube","linkedin"],items:[item]};
const props={initial:snapshot,channelReadiness:[{channel:"linkedin",connected:false,configured:true}]};
const connection={configured:true,connected:true,id:"44444444-4444-4444-8444-444444444444",memberSub:"synthetic-member",
  displayName:"Synthetic Reviewer",status:"connected",expiresAt:"2099-01-01T00:00:00Z"};
const draft={id:DRAFT,content:item.caption,status:"draft",content_version:1,proposed_publish_at:"2099-01-01T12:00:00Z"};

const words={id:DRAFT,version:1,fingerprint:"synthetic",title:item.concept,caption:item.caption,mediaBrief:"",description:"",script:[],
  channel:"linkedin",reviewed:true,hasMedia:false,imageSupported:false,credits:0,remaining:0,entitled:false};

const bundle=buildClientBundle(`
 import {hydrateRoot} from 'react-dom/client';import {createElement as h} from 'react';
 import {PlanWorkspace} from './components/voom/operating/PlanWorkspace';
 import {LinkedInWorkspace} from './components/voom/linkedin/LinkedInWorkspace';
 import {ModalProvider} from './lib/voom/modal';
 import {ModalHost} from './components/voom/ui/Modal';
 import {VoomProvider} from './lib/voom/store';
 hydrateRoot(document.getElementById('root'),window.__mode==='plan'?h(VoomProvider,{initialBusiness:{timezone:"Asia/Dubai"}},h(ModalProvider,null,h(PlanWorkspace,window.__props),h(ModalHost))):h(VoomProvider,{initialBusiness:{timezone:"Asia/Dubai"}},h(LinkedInWorkspace)));
 window.__hydrated=true;
`);
function before(mode,connected=true){return `
 window.__mode=${JSON.stringify(mode)};window.__props=${JSON.stringify(props)};window.__requests=[];
 history.replaceState(null,'','?draft=${DRAFT}');
 window.fetch=async(input,init={})=>{
  const path=typeof input==='string'?input:input.url;window.__requests.push({path,method:init.method??'GET'});
  if(init.method&&init.method!=='GET')throw new Error('Writes are forbidden in this browser test');
  if(path==='/api/plan/items/${DRAFT}/words')return new Response(JSON.stringify({ownerId:init.headers?.['X-VOOM-Owner'],words:${JSON.stringify(words)}}),{headers:{'Content-Type':'application/json'}});
  if(path==='/api/integrations/linkedin/status')return new Response(JSON.stringify({connection:${JSON.stringify({...connection,connected})}}),{headers:{'Content-Type':'application/json'}});
  if(path==='/api/integrations/linkedin/drafts?draft=${DRAFT}')return new Response(JSON.stringify({drafts:[${JSON.stringify(draft)}],queue:[]}),{headers:{'Content-Type':'application/json'}});
  throw new Error('Unexpected API request in isolated test');
 };
 `;}
async function html(mode){return withClientBundle(await documentFrom(renderToString(h('main',{id:'root',className:'min-w-0 p-4'},
  mode==='plan'?h(VoomProvider,{initialBusiness:{timezone:"Asia/Dubai"}},h(ModalProvider,null,h(PlanWorkspace,props),h(ModalHost))):h(VoomProvider,{initialBusiness:{timezone:"Asia/Dubai"}},h(LinkedInWorkspace))))),bundle);}

test("Marketing Plan shows disconnected LinkedIn text and opens the same draft for explicit review",async()=>{
 const page=await html('plan');
 const results=await measureRenderedPages([1440,320].map(width=>({name:`linkedin-plan-${width}`,html:page,width,height:width===320?640:900,
  onDocumentStart:before('plan',false),screenshot:`/private/tmp/voom-linkedin-plan-${width}.png`,evaluate:`(async()=>{
   await new Promise(r=>setTimeout(r,200));
   const filter=document.getElementById('plan-channel');filter.value='linkedin';filter.dispatchEvent(new Event('change',{bubbles:true}));
   await new Promise(r=>setTimeout(r,50));
   const card=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('A practical business lesson'));
   card.click();await new Promise(r=>setTimeout(r,50));
   const dialog=document.querySelector('[role=dialog]');
   for(let i=0;i<40&&!dialog.innerText.includes('Review LinkedIn draft');i++)await new Promise(r=>setTimeout(r,50));
   const planText=document.body.innerText,dialogText=dialog.innerText;
   [...dialog.querySelectorAll('button')].find(b=>b.textContent.includes('Review LinkedIn draft')).click();
   let editor;for(let i=0;i<40&&!editor;i++){await new Promise(r=>setTimeout(r,50));
     editor=[...document.querySelectorAll('[role=dialog]')].find(d=>d.innerText.includes('I approve this exact saved text'));}
   if(!editor)throw new Error('no LinkedIn editor: '+[...document.querySelectorAll('[role=dialog]')].map(d=>d.innerText).join(' || ')+JSON.stringify(window.__requests));
   const consent=editor.querySelector('input[type=checkbox]');
   const approve=[...editor.querySelectorAll('button,[role=slider]')].find(b=>/approve/i.test(b.textContent+(b.getAttribute('aria-label')??'')));
   return {filter:filter.value,text:planText,dialog:dialogText,editor:editor.innerText,saved:editor.querySelector('textarea').value,
     consent:consent.checked,consentDisabled:consent.disabled,approveDisabled:approve.disabled||approve.getAttribute('aria-disabled')==='true',
     mediaButton:/No video file|Generate with MARA|Make picture/.test(dialogText),
     drafts:window.__requests.filter(r=>r.path.startsWith('/api/integrations/linkedin/drafts')).map(r=>r.path),
     writes:window.__requests.filter(r=>r.method!=='GET')};
 })()`})));
 for(const result of results){
  assert.equal(result.evaluateError,null,JSON.stringify(result.consoleMessages));
  assert.equal(result.evaluate.filter,'linkedin');assert.match(result.evaluate.text,/Your LinkedIn posts stay in the plan\. New ones are added automatically once LinkedIn is connected\./);
  assert.doesNotMatch(result.evaluate.text,/can be planned while disconnected/,'an automated mode never promises disconnected planning');
  assert.match(result.evaluate.dialog,/LinkedIn Text Post/);assert.match(result.evaluate.dialog,/A professional insight for business owners\./);
  // The same saved draft opens in the LinkedIn editor, which says it is public and asks for its own approval.
  assert.deepEqual([...new Set(result.evaluate.drafts)],[`/api/integrations/linkedin/drafts?draft=${DRAFT}`]);assert.equal(result.evaluate.saved,draft.content);
  assert.match(result.evaluate.editor,/Text post · public on your personal LinkedIn profile/);
  assert.match(result.evaluate.editor,/Connect or reconnect LinkedIn on the LinkedIn page before approving\./);
  assert.equal(result.evaluate.consent,false);assert.equal(result.evaluate.consentDisabled,true);assert.equal(result.evaluate.approveDisabled,true);
  assert.equal(result.evaluate.mediaButton,false);assert.deepEqual(result.evaluate.writes,[]);
  assert.ok(result.documentScrollWidth<=result.innerWidth+1,JSON.stringify(result.overflowing));
  assert.deepEqual(result.consoleMessages.filter(m=>m.level==='error'||m.level==='exception'),[]);
 }
});

test("the disconnected notices match what each mode does and never suggest that posts were lost",()=>{
 const manual=renderToString(h(ModalProvider,null,h(PlanWorkspace,{...props,initial:{...props.initial,mode:'manual'}})));
 assert.match(manual,/LinkedIn ideas can be planned while disconnected/);
 const notice=renderToString(h(PlanOutcomeNotice,{error:'',outcome:{state:'no_connected_social_channels',added:0,horizonStart:null,horizonEnd:null,addedChannelFormats:[]}}));
 assert.match(notice,/Nothing new was planned: none of your channels is connected/);
 assert.match(notice,/posts already in your plan are still here/);assert.match(notice,/href="\/app\/connections"/);
});

test("LinkedIn draft deep link loads saved text and future time without implicitly granting consent",async()=>{
 const page=await html('linkedin');
 const results=await measureRenderedPages([true,false].map(connected=>({name:`linkedin-review-${connected}`,html:page,width:390,height:844,
  onDocumentStart:before('linkedin',connected),screenshot:`/private/tmp/voom-linkedin-review-${connected}.png`,evaluate:`(async()=>{
   await new Promise(r=>setTimeout(r,250));
   const approve=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Approve and'));
   const consent=document.querySelector('input[type=checkbox]');
   const initial={text:document.getElementById('linkedin-text').value,consent:consent.checked,disabled:approve.disabled,schedule:document.getElementById('linkedin-schedule').value};
   if(!consent.disabled){consent.click();await new Promise(r=>setTimeout(r,50));}
   return {initial,enabledAfterConsent:!approve.disabled,body:document.body.innerText,writes:window.__requests.filter(r=>r.method!=='GET')};
 })()`})));
 for(const [index,result] of results.entries()){
  assert.equal(result.evaluateError,null,JSON.stringify(result.consoleMessages));
  assert.equal(result.evaluate.initial.text,draft.content);assert.equal(result.evaluate.initial.consent,false);
  assert.equal(result.evaluate.initial.disabled,true);assert.equal(result.evaluate.initial.schedule,'2099-01-01T16:00');
  assert.equal(result.evaluate.enabledAfterConsent,index===0);assert.deepEqual(result.evaluate.writes,[]);
  if(index===1)assert.match(result.evaluate.body,/Connect or reconnect LinkedIn before approving/);
  assert.ok(result.documentScrollWidth<=result.innerWidth+1,JSON.stringify(result.overflowing));
  assert.deepEqual(result.consoleMessages.filter(m=>m.level==='error'||m.level==='exception'),[]);
 }
});
