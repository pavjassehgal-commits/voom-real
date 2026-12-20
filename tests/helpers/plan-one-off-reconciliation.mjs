// Real PlanWorkspace and its real children. Only network responses are synthetic.
import { buildClientBundle } from './client-bundle.mjs';
export function planReconciliationBundle() {
  return buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {createElement as h} from 'react';
    import {ModalProvider} from './lib/voom/modal.tsx';
    import {PlanWorkspace} from './components/voom/operating/PlanWorkspace.tsx';
    const owner='qa-plan-owner';
    const snapshot={timeZone:'Asia/Dubai',today:'2026-12-12',cadence:'3x_week',cadenceLabel:'3x per week',mode:'manual',selectedChannels:[],planId:null,planGoal:null,planValidFrom:null,planValidUntil:null,planDraftIds:[],items:[]};
    const item={id:'fictional-draft',kind:'instagram_post',channel:'instagram',title:'Terrace Coffee — fictional draft',typeLabel:'Instagram Post',state:'draft',stateLabel:'Draft',bucket:'drafts',scheduledAt:null};
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const calls=[],errors=[],checks=[];
    const originalError=console.error;
    console.error=(...args)=>{errors.push(args.map(String).join(' '));originalError(...args)};
    let failure=false;
    window.fetch=async(url,options={})=>{
      const method=options.method??'GET';calls.push({url:String(url),method});
      if(method!=='GET')throw Error('Fixture forbids writes');
      await sleep(35);
      if(url==='/api/plan/one-off')return new Response(JSON.stringify(failure?{error:'Synthetic unavailable read'}:{ownerId:owner,items:[item],limited:false}),{status:failure?503:200});
      if(url==='/api/plan/weekly-note')return new Response(JSON.stringify({ownerId:owner,week:'2026-12-07',until:'2026-12-13',note:''}));
      if(url==='/api/plan/weekly')return new Response(JSON.stringify({ownerId:owner,today:snapshot.today,until:'2026-12-18',timeZone:snapshot.timeZone,rows:[]}));
      if(url==='/api/voom/workflow?view=badges')return new Response(JSON.stringify({ownerId:owner,snapshot,attention:{counts:{approvals:0,problems:0,mediaWaits:0,needsYou:0}}}));
      throw Error('Unexpected fixture request: '+url);
    };
    const root=createRoot(document.getElementById('root'));
    let revision=0;
    const mount=()=>root.render(h(ModalProvider,{key:++revision},h(PlanWorkspace,{ownerId:owner,initial:snapshot,uncoveredDates:['2026-12-14','2026-12-17']})));
    const until=async(test)=>{for(let n=0;n<100;n++){if(test())return;await sleep(20)}throw Error('Timed out waiting for fixture')};
    const sections=()=>[...document.querySelectorAll('section[aria-labelledby="one-off-posts"]')];
    const settled=async()=>{
      await until(()=>document.getElementById('root').textContent.includes('Terrace Coffee — fictional draft'));
      await until(()=>!document.getElementById('root').textContent.includes('Updating Plan attention…'));
      await sleep(80);
    };
    const capture=(phase,errorExpected=false)=>{
      const rows=sections(),text=rows.map(row=>row.textContent).join(' ');
      const check={phase,sectionCount:rows.length,loadingCount:rows.filter(row=>row.textContent.includes('Updating individual posts…')).length,draftCount:rows.reduce((n,row)=>n+(row.textContent.includes(item.title)?1:0),0),statusCorrect:text.includes('Instagram Post · Draft · Unscheduled'),errorVisible:text.includes('Synthetic unavailable read'),weeklyContainsDraft:document.querySelector('[aria-label="Weekly review"]')?.textContent.includes(item.title)??false,plannedPostsZero:document.getElementById('root').textContent.includes('0Planned posts'),sectionTexts:rows.map(row=>row.textContent)};
      check.pass=check.sectionCount===1&&check.loadingCount===0&&!check.weeklyContainsDraft&&(errorExpected?check.errorVisible&&check.draftCount===0:check.draftCount===1&&check.statusCorrect);
      checks.push(check);
    };
    async function run(){
      mount();await settled();capture('initial');
      for(let n=1;n<=3;n++){
        window.dispatchEvent(new Event('voom:data-changed'));
        await sleep(180);await settled();capture('attention refresh '+n);
      }
      const layouts=[...document.querySelectorAll('[aria-label="Plan layout"] button')];
      for(const button of layouts){button.click();await sleep(80);capture('layout '+button.textContent)}
      failure=true;window.dispatchEvent(new Event('voom:data-changed'));
      await until(()=>sections().some(row=>row.textContent.includes('Synthetic unavailable read')));await sleep(100);capture('unavailable read',true);
      failure=false;
      const retry=sections().flatMap(row=>[...row.querySelectorAll('button')]).find(button=>button.textContent==='Retry loading individual posts');retry.click();
      await settled();capture('retry resolved');
      mount();await settled();window.dispatchEvent(new Event('voom:data-changed'));await sleep(180);await settled();capture('fresh mount and refresh');
      return {pass:checks.every(check=>check.pass)&&!errors.some(error=>/same key|unique.*key/i.test(error))&&calls.every(call=>call.method==='GET'),checks,duplicateKeyWarnings:errors.filter(error=>/same key|unique.*key/i.test(error)),calls};
    }
    run().then(result=>{document.getElementById('qa-plan-report').textContent=JSON.stringify(result,null,2);document.getElementById('qa-plan-result').textContent=result.pass?'PASS':'FAIL';document.title='QA-PLAN-001 '+(result.pass?'PASS':'FAIL')}).catch(error=>{document.getElementById('qa-plan-result').textContent='ERROR';document.getElementById('qa-plan-report').textContent=String(error.stack??error)});
  `);
}
export function planReconciliationDocument() {
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA-PLAN-001 running</title></head><body><h1 id="qa-plan-result">RUNNING</h1><pre id="qa-plan-report"></pre><div id="root"></div><script>'+planReconciliationBundle()+'</script></body></html>';
}
