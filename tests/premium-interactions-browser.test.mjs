import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { documentFrom, measureRenderedPages, withClientBundle } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const shots = process.env.INTERACTION_SHOTS;
const reel = `data:video/mp4;base64,${readFileSync(new URL('./helpers/synthetic-reel.mp4', import.meta.url)).toString('base64')}`;
const bundle = buildClientBundle(`
  import {createRoot} from 'react-dom/client';
  import {createElement as h,useState} from 'react';
  import {ActionGlyph,CopyButton,CreateMenu,DisabledReason,ErrorNote,ExplainedAction,GlassVideo,HoldButton,SlideToConfirm,Switch} from './components/voom/interaction/index.ts';
  import {CREDIT_COSTS} from './lib/billing/credits.ts';
  import {Btn} from './components/voom/ui/primitives.tsx';
  window.__log=[];const log=name=>()=>{window.__log.push(name)};
  function Demo(){
    const [on,setOn]=useState(false),[state,setState]=useState('idle');
    const row=(id,...kids)=>h('section',{id,style:{display:'flex',flexWrap:'wrap',gap:12,alignItems:'center'}},...kids);
    return h('div',{className:'voom-shell',style:{display:'grid',gap:18,padding:16,minWidth:0}},
      row('image',h(HoldButton,{cost:CREDIT_COSTS.image,onConfirm:log('image')},'Generate image with MARA')),
      row('video',h(HoldButton,{tone:'paid-quiet',cost:CREDIT_COSTS.video,onConfirm:log('video')},'Regenerate video with MARA')),
      row('server',h(HoldButton,{cost:CREDIT_COSTS.video,busy:state==='busy',onConfirm:()=>{window.__log.push('server');setState('busy');window.__answer=ok=>setState(ok?'done':'failed')}},'Generate with MARA'),h('output',{id:'state'},state),
        h(Btn,{variant:'primary',phase:state==='busy'||state==='done'?state:'idle'},'Save')),
      row('delete',h(HoldButton,{tone:'danger',hint:'Hold to delete',onConfirm:log('delete')},'Yes, delete it')),
      row('blocked',h(HoldButton,{cost:5,disabled:true,onConfirm:log('blocked')},'Make picture'),h(DisabledReason,null,'You have 2 credits left and this picture needs 5.')),
      row('slide',h(SlideToConfirm,{onConfirm:log('publish')},'Slide to post to TikTok')),
      row('slide-off',h(SlideToConfirm,{disabled:true,onConfirm:log('never')},'Slide to post now')),
      row('switch',h('div',{style:{width:'100%'}},h(Switch,{label:'Disclose video content',hint:'Your video promotes goods or services.',checked:on,onChange:setOn}))),
      row('copy',h(CopyButton,{text:'Hello caption',what:'caption'})),
      row('why',h(ExplainedAction,{label:'Post now',reason:'Connect Instagram first.'})),
      row('error',h(ErrorNote,{action:h(Btn,{size:'sm',variant:'outline'},'View plans')},'You need 5 more credits.')),
      row('menu',h(CreateMenu,{className:'voom-create-btn inline-flex h-11 items-center rounded-full px-5 text-white'},'Create')),
      row('player',h('div',{style:{width:210}},h(GlassVideo,{src:window.__reel,muted:true,preload:'auto','aria-label':'Post video',wrapperClassName:'!rounded-xl',className:'aspect-[9/16] w-full object-cover'}))));
  }
  createRoot(document.getElementById('root')).render(h(Demo));
`);

