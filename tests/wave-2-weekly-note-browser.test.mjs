import assert from 'node:assert/strict';
import test from 'node:test';
import {writeFile} from 'node:fs/promises';
import {documentFrom, measureRenderedPages, withClientBundle} from './helpers/rendered-surface.mjs';
import {buildClientBundle} from './helpers/client-bundle.mjs';

test('Plan weekly note saves, remounts and switches accounts on desktop and 375px phone',async t=>{
  const bundle=buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {Fragment, createElement as h, useEffect} from 'react';
    import {Providers} from './app/app/Providers.tsx';
    import {PlanWorkspace} from './components/voom/operating/PlanWorkspace.tsx';
    const saved={}; let owner='account-a',sequence=0;
    window.__calls=[];
    const snapshot=()=>({today:'2026-12-03',timeZone:'Asia/Dubai',cadence:'3x_week',cadenceLabel:'3 times a week',mode:'assisted',selectedChannels:['instagram'],planId:'plan',planGoal:'Awareness',planValidFrom:'2026-12-03',planValidUntil:'2026-12-09',planDraftIds:[],items:[]});
    const counts={needsYou:0,approvals:0,problems:0,mediaWaits:0};
    window.fetch=async(url,init={})=>{
      const method=init.method??'GET',account=init.headers?.['X-VOOM-Owner']??owner;
      const body=init.body?JSON.parse(init.body):null;
      window.__calls.push({url:String(url),method,account,body});
      let response;
      if(String(url)==='/api/plan/weekly-note'){
        if(method==='PUT')saved[account]=body.note.trim();
        response={ownerId:account,week:'2026-11-30',until:'2026-12-06',note:saved[account]??''};
      }else if(String(url)==='/api/plan/weekly')response={ownerId:account,today:'2026-12-03',until:'2026-12-09',rows:[]};
      else if(String(url)==='/api/plan/one-off')response={ownerId:account,items:[],limited:false}; // Track A One-off panel (read-only)
      else if(String(url).startsWith('/api/voom/workflow'))response={ownerId:account,snapshot:snapshot(),attention:{counts}};
      else if(String(url)==='/api/plan' && method==='POST')response={snapshot:snapshot(),outcome:{state:'already_up_to_date',added:0,horizonStart:'2026-12-03',horizonEnd:'2026-12-09',addedChannelFormats:[]}};
      else throw new Error('Unexpected request '+url);
      return new Response(JSON.stringify(response),{headers:{'Content-Type':'application/json'}});
    };
    const root=createRoot(document.getElementById('root'));
    function Revision({value}){useEffect(()=>{window.__renderedRevision=value;},[value]);return null;}
    window.__render=next=>{owner=next;sequence++;const revision=sequence;root.render(h(Providers,{key:revision,initialOwnerId:owner,initialBusiness:{owner_user_id:owner}},h(Fragment,null,h(PlanWorkspace,{ownerId:owner,initial:snapshot()}),h(Revision,{value:revision}))));};
    window.__render(owner);
  `);
  const html=withClientBundle(await documentFrom('<div id="root"></div>'),bundle);
  const scenarios=[1440,375].map(width=>({name:String(width),width,height:1000,html,evaluate:`(async()=>{
    const wait=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,30));}throw new Error('Timed out: '+predicate)};
    const field=()=>document.querySelector('#plan-weekly-note');
    const button=text=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===text);
    const primary=()=>document.querySelector('[data-plan-primary]');
    const type=text=>{const el=field();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));};
    // The optional note starts collapsed and never holds up the plan.
    await wait(()=>button('Add a note')&&button('Build plan')&&!button('Build plan').disabled);
    const collapsed=!field();button('Add a note').click();await wait(()=>field()&&!field().disabled);
    const optional=field().maxLength===800&&document.querySelector('label[for="plan-weekly-note"]').textContent.includes('Anything happening this week?');
    type('Terrace opens Saturday. 20% off beans till Sunday.');
    await wait(()=>button('Save weekly note')&&!button('Save weekly note').disabled);
    const dirtyBlocksBuild=button('Build plan').disabled;
    const noGenerationOnEdit=window.__calls.every(c=>c.method!=='POST');
    button('Save weekly note').click();await wait(()=>document.getElementById('root').textContent.includes('Weekly note saved.'));
    const saveOnly=window.__calls.filter(c=>c.method==='PUT').length===1&&window.__calls.every(c=>c.method!=='POST');
    const reloadRevision=window.__renderedRevision+1;window.__render('account-a');
    await wait(()=>window.__renderedRevision===reloadRevision&&button('Edit note'));
    button('Edit note').click();await wait(()=>field()&&!field().disabled&&field().value.startsWith('Terrace'));
    const reloaded=field().value;
    button('Done').click();await wait(()=>button('Edit note'));
    const ownerBRevision=window.__renderedRevision+1;window.__render('account-b');
    await wait(()=>window.__renderedRevision===ownerBRevision&&button('Add a note'));button('Add a note').click();await wait(()=>field()&&!field().disabled&&field().value==='');
    type('Account B offer');await wait(()=>!button('Save weekly note').disabled);button('Save weekly note').click();
    await wait(()=>document.getElementById('root').textContent.includes('Weekly note saved.'));
    const returnARevision=window.__renderedRevision+1;window.__render('account-a');
    await wait(()=>window.__renderedRevision===returnARevision&&button('Edit note')&&primary()&&!primary().disabled);
    button('Edit note').click();await wait(()=>field()&&!field().disabled&&field().value===reloaded);
    primary().click();await wait(()=>window.__calls.some(c=>c.method==='POST'));
    const build=window.__calls.find(c=>c.method==='POST');
    await wait(()=>!document.getElementById('root').textContent.includes('Building…'));
    type('   ');await wait(()=>!button('Save weekly note').disabled);button('Save weekly note').click();
    await wait(()=>button('Add a note')&&document.getElementById('root').textContent.includes('Weekly note saved.'));
    button('Add a note').click();await wait(()=>field()&&field().value==='');
    return {collapsed,optional,dirtyBlocksBuild,noGenerationOnEdit,saveOnly,reloaded,build,empty:field().value,overflow:document.documentElement.scrollWidth>innerWidth,errors:[...document.querySelectorAll('[role="alert"]')].map(el=>el.textContent)};
  })()`}));
  if(process.env.VOOM_WEEKLY_NOTE_BROWSER_FIXTURE){
    const pages=scenarios.map(scenario=>({...scenario, html:scenario.html.replace('</body>', `<script>${scenario.evaluate}.then(value=>parent.postMessage({width:innerWidth,value},'*')).catch(error=>parent.postMessage({width:innerWidth,error:String(error)},'*'));</script></body>`)}));
    const page=`<!doctype html><html><head><title>VOOM weekly note browser acceptance</title></head><body><h1>VOOM weekly note browser acceptance</h1><pre id=report>Running desktop and mobile checks…</pre><script>const results=[];onmessage=event=>{const data=event.data,v=data.value;const pass=v&&v.optional&&v.dirtyBlocksBuild&&v.noGenerationOnEdit&&v.saveOnly&&v.reloaded==='Terrace opens Saturday. 20% off beans till Sunday.'&&v.build.account==='account-a'&&v.build.body.stage==='planning_only'&&v.build.body.weeklyNoteWeek==='2026-11-30'&&v.empty===''&&!v.overflow&&v.errors.length===0;results.push({width:data.width,status:pass?'PASS':'FAIL',...(pass?{}:{details:data})});document.querySelector('#report').textContent=JSON.stringify(results,null,2)};for(const page of ${JSON.stringify(pages.map(({width,html})=>({width,html}))).replace(/</g,'\\u003c')} ){const frame=document.createElement('iframe');frame.width=page.width;frame.height=1100;frame.srcdoc=page.html;document.body.appendChild(frame)}</script></body></html>`;
    await writeFile(process.env.VOOM_WEEKLY_NOTE_BROWSER_FIXTURE,page);
    return t.skip('Generated self-contained fixture for connected-browser checks; loopback unavailable in this session.');
  }
  const results=await measureRenderedPages(scenarios);
  for(const result of results){
    assert.equal(result.evaluateError,null,JSON.stringify(result));
    const value=result.evaluate;
    assert.equal(value.collapsed,true);assert.equal(value.optional,true);assert.equal(value.dirtyBlocksBuild,true);assert.equal(value.noGenerationOnEdit,true);assert.equal(value.saveOnly,true);
    assert.equal(value.reloaded,'Terrace opens Saturday. 20% off beans till Sunday.');assert.equal(value.build.account,'account-a');
    assert.deepEqual(value.build.body,{cadence:'3x_week',stage:'planning_only',weeklyNoteWeek:'2026-11-30'});
    assert.equal(value.empty,'');assert.equal(value.overflow,false);assert.deepEqual(value.errors,[]);
  }
});
