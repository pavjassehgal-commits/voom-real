import assert from 'node:assert/strict';
import test from 'node:test';
import {documentFrom, measureRenderedPages, withClientBundle} from './helpers/rendered-surface.mjs';
import {buildClientBundle} from './helpers/client-bundle.mjs';

test('one primary action builds normally, then becomes the explicit retry of exhausted dates, then returns',async()=>{
  const bundle=buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {createElement as h} from 'react';
    import {Providers} from './app/app/Providers.tsx';
    import {PlanWorkspace} from './components/voom/operating/PlanWorkspace.tsx';
    const owner='account-a';window.__posts=[];
    const snapshot=()=>({today:'2026-12-03',timeZone:'Asia/Dubai',cadence:'3x_week',cadenceLabel:'3 times a week',mode:'assisted',selectedChannels:['instagram'],planId:'plan',planGoal:'Awareness',planValidFrom:'2026-12-03',planValidUntil:'2026-12-09',planDraftIds:[],items:[]});
    window.fetch=async(url,init={})=>{
      const path=String(url),method=init.method??'GET';let status=200,response;
      if(path==='/api/plan/weekly-note')response={ownerId:owner,week:'2026-11-30',until:'2026-12-06',note:''};
      else if(path==='/api/plan/weekly')response={ownerId:owner,today:'2026-12-03',until:'2026-12-09',rows:[]};
      else if(path==='/api/plan/one-off')response={ownerId:owner,items:[],limited:false};
      else if(path.startsWith('/api/voom/workflow'))response={ownerId:owner,snapshot:snapshot(),attention:{counts:{needsYou:0,approvals:0,problems:0,mediaWaits:0}}};
      else if(path==='/api/plan'&&method==='POST'){
        window.__posts.push(JSON.parse(init.body));
        const exhausted=window.__posts.length===1;status=exhausted?503:200;
        response={snapshot:snapshot(),error:exhausted?'Some dates could not be planned after several attempts. You can retry those dates.':undefined,retryExhaustedAvailable:exhausted,
          outcome:{state:exhausted?'failed':'already_up_to_date',added:0,horizonStart:'2026-12-03',horizonEnd:'2026-12-09',addedChannelFormats:[]}};
      }else throw new Error('Unexpected request '+url);
      return new Response(JSON.stringify(response),{status,headers:{'Content-Type':'application/json'}});
    };
    createRoot(document.getElementById('root')).render(h(Providers,{initialOwnerId:owner,initialBusiness:{owner_user_id:owner}},h(PlanWorkspace,{ownerId:owner,initial:snapshot()})));
  `);
  const html=withClientBundle(await documentFrom('<style>@media(min-width:1024px){#root{width:calc(100vw - 409px)}}</style><div id="root"></div>'),bundle);
  const results=await measureRenderedPages([1440,1205,1024,768,375].map(width=>({name:String(width),width,height:1000,html,evaluate:`(async()=>{
    const wait=async p=>{for(let i=0;i<100;i++){if(p())return;await new Promise(r=>setTimeout(r,30));}throw new Error('Timed out: '+p)};
    const primary=()=>[...document.querySelectorAll('[data-plan-primary]')];
    const label=()=>primary()[0]?.textContent.trim();
    await wait(()=>label()==='Build plan'&&!primary()[0].disabled);primary()[0].click();
    await wait(()=>label()==='Retry unplanned dates'&&!primary()[0].disabled);
    const button=primary()[0],text=document.createRange();text.selectNodeContents(button);const box=button.getBoundingClientRect(),label2=text.getBoundingClientRect();
    const fits=label2.top>=box.top&&label2.bottom<=box.bottom&&label2.left>=box.left&&label2.right<=box.right&&box.right<=innerWidth;
    const during={count:primary().length,retryButtons:[...document.querySelectorAll('button')].filter(b=>b.textContent.includes('Retry unplanned')).length};
    primary()[0].click();await wait(()=>window.__posts.length===2&&label()==='Build plan');
    return {during,fits,posts:window.__posts,overflow:document.documentElement.scrollWidth>innerWidth};
  })()`})));
  const base={cadence:'3x_week',stage:'planning_only',weeklyNoteWeek:'2026-11-30'};
  for(const result of results){
    assert.equal(result.evaluateError,null,JSON.stringify(result));
    assert.deepEqual(result.evaluate.during,{count:1,retryButtons:1});
    assert.deepEqual(result.evaluate.posts,[base,{...base,retryExhausted:true}]);
    assert.equal(result.evaluate.fits,true,`the label stays inside its button at ${result.name}px`);
    assert.equal(result.evaluate.overflow,false);
  }
});
