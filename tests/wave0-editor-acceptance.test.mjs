import assert from 'node:assert/strict';import test from 'node:test';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';import * as jsx from 'react/jsx-runtime';
import { editor } from './helpers/editor-harness.mjs';
import { importApp } from './helpers/rendered-surface.mjs';
const {checkSchedule}=await importApp('lib/voom/schedule-guard.ts');
const {editorScheduleInstant}=await importApp('lib/voom/editor-schedule.ts');
const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
const social=(channel='youtube')=>({id:'video-1',channel,kind:channel==='youtube'?'youtube_video':'tiktok_video',title:'Video',caption:'Saved caption',description:'Description',script:[],status:'draft',scheduledAt:null,contentVersion:7,privacy:'unlisted',madeForKids:false,containsSyntheticMedia:false,publishStateLabel:'Draft',asset:null});
for(const status of [200,409,503])test(`social Approve persists exact typed caption or refuses safely (${status})`,async()=>{
  let saved=social();const requests=[];const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:saved.id},async(_url,init={})=>{
    if(!init.body)return response({draft:saved});const body=JSON.parse(init.body);requests.push(body);
    if(status!==200)return response({error:status===409?'Review the latest version.':'Save failed'},status);
    saved={...saved,...body,status:body.decision};return response({draft:saved});
  });await ui.settle();ui.change('Caption','Exact typed social caption ✓');await ui.click('Save and approve');
  assert.equal(requests.length,1);assert.equal(requests[0].caption,'Exact typed social caption ✓');assert.equal(requests[0].decision,'approved');assert.equal(requests[0].contentVersion,7);
  assert.equal(saved.caption,status===200?'Exact typed social caption ✓':'Saved caption');assert.equal(saved.status,status===200?'approved':'draft');assert.equal(ui.field('Caption').props.value,'Exact typed social caption ✓');ui.unmount();
});
const post=(scheduledAt=null,timeZone='Asia/Dubai')=>({id:'post-1',contentVersion:1,timeZone,kind:'instagram_post',typeLabel:'Post',concept:'Title',caption:'Saved',cta:'',hashtags:[],format:'1:1',origin:'own_asset',originLabel:'Own',internalState:'draft',internalStateLabel:'Draft',scheduledAt,visual:null,visualReady:false,mediaBrief:''});
// Wave 2.3 supersedes the Wave 0 "refuse unsaved" rule with the blueprint's "Approve saves first":
// the typed text is saved against the opened version, and only that saved version is approved.
for(const saveStatus of [200,409,503])test(`Instagram Save and approve saves exact typed caption first, then approves only that saved version (${saveStatus})`,async()=>{const requests=[];let saved=post();const ui=editor('components/voom/modals/PostEditorModal.tsx',{postId:saved.id},async(_url,init={})=>{if(!init.method)return response({post:saved});const body=JSON.parse(init.body);requests.push(body);if(body.action==='save'){if(saveStatus!==200)return response({error:saveStatus===409?'This post changed. Refresh and review the latest version.':'Save failed'},saveStatus);saved={...saved,caption:body.caption,contentVersion:2};return response({post:saved});}saved={...saved,status:'approved',internalState:'approved'};return response({post:saved});});await ui.settle();ui.change('Caption','Unsaved Instagram ✓');await ui.click('Save and approve');assert.equal(requests[0].action,'save');assert.equal(requests[0].caption,'Unsaved Instagram ✓');assert.equal(requests[0].contentVersion,1,'saved against the version the owner opened');if(saveStatus===200){assert.equal(requests.length,2);assert.deepEqual(requests[1],{action:'approve',contentVersion:2});}else{assert.equal(requests.length,1,'a failed save approves nothing');assert.equal(saved.status,undefined);assert.equal(ui.field('Caption').props.value,'Unsaved Instagram ✓','typed text is kept');}ui.unmount();});
for(const [instant,zone] of [['2034-12-31T22:30:42.123Z','Asia/Dubai'],['2035-11-04T06:30:42.123Z','America/New_York']])test(`manual Post unchanged save retains exact instant ${instant}`,async()=>{
  let written;const saved=post(instant,zone);const ui=editor('components/voom/modals/PostEditorModal.tsx',{postId:saved.id},async(_url,init={})=>{if(init.body)written=JSON.parse(init.body);return response({post:saved});},zone);await ui.settle();await ui.click('Save Draft');assert.equal(written.scheduledAt,instant);ui.unmount();
});
for(const [date,time,zone,pattern] of [['2035-03-11','02:30','America/New_York',/does not exist/],['2035-11-04','01:30','America/New_York',/occurs twice/],['2035-10-07','02:15','Australia/Lord_Howe',/does not exist/]])test(`shared scheduling guard refuses ${date} ${time} ${zone}`,()=>{const result=checkSchedule({date,time,timeZone:zone,now:new Date('2035-01-01')});assert.equal(result.ok,false);assert.match(result.error,pattern);});
test('new local midnight/year value is business-based; an unchanged fold stays exact but expiration still applies',()=>{
  assert.equal(editorScheduleInstant('2035-01-01T02:30','Asia/Dubai',null),'2034-12-31T22:30:00.000Z');
  const original='2035-11-04T06:30:42.123Z';assert.equal(checkSchedule({date:'2035-11-04',time:'01:30',timeZone:'America/New_York',original,now:new Date('2035-01-01')}).publishAt,original);
  assert.equal(checkSchedule({date:'2035-11-04',time:'01:30',timeZone:'America/New_York',original,now:new Date('2036-01-01')}).ok,false);
});
// Execute the actual JSX open-call expression from each entry point, rather
// than replacing it with a hand-written launcher. Then run its real editor.
const entries=[['Create','components/voom/create/MakeOnePost.tsx'],['Plan','components/voom/operating/PlanItemCard.tsx'],['Calendar','app/app/(shell)/calendar/page.tsx'],['Approvals','components/voom/operating/ApprovalsBoard.tsx'],['Library','components/voom/content/ContentLibrary.tsx'],['content details','components/voom/content/ContentDetailActions.tsx']];
// Wave 2.3: every entry point opens the ONE UnifiedEditor; the real shared
// channel rules must resolve the social (TikTok/YouTube) surface from what the
// entry point passes. Then the real social editor runs.
const {editorSurfaceFrom}=await importApp('lib/voom/editor/channel-rules.ts');
for(const [name,file] of entries)for(const state of ['loading','loaded','error'])test(`${name} entry opens the right social editor; Close dismisses ${state} without history navigation`,async()=>{
  const source=readFileSync(new URL('../'+file,import.meta.url),'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const expressions=[];
  function visit(node){if(ts.isCallExpression(node)&&['open','openModal'].includes(node.expression.getText(ast))&&node.getText(ast).includes('<UnifiedEditor'))expressions.push(node.getText(ast));ts.forEachChild(node,visit);}visit(ast);assert.ok(expressions.length,file);
  assert.doesNotMatch(source,/<(SocialEditorModal|PostEditorModal)\b/,'entry points never pick an editor themselves');
  let opened;function UnifiedEditor(){}
  const context={exports:{},UnifiedEditor,open:n=>opened=n,openModal:n=>opened=n,body:{id:'video-1'},kind:'youtube_video',draftKind:'youtube_video',item:{id:'video-1',draftId:'video-1',editor:'social',channel:'youtube'},event:{item:{draftId:'video-1',editor:'social',channel:'youtube'}},draft:{id:'video-1',draftId:'video-1',channel:'youtube',editor:'social'},id:'video-1',editor:'social',onChanged(){},refresh(){},refreshSnapshot(){},load(){},router:{refresh(){}},require:()=>jsx};
  let chosen=null;
  for(const expression of expressions){opened=undefined;vm.runInNewContext(ts.transpileModule('exports.run=()=>'+expression,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS}}).outputText,context);context.exports.run();
    assert.equal(opened.type,UnifiedEditor);if(editorSurfaceFrom(opened.props)==='social'){chosen=opened;break;}}
  assert.ok(chosen,`${name} can open a TikTok/YouTube draft in the social editor`);assert.equal(chosen.props.draftId,'video-1');
  const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:chosen.props.draftId,onChanged:chosen.props.onChanged},async()=>state==='loading'?new Promise(()=>{}):state==='error'?response({error:'Read failed'},503):response({draft:social()}));if(state!=='loading')await ui.settle();if(state==='loaded')assert.equal(ui.field('Caption').props.value,'Saved caption','the real draft loaded');ui.close();assert.equal(ui.closes,1);assert.equal(ui.backs,0);ui.unmount();
});