const tools = `
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const until=async(p,label)=>{for(let i=0;i<150;i++){if(p())return;await sleep(20)}throw new Error('Timed out: '+(label||p))};
  const btn=id=>document.querySelector('#'+id+' button');
  const ptr=(el,type,x=0,y=0)=>{const b=el.getBoundingClientRect();el.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:7,isPrimary:true,button:0,pointerType:'touch',clientX:b.left+b.width/2+x,clientY:b.top+b.height/2+y}))};
  const count=name=>window.__log.filter(x=>x===name).length;
  const caption=id=>document.querySelector('#'+id+' .voom-hold__caption')?.textContent;
  const key=(el,type,k='Enter',repeat=false)=>el.dispatchEvent(new KeyboardEvent(type,{key:k,bubbles:true,cancelable:true,repeat}));
`;
const journey = `(async()=>{${tools}
  await until(()=>btn('image'));const out={};
  out.costs=[btn('image').textContent,btn('video').textContent];
  // Early release: progress was visible, nothing was requested, and it says so.
  const image=btn('image');ptr(image,'pointerdown');await sleep(300);
  out.midway=Number(getComputedStyle(image).getPropertyValue('--hold'));ptr(image,'pointerup');image.click();
  await until(()=>/Let go early/.test(caption('image')));out.early=[count('image'),caption('image'),getComputedStyle(image).getPropertyValue('--hold').trim()];
  // Drifting off and a scroll both abandon the hold.
  ptr(image,'pointerdown');await sleep(120);ptr(image,'pointermove',0,300);await sleep(950);out.drift=count('image');ptr(image,'pointerup');
  ptr(image,'pointerdown');await sleep(120);ptr(image,'pointercancel');await sleep(950);out.scrolled=count('image');
  // Full hold: exactly one request, however long the finger stays down.
  const started=performance.now();ptr(image,'pointerdown');await until(()=>count('image')===1);out.held=performance.now()-started;await sleep(1000);ptr(image,'pointerup');image.click();await sleep(50);out.full=count('image');
  // One stray activation never spends; a separate second one does (screen readers, switches).
  await sleep(600);const video=btn('video');video.click();await sleep(30);video.click();out.stray=count('video');await until(()=>/Press once more/.test(caption('video')));out.armed=caption('video');await sleep(400);video.click();await sleep(30);out.assistive=count('video');
  // Keyboard hold, with early release.
  const del=btn('delete');key(del,'keydown');await sleep(150);key(del,'keyup');await sleep(950);out.keyEarly=count('delete');
  key(del,'keydown');await sleep(100);key(del,'keydown','Enter',true);await until(()=>count('delete')===1);key(del,'keyup');out.keyFull=count('delete');
  // Completion feedback never claims success: only the caller's confirmed state shows a checkmark.
  const server=btn('server');ptr(server,'pointerdown');await until(()=>count('server')===1);await until(()=>btn('server').dataset.busy);
  out.waiting=[document.querySelector('#state').textContent,caption('server'),btn('server').disabled,!!document.querySelector('#server .voom-glyph--done'),!!document.querySelector('#server .voom-glyph--busy')];
  window.__answer(true);await until(()=>document.querySelector('#server .voom-glyph--done'));out.confirmed=document.querySelector('#state').textContent;
  ptr(btn('blocked'),'pointerdown');await sleep(1000);out.blocked=[count('blocked'),btn('blocked').disabled,document.querySelector('#blocked').textContent.includes('needs 5')];
  // Slide: short of the end and sliding back do nothing; the end publishes once.
  const thumb=btn('slide'),width=document.querySelector('#slide .voom-slide').clientWidth;
  ptr(thumb,'pointerdown');ptr(thumb,'pointermove',width*.5);ptr(thumb,'pointerup');thumb.click();await sleep(500);out.half=count('publish');
  const box=thumb.getBoundingClientRect(),abs=(type,x)=>thumb.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:7,isPrimary:true,button:0,clientX:x,clientY:box.top+10}));
  abs('pointerdown',box.left+10);abs('pointermove',box.left+width);abs('pointermove',box.left+20);abs('pointerup',box.left+20);thumb.click();await sleep(500);out.back=count('publish');
  abs('pointerdown',box.left+10);abs('pointermove',box.left+width);abs('pointerup',box.left+width);thumb.click();await sleep(50);out.slid=count('publish');
  await sleep(600);const slideOff=btn('slide-off');slideOff.click();out.slideOff=[slideOff.disabled,count('never')];
  key(thumb,'keydown',' ');await until(()=>count('publish')===2);key(thumb,'keyup',' ');
  // Switch, copy, explanation.
  const sw=document.querySelector('#switch input');sw.click();await sleep(420);out.sw=[sw.checked,sw.getAttribute('role'),sw.type];
  window.__clip=null;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{if(window.__deny)throw new Error('denied');window.__clip=t}}});
  btn('copy').click();await until(()=>/copied/i.test(document.querySelector('#copy').textContent));out.copy=[window.__clip,document.querySelector('#copy').textContent];
  const why=btn('why');out.why=[why.getAttribute('aria-disabled'),why.disabled];why.click();await until(()=>document.querySelector('#why').textContent.includes('Connect Instagram first.'));
  out.alert=!!document.querySelector('#error [role=alert]');
  // Menu: opens focused, arrows move, Escape returns focus.
  btn('menu').focus();btn('menu').click();await until(()=>document.activeElement?.getAttribute('role')==='menuitem');const first=document.activeElement;
  key(first,'keydown','ArrowDown');out.menu=[first.getAttribute('href'),document.activeElement.getAttribute('href'),document.querySelectorAll('[role=menuitem]').length];
  await sleep(450);const m=document.querySelector('[role=menu]').getBoundingClientRect();out.menuFits=m.left>=0&&m.right<=innerWidth&&m.top>=0&&m.bottom<=innerHeight;
  key(document.activeElement,'keydown','Escape');await until(()=>!document.querySelector('[role=menu]'));out.menuFocus=document.activeElement===btn('menu');
  // Player: glass bar replaces the browser's, plays, seeks, mutes.
  const v=document.querySelector('#player video'),named=n=>[...document.querySelectorAll('#player button')].find(b=>b.getAttribute('aria-label')===n);
  out.native=v.controls;await until(()=>v.readyState>=1,'metadata');named('Play').click();await until(()=>!v.paused&&named('Pause'),'playing');named('Pause').click();await until(()=>v.paused&&named('Play'),'paused');
  const mute=named('Turn sound on');mute.click();await until(()=>named('Mute'));out.unmuted=!v.muted;
  // Touch size and page width.
  out.small=[...document.querySelectorAll('button,.voom-switch-row')].filter(e=>e.offsetHeight<43.5&&!e.textContent.includes('View plans')&&!e.closest('#server [class*=glyph]')&&e.textContent!=='Save').map(e=>e.outerHTML.slice(0,120));
  out.overflow=document.documentElement.scrollWidth>innerWidth;
  return out;
})()`;

