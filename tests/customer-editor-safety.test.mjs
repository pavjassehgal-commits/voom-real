import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const schedule = await importApp('lib/voom/editor-schedule.ts');
const timezone = await importApp('lib/voom/timezone.ts');
const postCore = await importApp('lib/post/core.ts');
const creditCosts = await importApp('lib/billing/credits.ts');
const tiktokSettings = await importApp('lib/tiktok/post-settings.ts');
const tiktokPublishing = await importApp('lib/tiktok/publishing.ts');
const scheduleGuard = await importApp('lib/voom/schedule-guard.ts');
const { checkScheduleInstant } = scheduleGuard;

// Run the real component and event handlers with controlled hooks and I/O.
// This deliberately does not claim DOM/browser coverage. Hook state, effect
// dependencies and cleanup persist across renders; every network call is fake.
function editor(file, props, fetch, timeZone = 'Asia/Dubai') {
  const slots = [], effects = [], cleanups = [];
  let cursor = 0, closes = 0, backs = 0;
  const same = (a,b) => a && b && a.length === b.length && a.every((v,i) => Object.is(v,b[i]));
  const hooks = {
    useRef(initial) { const i=cursor++; if (!(i in slots)) slots[i]={current:initial}; return slots[i]; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps,deps)) slots[i] = {fn,deps};
      return slots[i].fn;
    },
    useMemo(fn,deps) {
      const i=cursor++;
      if (!slots[i] || !same(slots[i].deps,deps)) slots[i]={value:fn(),deps};
      return slots[i].value;
    },
    useEffect(fn,deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i],deps)) {
        slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); });
      }
    },
  };
  const components = new Map();
  function stub(name) {
    if (!components.has(name)) components.set(name, function Component() {});
    return components.get(name);
  }
  const generic = new Proxy({}, {get: (_,name) => stub(name)});
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL('../' + file, import.meta.url),'utf8'), {
    fileName: file, compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(source, {
    exports, require(name) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return jsx;
      if (name.endsWith('/modal')) return {useModal:()=>({close:()=>closes++})};
      if (name.endsWith('/store')) return {useVoomState:()=>({timeZone})};
      if (name.endsWith('/editor-schedule')) return schedule;
      if (name.endsWith('/timezone')) return timezone;
      if (name.endsWith('/post/core')) return postCore;
      if (name.endsWith('/billing/credits')) return creditCosts;
      if (name.endsWith('/post-settings')) return tiktokSettings;
      if (name.endsWith('/publishing')) return tiktokPublishing;
      if (name.endsWith('/schedule-guard')) return {...scheduleGuard,isPastInstant:()=>false};
      return generic;
    }, fetch, Date, Intl, console, AbortController, Event, crypto:{randomUUID:()=>"11111111-1111-4111-8111-111111111111"},
    window:{setTimeout,clearTimeout,dispatchEvent(){},history:{back(){backs++;}}},
  });
  const Component = Object.values(exports)[0];
  let tree;
  function render() { cursor=0; tree=Component(props); while(effects.length) effects.shift()(); return tree; }
  function all(node) {
    if (!arguments.length) node=tree;
    if (Array.isArray(node)) return node.flatMap(n=>all(n));
    if (!node || typeof node !== 'object' || !node.props) return [];
    return [node,...all(node.props.children)];
  }
  function text(node) {
    if (!arguments.length) node=tree;
    if (Array.isArray(node)) return node.map(n=>text(n)).join('');
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    return typeof node === 'object' ? text(node.props?.children) : String(node);
  }
  function button(label) { render(); return all().find(n=>n.type===stub('Btn') && text(n).trim()===label); }
  function field(label) {
    render(); const wrapper=all().find(n=>n.type===stub('Field') && n.props.label===label);
    assert.ok(wrapper,'field '+label); return all(wrapper).find(n=>n.type===stub('Input') || n.type===stub('Textarea') || n.type==='select');
  }
  render();
  return {render,all,text,button,field,
    change(label,value) {field(label).props.onChange({target:{value}}); render();},
    async click(label) { const b=button(label); assert.ok(b,'button '+label); if(!b.props.disabled) await b.props.onClick(); await new Promise(r=>setTimeout(r,10)); render(); },
    async settle() { await new Promise(r=>setTimeout(r,10)); render(); },
    close() { render(); all().find(n=>n.type===stub('ModalHead')).props.onClose(); },
    unmount() {cleanups.forEach(fn=>fn?.());},
    get closes(){return closes;}, get backs(){return backs;},
  };
}
const campaign = (overrides={}) => ({id:'email-1',kind:'email',name:'Newsletter',objective:'Update',audience:'Subscribers',audience_id:null,
  subject:'Saved subject',preview_text:'Saved preview',content:'Saved body',cta_url:'https://example.com',
  proposed_send_at:'2035-01-01T22:30:42.123Z',status:'draft',...overrides});
