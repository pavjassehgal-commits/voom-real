import assert from 'node:assert/strict';
import test from 'node:test';
import { editor } from './helpers/editor-harness.mjs';
import { importApp } from './helpers/rendered-surface.mjs';
const {createPlanAttentionReader}=await importApp('lib/voom/plan-attention-read.ts');
const FILE='components/voom/operating/PlanWorkspace.tsx';
const item={draftId:'p1',channel:'instagram',format:'post',status:'needs_approval',statusLabel:'Needs approval',concept:'Plan caption',dayLabel:'Mon',localDate:'2035-03-12',localTime:'2:00 PM',publishAt:'2035-03-12T10:00:00Z',approvalGranted:false};
const snapshot=(items=[item])=>({items,today:'2035-03-10',timeZone:'Asia/Dubai',mode:'manual',cadence:'3x_week',selectedChannels:['instagram']});
// A post that needs nothing keeps the week planned, so only the review count varies.
const calm={...item,draftId:'calm',status:'scheduled',statusLabel:'Scheduled',approvalGranted:true};
const empty=snapshot([calm]);
const props=(ownerId='A',initial=snapshot())=>({ownerId,initial,attentionDecisions:[],attentionOutsideHorizon:[]});
const result=(ownerId='A',initial=empty,n=0)=>new Response(JSON.stringify({ownerId,snapshot:initial,attention:{counts:{approvals:n,problems:0,mediaWaits:0,needsYou:n}}}));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
// The number of posts Plan says are waiting for the owner: its headline sentence,
// its state and its one primary action must all agree. '—' while unverified.
const value=ui=>{
  ui.render();const root=ui.all()[0],header=ui.all().find(n=>n.props.title==='Plan');
  if(/Updating Plan attention|Retry attention/.test(ui.text()))return '—';
  const said=/(\d+) posts? (?:is|are) ready for your review/.exec(ui.text(header.props.subtitle));
  const action=ui.text(ui.all(header.props.actions).find(n=>'data-plan-primary' in n.props));
  assert.equal(root.props['data-plan-progress']==='review',Boolean(said));assert.equal(/Review posts/.test(action),Boolean(said));
  return said?Number(said[1]):0;
};

test('real Plan component: refreshed props request current snapshot+attention atomically; late data cannot restore old count',async()=>{
  const requests=[];const ui=editor(FILE,props(),()=>{const d=deferred();requests.push(d);return d.promise;});
  assert.equal(value(ui),1);ui.updateProps(props('A',empty));await ui.settle();assert.equal(value(ui),'—');
  ui.event('voom:data-changed');await ui.settle();assert.equal(requests.length,2);
  requests[1].resolve(result());await ui.settle();assert.equal(value(ui),0);
  requests[0].resolve(result('A',snapshot(),1));await ui.settle();assert.equal(value(ui),0);ui.unmount();
});
test('real Plan component: an owner switch hides old counts immediately and rejects late previous-owner data',async()=>{
  const requests=[];const ui=editor(FILE,props(),()=>{const d=deferred();requests.push(d);return d.promise;});ui.event('voom:data-changed');await ui.settle();
  ui.updateProps(props('B',empty));assert.notEqual(value(ui),1);await ui.settle();requests[1].resolve(result('B'));await ui.settle();assert.equal(value(ui),0);
  requests[0].resolve(result('A',snapshot(),99));await ui.settle();assert.equal(value(ui),0);ui.unmount();
});
test('Plan reader: passive polls cannot abort active read; active changes invalidate it before async work',async()=>{
  const requests=[],applied=[];const reader=createPlanAttentionReader('A',x=>applied.push(x),()=>{},(_url,opts)=>{const d=deferred();requests.push({...d,opts});return d.promise;});
  const first=reader.refresh();void reader.refresh(true);void reader.refresh(true);assert.equal(requests.length,1);assert.equal(requests[0].opts.signal.aborted,false);
  const second=reader.refresh();assert.equal(requests[0].opts.signal.aborted,true);requests[1].resolve(result());await second;requests[0].resolve(result('A',snapshot(),9));await first;assert.equal(applied.length,1);assert.equal(applied[0].counts.approvals,0);reader.dispose();
});
test('Plan reader: timeout cannot apply late data; fresh request recovers and wrong-owner responses fail closed',async()=>{
  const requests=[],applied=[],states=[];const reader=createPlanAttentionReader('A',x=>applied.push(x),(pending,error)=>states.push({pending,error}),()=>{const d=deferred();requests.push(d);return d.promise;},15);
  await reader.refresh();assert.equal(states.at(-1).pending,false);assert.match(states.at(-1).error,/Retry/);
  const r2=reader.refresh();requests[1].resolve(result());await r2;requests[0].resolve(result('A',snapshot(),9));await new Promise(r=>setImmediate(r));assert.equal(applied.length,1);
  const wrong=reader.refresh();requests[2].resolve(result('B',snapshot(),100));await wrong;assert.equal(applied.length,1);assert.match(states.at(-1).error,/Retry/);reader.dispose();
});
test('real Plan component: failed refresh offers Retry and no stale count claim',async()=>{
 let fail=true;const ui=editor(FILE,props(),async()=>fail?new Response('{}',{status:503}):result());ui.event('voom:data-changed');await ui.settle();assert.equal(value(ui),'—');assert.match(ui.text(),/Retry attention/);fail=false;
 ui.all().find(n=>ui.text(n)==='Retry attention'&&n.props.onClick).props.onClick();await ui.settle();assert.equal(value(ui),0);ui.unmount();
});

