// "How it will look on …" is where a customer reviews a video before approval: every control must be reachable, with sound.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { documentFrom, measureRenderedPages, withClientBundle } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const shots = process.env.PREVIEW_SHOTS;
const reel = `data:video/mp4;base64,${readFileSync(process.env.PREVIEW_VIDEO ?? new URL('./helpers/synthetic-reel.mp4', import.meta.url)).toString('base64')}`;
const KINDS = ['reel', 'story', 'tiktok_video', 'youtube_short', 'youtube_video', 'instagram_post'];
const bundle = buildClientBundle(`
  import {createRoot} from 'react-dom/client';
  import {createElement as h} from 'react';
  import {PhoneFrame} from './components/voom/create/CreatePreview.tsx';
  createRoot(document.getElementById('root')).render(h('div',{style:{display:'flex',flexWrap:'wrap',gap:16,padding:16}},${JSON.stringify(KINDS)}.map(kind=>h('section',{key:kind,id:kind,style:{width:300,maxWidth:'100%'}},
    h(PhoneFrame,{draft:{kind,title:'Operation Cold Coffee',caption:'A long caption that fills all three lines under the title, because that is when it covers the most of the picture and of anything beneath it.',description:'',mimeType:'video/mp4',mediaReady:true,mediaName:'film.mp4',previewUrl:window.__reel}})))));
`);
const journey = `(async()=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms)),until=async(p,label)=>{for(let i=0;i<200;i++){if(p())return;await sleep(25)}throw new Error('Timed out: '+label)},out={};
  await until(()=>document.querySelectorAll('.voom-glassbar').length===${KINDS.length},'players');
  for(const kind of ${JSON.stringify(KINDS)}){
    const box=document.getElementById(kind),v=box.querySelector('video'),named=n=>box.querySelector('[aria-label="'+n+'"]');
    box.scrollIntoView({block:'center'});await until(()=>v.readyState>=1,kind+' metadata');await sleep(60);
    // What a finger or a mouse really reaches at the middle of a control, not what a script can click.
    const reach=n=>{const e=named(n),b=e.getBoundingClientRect(),hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);return hit===e||e.contains(hit)};
    const tap=n=>{const b=named(n).getBoundingClientRect();document.elementFromPoint(b.left+b.width/2,b.top+b.height/2).dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))};
    const o=out[kind]={covered:['Play','Position','Mute','Full screen','Play stored video preview'].filter(n=>!named(n)||!reach(n)),sound:!v.muted&&v.volume===1};
    if(o.covered.length)continue;
    tap('Mute');await until(()=>v.muted&&named('Turn sound on'),kind+' muted');tap('Turn sound on');await until(()=>!v.muted&&named('Mute'),kind+' sound back');
    v.muted=${process.env.PREVIEW_VIDEO ? 'false' : 'true'};await v.play();await until(()=>v.currentTime>0.3,kind+' playing');o.audio=v.webkitAudioDecodedByteCount;const words=[...box.querySelectorAll('p')].find(p=>p.textContent==='Operation Cold Coffee')?.parentElement,over=words&&getComputedStyle(words).position==='absolute';if(over)await until(()=>getComputedStyle(words).opacity==='0',kind+' caption makes way');v.pause();if(over)await until(()=>getComputedStyle(words).opacity==='1',kind+' caption returns');o.over=Boolean(over);
    o.fit=getComputedStyle(v).objectFit;
  }
  return out;
})()`;

test('every preview before approval plays with sound, and nothing covers its controls', async () => {
  const html = withClientBundle(await documentFrom('<div id="root"></div>'), bundle), onDocumentStart = `window.__reel=${JSON.stringify(reel)};`;
  const results = await measureRenderedPages([['desktop', 1280, 900], ['iphone', 390, 844, true], ['iphone-se', 320, 700, true]].map(([name, width, height, mobile = false]) => ({ name, html, width, height, mobile, evaluate: journey, onDocumentStart, ...(shots ? { deviceScaleFactor: 2, screenshot: `${shots}/preview-${name}.png` } : {}) })));
  for (const { name, evaluate: out, evaluateError } of results) {
    assert.equal(evaluateError, null, `${name}: ${evaluateError}`);
    for (const kind of KINDS) {
      assert.deepEqual(out[kind].covered, [], `${name} ${kind}: controls hidden under something else`); assert.equal(out[kind].sound, true, `${name} ${kind}: starts with its sound on`);
      if (kind !== 'instagram_post') assert.equal(out[kind].fit, 'contain', `${name} ${kind}: the whole picture is shown`);
      assert.equal(out[kind].over, ['reel', 'tiktok_video', 'youtube_short'].includes(kind), `${name} ${kind}: caption over the picture`);
      if (process.env.PREVIEW_VIDEO) assert.ok(out[kind].audio > 0, `${name} ${kind}: sound is really decoded`);
    }
  }
});