const response = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
function emailFixture(initial=campaign()) {
  let stored=structuredClone(initial), failSave=false, release=null, hold=false, saveResponse=null;
  const requests=[];
  const delivery={state:'ready',canSend:true,provider:{configured:true,label:'Test'},recipient:{contact:'test@example.com'},sendsSummary:{total:0}};
  const fetch=async(url,init={})=>{
    const body=init.body && JSON.parse(init.body); requests.push({url,method:init.method??'GET',body});
    if(url==='/api/voom/audiences') return response({audiences:[{id:'audience-1',name:'Audience one'}]});
    if(url.includes('/eligibility')) return response({});
    if(url.endsWith('/delivery')) return response({delivery});
    if(url.endsWith('/preview')) return response({preview:{subject:body.subject,text:body.content,html:'<p>Preview</p>'}});
    if(init.method==='PATCH' || url==='/api/voom/campaigns' && init.method==='POST') {
      if(hold) await new Promise(r=>{release=r;});
      if(saveResponse) return typeof saveResponse === "function" ? saveResponse() : saveResponse;
      if(failSave) return response({error:'Save failed'},503);
      stored={...stored,id:stored.id??'email-new',name:body.name,objective:body.objective,audience:body.audience,
        audience_id:body.audienceId,subject:body.subject,preview_text:body.previewText,content:body.content,
        cta_url:body.ctaUrl,proposed_send_at:body.proposedSendAt,status:'draft'};
      return response({campaign:stored});
    }
    if(init.method==='POST') {stored={...stored,status:body.action==='approve'?'approved':'draft'};return response({campaign:stored});}
    throw Error('Unexpected request '+url);
  };
  return {fetch,requests,get stored(){return stored;},set fail(value){failSave=value;},set saveResponse(value){saveResponse=value;},set hold(value){hold=value;},release(){release();},
    open(){return editor('components/voom/modals/CampaignEditorModal.tsx',{campaign:structuredClone(stored)},fetch);}};
}

test('email: every saved field and recipient mode blocks approval while dirty, and reverting restores it',async()=>{
  const f=emailFixture();const ui=f.open();await ui.settle();
  assert.equal(Boolean(ui.button('Approve for send').props.disabled),false);
  for(const [label,value] of [['Campaign name','New name'],['Objective','New objective'],['Audience','New audience'],
    ['Subject line','New subject'],['Preview text','New preview'],['Body / content','New body'],['CTA destination (button link)','https://changed.example'],
    ['Proposed date','2035-01-03'],['Proposed time','03:45']]) {
    const original=ui.field(label).props.value; ui.change(label,value);
    assert.equal(ui.button('Approve for send').props.disabled,true,label);
    await ui.button('Approve for send').props.onClick();ui.render();assert.match(ui.text(),/Save your changes → review the saved email → Approve\/Send/);
    ui.change(label,original);assert.equal(Boolean(ui.button('Approve for send').props.disabled),false,label+' reverted');
  }
  ui.all().find(n=>n.type==='button' && ui.text(n)==='Audience').props.onClick();ui.render();
  assert.equal(ui.button('Approve for send').props.disabled,true);
  ui.change('Audience','audience-1');assert.equal(ui.button('Approve for send').props.disabled,true);
  assert.equal(f.requests.filter(r=>r.method!=='GET').length,0);ui.unmount();
});