test('notification bell content refreshes on changes and cannot accept an older or wrong-owner response',async()=>{
 const requests=[],news=[];const ui=editor('components/voom/modals/NotificationsModal.tsx',{},(url)=>{const d=deferred();(String(url).endsWith('view=updates')?news:requests).push(d);return d.promise;});await ui.settle();
 ui.event('voom:data-changed');await ui.settle();
 const payload=(ownerId,n)=>new Response(JSON.stringify({ownerId,attention:{approvals:[],problems:[],mediaWaits:[],counts:{needsYou:n}}}));
 requests[1].resolve(payload('A',2));await ui.settle();assert.equal(ui.all().find(n=>n.props.title==='Notifications').props.sub,'2 need you');
 requests[0].resolve(payload('A',9));await ui.settle();assert.equal(ui.all().find(n=>n.props.title==='Notifications').props.sub,'2 need you');
 ui.event('voom:data-changed');await ui.settle();requests[2].resolve(payload('B',99));await ui.settle();assert.equal(ui.all().find(n=>n.props.title==='Notifications').props.sub,'Counts unavailable');ui.unmount();
});

test('the bell says "all caught up" only when everything was read, and ignores older or wrong-owner news',async()=>{
 const update=(key,tone,draftId=null)=>({key,tone,draftId,title:`Title ${key}`,detail:'Detail',href:'/app/plan',at:null});
 const counts=(problems=[])=>new Response(JSON.stringify({ownerId:'A',attention:{approvals:[],problems,mediaWaits:[],counts:{needsYou:problems.length}}}));
 const news=(updates,campaignReviews=[],ownerId='A',status=200)=>new Response(JSON.stringify({ownerId,updates,campaignReviews}),{status});
 const show=async(feed,problems)=>{const ui=editor('components/voom/modals/NotificationsModal.tsx',{},async(url)=>String(url).endsWith('view=updates')?feed():counts(problems));await ui.settle();await ui.settle();const text=ui.text();ui.unmount();return text;};
 assert.match(await show(()=>news([])),/all caught up/);
 assert.doesNotMatch(await show(()=>new Promise(()=>{})),/all caught up/,'still loading');
 assert.match(await show(()=>new Promise(()=>{})),/Checking recent activity/);
 for(const feed of [()=>news(null),()=>news([],null),()=>news([],[],'B'),()=>news([],[],'A',503),()=>Promise.reject(new Error('offline'))]){
  const text=await show(feed);assert.doesNotMatch(text,/all caught up/);assert.match(text,/Recent activity couldn/);
 }
 const waiting=await show(()=>news([],[{id:'c',name:'Winter',waiting:2}]));assert.doesNotMatch(waiting,/all caught up/);assert.doesNotMatch(waiting,/couldn/);
 const requests=[];const ui=editor('components/voom/modals/NotificationsModal.tsx',{},(url)=>{if(!String(url).endsWith('view=updates'))return Promise.resolve(counts());const d=deferred();requests.push(d);return d.promise;});await ui.settle();
 const rows=()=>ui.all().filter(n=>n.props.update||String(n.props.title??'').startsWith('Title ')).map(n=>n.props.title);
 ui.event('voom:data-changed');await ui.settle();requests[1].resolve(news([update('new','good')]));await ui.settle();await ui.settle();assert.deepEqual(rows(),['Title new']);
 requests[0].resolve(news([update('old','problem')]));await ui.settle();await ui.settle();assert.deepEqual(rows(),['Title new']);ui.unmount();
});

test('partial Replenish refreshes saved recommendations instead of applying an older response snapshot',async()=>{
 const kept={...item,draftId:'kept',concept:'Fresh saved recommendation',status:'approved',approvalGranted:true};
 const calls=[];const ui=editor(FILE,props('A',empty),async(url,init={})=>{
  calls.push({url,init});if(init.method==='POST')return new Response(JSON.stringify({snapshot:snapshot(),outcome:{state:'failed',added:1,horizonStart:null,horizonEnd:null,addedChannelFormats:[]},error:'1 new recommendation was added. Retry for the rest.'}),{status:503});
  return result('A',snapshot([kept]),0);
 });
 // Replenish waits until this week's saved note is known to be read.
 const primary=()=>{ui.render();return ui.all(ui.all().find(n=>n.props.title==='Plan').props.actions).find(n=>'data-plan-primary' in n.props);};
 assert.equal(primary().props.disabled,true);const note=ui.all().find(n=>typeof n.props.onReady==='function');note.props.onReady(note.props.week);
 assert.equal(primary().props.disabled,false);assert.match(ui.text(primary()),/Replenish plan/);
 primary().props.onClick();await ui.settle();await ui.settle();
 assert.equal(calls[0].init.headers['X-VOOM-Owner'],'A');assert.equal(JSON.parse(calls[0].init.body).weeklyNoteWeek,note.props.week);assert.equal(value(ui),0);assert.match(ui.all().find(n=>n.props.outcome).props.error,/1 new recommendation was added/);const shown=[...ui.all().find(n=>n.props.itemsPerDay).props.itemsPerDay.values()].flat().map(i=>i.concept);assert.deepEqual(shown,['Fresh saved recommendation']);ui.unmount();
});
