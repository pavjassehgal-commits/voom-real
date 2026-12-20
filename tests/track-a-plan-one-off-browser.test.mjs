import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:net';
import vm from 'node:vm';
import { buildClientBundle } from './helpers/client-bundle.mjs';
import { documentFrom, measureRenderedPages, withClientBundle, RenderedSurfaceUnavailable } from './helpers/rendered-surface.mjs';

let bundle;
function fixtureBundle() {
  return bundle ??= buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {createElement as h} from 'react';
    import {ModalProvider,useModal} from './lib/voom/modal.tsx';
    import {OneOffPlanPosts} from './components/voom/operating/OneOffPlanPosts.tsx';
    const root=createRoot(document.getElementById('root'));
    const item={id:'fictional-draft',kind:'instagram_post',channel:'instagram',title:'Terrace Coffee — fictional draft',typeLabel:'Instagram post',stateLabel:'Draft',bucket:'drafts',scheduledAt:null};
    window.__items=[item,...Array.from({length:4},(_,index)=>({...item,id:'fictional-extra-'+index,title:'Extra one-off '+index}))];window.__calls=[];window.__wait=[];window.__mode='ok';
    window.fetch=(url,options)=>{
      window.__calls.push({url:String(url),method:options.method??'GET',owner:options.headers['X-VOOM-Owner']});
      if(String(url)!=='/api/plan/one-off')throw Error('Unexpected request');
      if(window.__mode==='wait')return new Promise(resolve=>window.__wait.push(()=>resolve(new Response(JSON.stringify({ownerId:options.headers['X-VOOM-Owner'],items:[{...item,title:'STALE A RESPONSE'}]})))));
      return Promise.resolve(new Response(JSON.stringify(window.__mode==='fail'?{error:'Synthetic read failure'}:{ownerId:options.headers['X-VOOM-Owner'],items:window.__items,limited:false}),{status:window.__mode==='fail'?503:200}));
    };
    function Selected(){const {content}=useModal();return h('output',{'data-editor':true},content?content.type.name+':'+content.props.draftId+':'+content.props.kind:'closed')}
    window.__render=owner=>root.render(h(ModalProvider,{key:owner},h(OneOffPlanPosts,{key:owner,ownerId:owner,timeZone:'Asia/Dubai'}),h(Selected)));
    window.__render('owner-A');
  `);
}

test('one-off Plan client fixture compiles without live services',()=>{assert.doesNotThrow(()=>new vm.Script(fixtureBundle()))});

test('one-off Plan browser: load, refresh, error/retry, exact editor, owner switch and mobile fit', {timeout:60000}, async t=>{
  const error=await new Promise(resolve=>{const server=createServer();server.once('error',resolve);server.listen(0,'127.0.0.1',()=>server.close(()=>resolve(null)))});
  if(error?.code==='EPERM')return t.skip('Loopback unavailable; run this isolated browser fixture in a local terminal.');
  if(error)throw error;
  const html=withClientBundle(await documentFrom('<main class="voom-shell mx-auto max-w-5xl p-4"><div id="root"></div></main>'),fixtureBundle());
  let results;
  try{results=await measureRenderedPages([440,1280].map(width=>({name:String(width),width,height:956,html,evaluate:`(async()=>{
    // Read only the rendered app root: body text also contains the inline bundle's source strings.
    const wait=()=>new Promise(r=>setTimeout(r,100));
    const until=async(fn)=>{for(let i=0;i<60;i++){if(fn())return;await wait()}throw Error('Timed out waiting for fixture state')};
    await until(()=>document.getElementById('root').textContent.includes('Terrace Coffee — fictional draft')&&!document.getElementById('root').textContent.includes('Updating individual posts'));
    const section=document.querySelector('section'),disclosure=section.querySelector('details');
    const initial=section.textContent,startsCollapsed=!disclosure.open,previewCount=section.querySelectorAll('li').length,showAll=initial.includes('View all in Library');
    disclosure.open=true;await wait();
    section.querySelector('button').click();await wait();
    const editor=document.querySelector('[data-editor]').textContent;
    window.__items=[{...window.__items[0],title:'Saved text update'}];window.dispatchEvent(new Event('voom:data-changed'));
    await until(()=>document.querySelector('section').textContent.includes('Saved text update'));
    window.__mode='fail';window.dispatchEvent(new Event('voom:data-changed'));
    await until(()=>document.querySelector('[role=alert]'));
    const failureHidden=!document.querySelector('section').textContent.includes('Saved text update');
    window.__mode='ok';document.querySelector('[role=alert] button').click();
    await until(()=>!document.querySelector('[role=alert]')&&document.querySelector('section').textContent.includes('Saved text update'));
    window.__mode='wait';window.dispatchEvent(new Event('voom:data-changed'));await until(()=>window.__wait.length===1);
    window.__mode='ok';window.__items=[];window.__render('owner-B');
    await until(()=>document.querySelector('section').textContent.includes('No individual posts yet'));
    window.__wait[0]();await wait();
    return {initial,startsCollapsed,previewCount,showAll,editor,failureHidden,ownerClean:!document.getElementById('root').textContent.includes('Saved text update')&&!document.getElementById('root').textContent.includes('STALE A RESPONSE'),calls:window.__calls,overflow:document.documentElement.scrollWidth>innerWidth};
  })()`})));}catch(error){if(error instanceof RenderedSurfaceUnavailable)return t.skip(error.message);throw error}
  for(const result of results){
    assert.equal(result.evaluateError,null);
    const r=result.evaluate;assert.match(r.initial,/Draft · Unscheduled/);assert.doesNotMatch(r.initial,/Scheduled ·/);
    assert.match(r.initial,/Individual posts/);assert.match(r.initial,/Posts you created separately from your weekly marketing plan/);assert.doesNotMatch(r.initial,/one-off posts/i);
    assert.equal(r.startsCollapsed,true,'the long individual-post list is hidden until requested');assert.match(r.initial,/5 active/,'the collapsed summary reports the full active count');assert.equal(r.previewCount,3,'the disclosure shows only a short preview');assert.equal(r.showAll,true,'the full standalone list stays accessible in Library');
    assert.match(r.editor,/UnifiedEditor:fictional-draft:instagram_post/);assert.equal(r.failureHidden,true);assert.equal(r.ownerClean,true);assert.equal(r.overflow,false);
    assert.ok(r.calls.length>=5);assert.ok(r.calls.every(call=>call.method==='GET'&&call.url==='/api/plan/one-off'));assert.equal(r.calls.at(-1).owner,'owner-B');
  }
});