test('email: a failed save retains typing and blocks approval; successful save requires a separate approval',async()=>{
  const f=emailFixture();const ui=f.open();await ui.settle();ui.change('Subject line','New subject');f.fail=true;
  await ui.click('Save draft');assert.match(ui.text(),/Voom couldn.t save that draft. Please retry/);assert.doesNotMatch(ui.text(),/Save failed/);assert.equal(ui.field('Subject line').props.value,'New subject');
  assert.equal(ui.button('Approve for send').props.disabled,true);assert.equal(f.stored.subject,'Saved subject');
  f.fail=false;await ui.click('Save draft');assert.equal(f.stored.subject,'New subject');assert.equal(f.stored.status,'draft');
  assert.equal(Boolean(ui.button('Approve for send').props.disabled),false);
  assert.equal(f.requests.filter(r=>r.body?.action==='approve').length,0);
  await ui.click('Approve for send');assert.equal(f.stored.status,'approved');
  assert.equal(f.requests.filter(r=>r.body?.action==='approve').length,1);ui.unmount();
});

test('email: edits made during an in-flight save stay dirty after its response',async()=>{
  const f=emailFixture();const ui=f.open();await ui.settle();ui.change('Subject line','First edit');f.hold=true;
  const saving=ui.click('Save draft');ui.change('Subject line','Second edit');f.release();await saving;
  assert.equal(f.stored.subject,'First edit');assert.equal(ui.field('Subject line').props.value,'Second edit');
  assert.equal(ui.button('Approve for send').props.disabled,true);ui.unmount();
});

test('email: closing/reopening discards only unsaved typing; saved edits reopen clean',async()=>{
  const f=emailFixture();let ui=f.open();await ui.settle();ui.change('Body / content','Unsaved body');ui.close();assert.equal(ui.closes,1);ui.unmount();
  ui=f.open();await ui.settle();assert.equal(ui.field('Body / content').props.value,'Saved body');
  ui.change('Body / content','Saved replacement');await ui.click('Save draft');ui.close();ui.unmount();
  ui=f.open();await ui.settle();assert.equal(ui.field('Body / content').props.value,'Saved replacement');assert.equal(Boolean(ui.button('Approve for send').props.disabled),false);ui.unmount();
});

for(const audience of [false,true]) test(`email: dirty ${audience?'audience':'single-recipient'} Send is blocked; clean explicit Send remains available`,async()=>{
  const f=emailFixture(campaign({status:'approved',...(audience?{audience_id:'audience-1'}:{})}));const ui=f.open();await ui.settle();
  const send=audience?'Send approved email to audience':'Send approved email';
  assert.equal(Boolean(ui.button(send).props.disabled),false);ui.change('Subject line','Unsaved subject');
  assert.equal(ui.button(send).props.disabled,true);await ui.button(send).props.onClick();ui.render();
  assert.equal(f.requests.filter(r=>r.method==='POST').length,0);
  ui.change('Subject line','Saved subject');await ui.click(send);assert.equal(f.requests.filter(r=>r.url.endsWith('/delivery')&&r.method==='POST').length,1);ui.unmount();
});