test('hold, slide, switch, copy, menu and player behave the same on iPhone, desktop, dark and reduced motion', async () => {
  const html = withClientBundle(await documentFrom('<div id="root"></div>'), bundle);
  const base = { html, evaluate: journey };
  const start = `window.__reel=${JSON.stringify(reel)};`;
  const themed = (theme, motion) => `${start}document.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.theme='${theme}';${motion ? "document.documentElement.dataset.motion='reduce';" : ''}});`;
  const results = await measureRenderedPages([
    { ...base, name: 'iphone', width: 390, height: 844, mobile: true, onDocumentStart: themed('light') },
    { ...base, name: 'iphone-se-dark', width: 320, height: 700, mobile: true, onDocumentStart: themed('dark') },
    { ...base, name: 'desktop', width: 1280, height: 900, onDocumentStart: themed('light') },
    { ...base, name: 'reduced', width: 390, height: 844, mobile: true, onDocumentStart: themed('light', true) },
  ].map((scenario) => ({ ...scenario, ...(shots ? { deviceScaleFactor: 2, height: 1500, screenshot: `${shots}/${scenario.name}.png` } : {}) })));
  for (const { name, evaluate: out, evaluateError, consoleMessages } of results) {
    assert.equal(evaluateError, null, `${name}: ${evaluateError}`);
    assert.match(out.costs[0], /Generate image with MARA · 5 credits/); assert.match(out.costs[1], /Regenerate video with MARA · 40 credits/);
    assert.ok(out.midway > 0.15 && out.midway < 0.8, `${name}: progress is visible while holding (${out.midway})`);
    assert.deepEqual(out.early, [0, 'Let go early. Nothing was charged', '0'], name);
    assert.equal(out.drift, 0, name); assert.equal(out.scrolled, 0, name);
    assert.ok(out.held >= 850, `${name}: reduced motion never shortens the hold (${out.held})`);
    assert.equal(out.full, 1, `${name}: one request per hold`);
    assert.equal(out.stray, 0, name); assert.equal(out.armed, 'Press once more to confirm', name); assert.equal(out.assistive, 1, name);
    assert.equal(out.keyEarly, 0, name); assert.equal(out.keyFull, 1, name);
    assert.deepEqual(out.waiting, ['busy', 'Waiting for Voom to confirm', true, false, true], `${name}: no checkmark before the server answers`);
    assert.equal(out.confirmed, 'done', name);
    assert.deepEqual(out.blocked, [0, true, true], name);
    assert.equal(out.half, 0, name); assert.equal(out.back, 0, name); assert.equal(out.slid, 1, name); assert.deepEqual(out.slideOff, [true, 0], name);
    assert.deepEqual(out.sw, [true, 'switch', 'checkbox'], name);
    assert.equal(out.copy[0], 'Hello caption', name);
    assert.deepEqual(out.why, ['true', false], `${name}: a disabled action can still explain itself`);
    assert.equal(out.alert, true, name);
    assert.deepEqual(out.menu, ['/app/studio?kind=instagram_post', '/app/studio?kind=reel', 5], name);
    assert.equal(out.menuFits, true, name); assert.equal(out.menuFocus, true, name);
    assert.equal(out.native, false, name); assert.equal(out.unmuted, true, name);
    assert.deepEqual(out.small, [], `${name}: touch targets`);
    assert.equal(out.overflow, false, name);
    assert.deepEqual(consoleMessages.filter((m) => m.level === 'exception' || m.level === 'error'), [], name);
  }
});

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
test('every paid generation control shows its price from the shared credit table and must be held', () => {
  const paid = {
    'components/voom/films/PostFilm.tsx': [/<HoldButton[^>]*cost=\{CREDIT_COSTS\.video\}[^>]*onConfirm=\{onQuick\}/],
    'components/voom/modals/PostEditorModal.tsx': [/<HoldButton[^>]*cost=\{CREDIT_COSTS\.image\}[^>]*onConfirm=\{generateImage\}/, /<HoldButton[^>]*cost=\{CREDIT_COSTS\.video\}[^>]*onConfirm=\{\(\) => startVideoJob\(\)\}/],
    'components/voom/modals/GenerationPanel.tsx': [/<HoldButton[^>]*cost=\{CREDIT_COSTS\.video\}[^>]*onConfirm=\{regenerate\}[\s\S]*<HoldButton[^>]*cost=\{CREDIT_COSTS\.video\}[^>]*onConfirm=\{regenerate\}/],
    'components/voom/modals/AutomatedCampaignModal.tsx': [/<HoldButton cost=\{CREDIT_COSTS\[/],
    'components/voom/operating/PlanItemCard.tsx': [/cost=\{creditCostForMedia\(/, /CREDIT_COSTS\.video/],
    'components/voom/operating/PlanWordsReview.tsx': [/<HoldButton[^>]*cost=\{saved\.credits\}/],
    'components/voom/operating/WeeklyReview.tsx': [/<HoldButton[^>]*cost=\{total\}/],
    'components/voom/operating/ApprovalsBoard.tsx': [/<HoldButton key=\{method\} cost=\{CREDIT_COSTS\.video\}/, /<HoldButton tone="paid-quiet" cost=\{CREDIT_COSTS\.video\}/],
  };
  for (const [file, patterns] of Object.entries(paid)) for (const pattern of patterns) assert.match(read(file), pattern, file);
  // A plain click can no longer reach a paid generation.
  for (const file of Object.keys(paid)) assert.doesNotMatch(read(file), /onClick=\{\(\) => void (?:generateImage|startVideoJob|regenerate|generateWithMara|generate)\(\)\}/, file);
});
test('publishing immediately is a slide; scheduling and approving stay one press', () => {
  assert.match(read('components/voom/modals/TikTokPostSheet.tsx'), /when === "now"\s*\? <SlideToConfirm[^>]*disabled=\{!canPost\}/);
  for (const file of ['components/voom/editor/LinkedInEditorModal.tsx', 'components/voom/linkedin/LinkedInWorkspace.tsx']) assert.match(read(file), /\{schedule\s*\? <[Bb]\w+[\s\S]*?: [\s\S]*?<SlideToConfirm/, file);
  assert.match(read('components/voom/operating/PlanItemCard.tsx'), /<SlideToConfirm[^>]*onConfirm=\{\(\) => run\(action\.id, \(\) => postPlanItemNow\(item\.draftId, item\.contentVersion\)\)\}/);
});
