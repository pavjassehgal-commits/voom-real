/** Isolated real-component browser check; all network writes are mocked. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {documentFrom,measureRenderedPages,withClientBundle} from './helpers/rendered-surface.mjs';
import {buildClientBundle} from './helpers/client-bundle.mjs';

test('starter Assisted controls preserve explicit choice, legacy locks and account switching at desktop/375px',{skip:process.env.VOOM_STARTER_BROWSER!=='1'},async()=>{
  const bundle=buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {createElement as h} from 'react';
    import {AutomationMode} from './components/voom/operating/AutomationMode.tsx';
    const root=createRoot(document.getElementById('root'));let key=0;window.__calls=[];
    window.fetch=async(url,init)=>{window.__calls.push({url:String(url),body:JSON.parse(init.body)});return new Response(JSON.stringify({mode:JSON.parse(init.body).mode}),{headers:{'Content-Type':'application/json'}})};
    window.__render=eligible=>root.render(h(AutomationMode,{key:++key,initial:eligible?'assisted':'manual',plan:'free',starterEligible:eligible}));
    window.__render(true);
  `);
  assert.doesNotThrow(()=>new Function(bundle),'isolated browser bundle parses');
  const html=withClientBundle(await documentFrom('<main class="p-4"><div id="root"></div></main>'),bundle);
  const results=await measureRenderedPages([1440,375].map(width=>({name:String(width),width,height:900,html,evaluate:`(async()=>{
    const wait=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,20))}throw Error('render timeout')};
    const buttons=()=>[...document.querySelectorAll('button')];await wait(()=>buttons().length===3);
    const initial=buttons().map(b=>({disabled:b.disabled,pressed:b.getAttribute('aria-pressed')}));
    buttons()[0].click();await wait(()=>window.__calls.length===1&&buttons()[0].getAttribute('aria-pressed')==='true');
    const request=window.__calls[0];window.__render(false);await wait(()=>buttons()[1].disabled);
    const legacy=buttons().map(b=>b.disabled);window.__render(true);await wait(()=>!buttons()[1].disabled);
    return {initial,request,legacy,switched:buttons()[1].getAttribute('aria-pressed'),calls:window.__calls.length,overflow:document.documentElement.scrollWidth>innerWidth};
  })()`})));
  for(const result of results){
    assert.equal(result.evaluateError,null);
    const value=result.evaluate;
    assert.deepEqual(value.initial.map(b=>b.disabled),[false,false,true]);
    assert.equal(value.initial[1].pressed,'true');assert.deepEqual(value.request,{url:'/api/automation-mode',body:{mode:'manual'}});
    assert.deepEqual(value.legacy,[false,true,true]);assert.equal(value.switched,'true');assert.equal(value.calls,1);assert.equal(value.overflow,false);
  }
});