for(const device of ['UTC','America/Los_Angeles']) test(`timezones: unchanged instants round-trip across DST, midnight/year boundaries on ${device} device`,()=>{
  const previous=process.env.TZ;process.env.TZ=device;
  try {
    for(const [zone,instant,input] of [
      ['Asia/Dubai','2034-12-31T22:30:42.123Z','2035-01-01T02:30'],
      ['America/New_York','2035-03-11T06:30:42Z','2035-03-11T01:30'],
      ['America/New_York','2035-03-11T07:30:42Z','2035-03-11T03:30'],
      ['America/New_York','2035-11-04T05:30:00Z','2035-11-04T01:30'],
      ['America/New_York','2035-11-04T06:30:00Z','2035-11-04T01:30'],
    ]) {
      assert.equal(schedule.editorScheduleInput(instant,zone),input);
      assert.equal(schedule.editorScheduleInstant(input,zone,instant),instant);
    }
    assert.equal(schedule.editorScheduleInstant('2035-01-01T02:30','Asia/Dubai',null),'2034-12-31T22:30:00.000Z');
    assert.throws(()=>schedule.editorScheduleInstant('2035-03-11T02:30','America/New_York',null),/does not exist/);
    assert.throws(()=>schedule.editorScheduleInstant('2035-02-30T12:00','Asia/Dubai',null),/valid calendar date/);
  } finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});

test('unchanged expired time is preserved by conversion but still rejected by the existing expiration guard',()=>{
  const original='2026-01-01T00:00:42.123Z';
  const converted=schedule.editorScheduleInstant(schedule.editorScheduleInput(original,'Asia/Dubai'),'Asia/Dubai',original);
  assert.equal(converted,original);assert.equal(checkScheduleInstant(converted,new Date('2026-11-27T10:00:00Z'),'Asia/Dubai').ok,false);
});

for(const state of ['loading','success','error']) test(`social editor: header Close dismisses ${state} state without history navigation`,async()=>{
  const fetch=async()=>state==='loading'?new Promise(()=>{}):state==='error'?response({error:'Read failed'},503):response({draft:socialDraft()});
  const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:'video-1'},fetch);
  if(state!=='loading')await ui.settle();ui.close();assert.equal(ui.closes,1);assert.equal(ui.backs,0);ui.unmount();
});
function socialDraft(){return {id:'video-1',channel:'youtube',kind:'youtube_video',title:'Video',caption:'Caption',description:'Description',script:[],status:'draft',
  scheduledAt:'2034-12-31T22:30:42.123Z',contentVersion:7,privacy:'unlisted',madeForKids:false,publishStateLabel:'Draft',asset:null};}

test('social editor: displayed business time and unchanged save retain exact instant and reviewed version',async()=>{
  const original=socialDraft(),requests=[];
  const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:original.id},async(url,init={})=>{
    if(init.body) requests.push(JSON.parse(init.body));return response({draft:original});
  });await ui.settle();assert.equal(ui.field('Schedule (optional)').props.value,'2035-01-01T02:30');
  await ui.click('Save draft');assert.equal(requests[0].scheduledAt,original.scheduledAt);assert.equal(requests[0].contentVersion,7);
  ui.change('Schedule (optional)','2035-01-02T02:30');await ui.click('Save draft');assert.equal(requests[1].scheduledAt,'2035-01-01T22:30:00.000Z');ui.unmount();
});

test('email editor: business time display and unchanged save retain seconds/milliseconds',async()=>{
  const f=emailFixture(campaign({proposed_send_at:'2034-12-31T22:30:42.123Z'}));const ui=f.open();await ui.settle();
  assert.equal(ui.field('Proposed date').props.value,'2035-01-01');assert.equal(ui.field('Proposed time').props.value,'02:30');
  await ui.click('Save draft');assert.equal(f.requests.find(r=>r.method==='PATCH').body.proposedSendAt,'2034-12-31T22:30:42.123Z');ui.unmount();
});