for(const device of ['UTC','America/Los_Angeles'])test('LinkedIn schedules in business time on a '+device+' device',async()=>{
 const previous=process.env.TZ;process.env.TZ=device;
 try{
  const saved={id:'linkedin-1',content:'My saved LinkedIn caption',status:'draft',content_version:1,proposed_publish_at:null},requests=[];
  const ui=editor('components/voom/linkedin/LinkedInWorkspace.tsx',{},async(url,init={})=>{
    if(init.body){requests.push(JSON.parse(init.body));return response({message:'Saved safely'});}
    if(url.endsWith('/status'))return response({connection:{id:'connection',memberSub:'member',displayName:'Test owner',configured:true,connected:true}});
    return response({drafts:[saved],queue:[]});
  });await ui.settle();await ui.settle();ui.all().find(n=>n.type==='button'&&ui.text(n)==='My saved LinkedIn caption').props.onClick();ui.render();
  ui.all().find(n=>n.props.id==='linkedin-schedule').props.onChange({target:{value:'2035-01-02T14:30'}});ui.render();
  ui.all().find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});ui.render();
  const approve=ui.all().find(n=>n.type==='button'&&ui.text(n)==='Approve and schedule');assert.equal(Boolean(approve.props.disabled),false);await approve.props.onClick();await ui.settle();assert.equal(requests.length,1);assert.equal(requests[0].scheduledAt,'2035-01-02T10:30:00.000Z');ui.unmount();
 }finally{process.env.TZ=previous;}
});

test('an unchanged later DST occurrence remains future while the first repeated hour is in progress',async()=>{
 const {minScheduleTime}=await importApp('lib/voom/schedule-guard.ts');
 const input={date:'2035-11-04',time:'01:30',timeZone:'America/New_York',original:'2035-11-04T06:30:42.123Z'};
 const firstHour=new Date('2035-11-04T05:45:00Z');assert.equal(checkSchedule({...input,now:firstHour}).publishAt,input.original);
 assert.equal(minScheduleTime(input.date,firstHour,input.timeZone),undefined,'native wall-clock min must not exclude the later occurrence');
 assert.equal(checkSchedule({...input,now:new Date('2035-11-04T06:31:00Z')}).ok,false,'once that exact occurrence expires it is still refused');
});