test('saved calendar detail: date, year and time use business timezone rather than a hardcoded zone',async()=>{
  const ui=editor('components/voom/modals/SavedCalendarDetailModal.tsx',{itemId:'item-1'},async()=>response({item:{
    title:'Saved item',channel:'Instagram',content:'Saved',publishAt:'2035-01-01T01:30:00Z',status:'draft',createdAt:'2035-01-01T01:30:00Z',updatedAt:'2035-01-01T01:30:00Z',
  }}),'America/New_York');await ui.settle();assert.match(ui.text(),/31 December 2034/);assert.match(ui.text(),/8:30 PM/);assert.match(ui.text(),/America\/New_York/);ui.unmount();
});

test('TikTok inner sheet Close returns to the editor and does not dismiss the outer modal',async()=>{
  const draft={...socialDraft(),channel:'tiktok',kind:'tiktok_video',asset:{displayName:'clip.mp4',mimeType:'video/mp4'},tiktokPost:null};
  const ui=editor('components/voom/modals/SocialEditorModal.tsx',{draftId:draft.id},async()=>response({draft}));await ui.settle();
  await ui.click('Post to TikTok…');const title=ui.all().find(n=>n.props.title==='Post to TikTok');assert.ok(title);title.props.onClose();ui.render();
  assert.equal(ui.closes,0);assert.equal(ui.backs,0);assert.ok(ui.button('Post to TikTok…'));ui.unmount();
});


test('the real app provider supplies the stored business timezone and the established default', async()=>{
  const {VoomProvider,useVoomState}=await importApp('lib/voom/store.tsx');
  function Probe(){return react.createElement('span',null,useVoomState().timeZone);}
  for(const [stored,expected] of [['America/New_York','America/New_York'],[null,'Asia/Dubai'],['invalid/zone','Asia/Dubai']]) {
    const html=renderToStaticMarkup(react.createElement(VoomProvider,{initialDisplayName:null,initialEmail:null,initialBusiness:{timezone:stored}},react.createElement(Probe)));
    assert.equal(html,`<span>${expected}</span>`);
  }
});

for (const [kind,makeResponse] of [
  ['server detail',()=>response({error:'SQLSTATE 08006: secret internal server detail'},503)],
  ['HTML body',()=>new Response('<html>private proxy diagnostics</html>',{status:502})],
  ['malformed JSON',()=>new Response('{private parser payload',{status:200})],
  ['transport exception',()=>{throw new Error('private transport credentials and diagnostics');}],
]) test(`email save: ${kind} is hidden while dirty edits stay protected`,async()=>{
  const f=emailFixture(),ui=f.open();await ui.settle();ui.change('Subject line','Unsaved subject');
  f.saveResponse=makeResponse;await ui.click('Save draft');
  assert.match(ui.text(),/Voom couldn.t save that draft. Please retry/);
  assert.doesNotMatch(ui.text(),/SQLSTATE|private|SyntaxError|Unexpected token|credentials|<html>/);
  assert.equal(ui.field('Subject line').props.value,'Unsaved subject');assert.equal(ui.button('Approve for send').props.disabled,true);ui.unmount();
});

test('email save: validation statuses use controlled copy and local date validation stays helpful',async()=>{
  const f=emailFixture(),ui=f.open();await ui.settle();ui.change('Subject line','New subject');
  f.saveResponse=()=>response({error:'<html>untrusted status details</html>'},422);await ui.click('Save draft');
  assert.match(ui.text(),/Choose a valid future send time in your business timezone/);assert.doesNotMatch(ui.text(),/untrusted|<html>/);
  const requests=f.requests.length;ui.change('Proposed date','2035-02-30');await ui.click('Save draft');
  assert.match(ui.text(),/Choose a valid calendar date/);assert.equal(f.requests.length,requests);ui.unmount();
});

test('email preview labels unsaved, saved draft and approved copies, and invalidates earlier previews after edits/save',async()=>{
  const f=emailFixture(),ui=f.open();await ui.settle();
  assert.doesNotMatch(ui.text(),/The exact email the next send produces/);
  await ui.click('Preview email');assert.match(ui.text(),/Saved draft preview — review before approving/);
  ui.change('Subject line','Unsaved preview subject');assert.match(ui.text(),/Earlier preview/);
  await ui.click('Preview email');assert.match(ui.text(),/Unsaved preview — not approved or ready to send/);
  assert.equal(f.stored.subject,'Saved subject');assert.equal(f.stored.status,'draft');
  await ui.click('Save draft');assert.match(ui.text(),/Earlier preview/);
  await ui.click('Preview email');assert.match(ui.text(),/Saved draft preview/);
  await ui.click('Approve for send');assert.match(ui.text(),/Earlier preview/);
  await ui.click('Preview email');assert.match(ui.text(),/Saved approved email preview — sending requires a separate action/);
  ui.change('Body / content','Unsaved body');assert.match(ui.text(),/Earlier preview/);
  await ui.click('Preview email');assert.match(ui.text(),/Unsaved preview — not approved or ready to send/);
  assert.equal(f.requests.filter(r=>r.url.endsWith('/delivery') && r.method==='POST').length,0);ui.unmount();
});

async function tiktokSheet(instant,timeZone='Asia/Dubai',settings=tiktokSettings.EMPTY_TIKTOK_POST_SETTINGS) {
  const requests=[],posted=[];
  const data={creator:{nickname:'Test account',username:'test',avatarUrl:null,privacyOptions:['SELF_ONLY'],commentDisabled:false,duetDisabled:false,stitchDisabled:false,maxVideoPostDurationSec:60},
    appAudited:false,caption:'Reviewed caption',scheduledAt:instant,settings,contentVersion:7,video:{previewUrl:'https://example.invalid/private.mp4',mimeType:'video/mp4',displayName:'Private clip',publishable:true}};
  const ui=editor('components/voom/modals/TikTokPostSheet.tsx',{draftId:'video-1',onCancel(){},onPosted(message){posted.push(message);}},async(url,init={})=>{
    if(init.body){requests.push(JSON.parse(init.body));return response({message:'Confirmed'});}return response(data);
  },timeZone);await ui.settle();
  const input=()=>{ui.render();return ui.all().find(n=>n.props['aria-label']==='Scheduled time');};
  const check=()=>{ui.render();return ui.all().find(n=>String(n.props.label).startsWith("I've reviewed this video"));};
  function setPrivacy(value){ui.render();ui.all().find(n=>n.type==='select').props.onChange({target:{value}});ui.render();}
  function ready(){ui.render();ui.all().find(n=>n.type==='video').props.onCanPlay({currentTarget:{duration:18}});ui.render();}
  function confirm(){check().props.onChange(true);ui.render();}
  return {ui,requests,posted,input,check,setPrivacy,ready,confirm,
    changeTime(value){input().props.onChange({target:{value}});ui.render();},
    chooseSchedule(){ui.all().filter(n=>n.type==='input'&&n.props.type==='radio')[1].props.onChange();ui.render();},
  };
}

for(const device of ['UTC','America/Los_Angeles']) test(`TikTok sheet: business time and exact unchanged schedule survive midnight/year and DST boundaries on ${device}`,async()=>{
  const previous=process.env.TZ;process.env.TZ=device;
  try {
    for(const [zone,instant,input] of [
      ['Asia/Dubai','2034-12-31T22:30:42.123Z','2035-01-01T02:30'],
      ['America/New_York','2035-03-11T06:30:42Z','2035-03-11T01:30'],
      ['America/New_York','2035-03-11T07:30:42Z','2035-03-11T03:30'],
      ['America/New_York','2035-11-04T05:30:42Z','2035-11-04T01:30'],
      ['America/New_York','2035-11-04T06:30:42Z','2035-11-04T01:30'],
    ]) {
      const s=await tiktokSheet(instant,zone);assert.equal(s.input().props.value,input);assert.match(s.ui.text(),new RegExp(zone));
      assert.equal(s.ui.button('Schedule on TikTok').props.disabled,true,'no default privacy or consent');
      s.ready();s.setPrivacy('SELF_ONLY');assert.equal(s.ui.button('Schedule on TikTok').props.disabled,true,'explicit consent still required');
      s.confirm();await s.ui.click('Schedule on TikTok');assert.equal(s.requests.length,1);assert.equal(s.requests[0].scheduledAt,instant);
      assert.equal(s.requests[0].contentVersion,7);assert.equal(s.requests[0].privacy,'SELF_ONLY');assert.equal(s.requests[0].consent,true);s.ui.unmount();
    }
  } finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
});

test('TikTok sheet: changed schedules use business time and withdraw prior consent',async()=>{
  const s=await tiktokSheet('2034-12-31T22:30:42.123Z');s.ready();s.setPrivacy('SELF_ONLY');s.confirm();
  s.changeTime('2035-01-02T02:30');assert.equal(s.check().props.checked,false);assert.equal(s.ui.button('Schedule on TikTok').props.disabled,true);
  s.confirm();await s.ui.click('Schedule on TikTok');assert.equal(s.requests[0].scheduledAt,'2035-01-01T22:30:00.000Z');s.ui.unmount();
});

test('TikTok sheet: DST gaps and expired schedules cannot reach the consent endpoint',async()=>{
  const s=await tiktokSheet('2035-03-11T06:30:42Z','America/New_York');s.ready();s.setPrivacy('SELF_ONLY');
  s.changeTime('2035-03-11T02:30');s.confirm();await s.ui.click('Schedule on TikTok');assert.match(s.ui.text(),/does not exist/);assert.equal(s.requests.length,0);
  s.changeTime('2026-01-01T12:00');s.confirm();await s.ui.click('Schedule on TikTok');assert.match(s.ui.text(),/Choose a time in the future/);assert.equal(s.requests.length,0);s.ui.unmount();
});

test('image generation response preserves caption typing while refreshing the saved visual/version', async()=>{
  let release; let sent;
  const initial={id:'post-1',contentVersion:1,timeZone:'Asia/Dubai',kind:'instagram_post',typeLabel:'Post',concept:'Saved title',caption:'Saved caption',cta:'',hashtags:[],format:'1:1',origin:'own_asset',originLabel:'Own',internalState:'draft',internalStateLabel:'Draft',scheduledAt:null,visual:null,visualReady:false,mediaBrief:''};
  const ui=editor('components/voom/modals/PostEditorModal.tsx',{postId:'post-1'},async(url,init={})=>{
    if(url.endsWith('/generate')){sent=JSON.parse(init.body);return new Promise(r=>{release=r;});}
    return response({post:initial});
  });
  await ui.settle();await ui.settle();
  const button=ui.all().find(n=>ui.text(n).trim().startsWith('Generate image with MARA') && n.props.onClick);
  assert.ok(button);const pending=button.props.onClick();
  ui.change('Caption','Typed while image was running');
  release(response({post:{...initial,contentVersion:2,visualReady:true,visual:{mimeType:'image/png',displayName:'New',previewUrl:null}},message:'Visual generated'}));
  await pending; await ui.settle();
  assert.equal(sent.preserveCopy,true);
  assert.equal(ui.field('Caption').props.value,'Typed while image was running');
  ui.unmount();
});

test('notification read errors never claim zero pending work',async()=>{
  const ui=editor('components/voom/modals/NotificationsModal.tsx',{},async()=>response({error:'Read failed'},503));
  const header=()=>ui.all().find(n=>n.props.title==='Notifications');
  assert.equal(header().props.sub,'Checking what needs you…');
  await ui.settle();
  assert.equal(header().props.sub,'Counts unavailable');
  assert.match(ui.text(),/Read failed/);
  assert.doesNotMatch(ui.text(),/all caught up/);
  ui.unmount();
});
