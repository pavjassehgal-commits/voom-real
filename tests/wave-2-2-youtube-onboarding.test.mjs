import assert from 'node:assert/strict';
import test from 'node:test';
import {importApp,documentFrom,measureRenderedPages,withClientBundle} from './helpers/rendered-surface.mjs';
import {buildClientBundle} from './helpers/client-bundle.mjs';

test('six primary destinations and Channels utility/YouTube access remain unchanged',async()=>{
  const {PRIMARY_NAV,UTILITY_NAV,primaryNavId}=await importApp('components/voom/shell/nav.ts');
  assert.deepEqual(PRIMARY_NAV.map(item=>item.n),['Home','Plan','Create','Library','Results','Brand']);
  assert.deepEqual(UTILITY_NAV.map(item=>item.n),['Channels','Settings']);
  assert.equal(primaryNavId('/app/youtube'),'connections');
  const {Q_CHANNELS,ONBOARDING_CHANNELS,onboardingChannels}=await importApp('lib/voom/onboardingData.ts');
  assert.equal(Q_CHANNELS.includes('YouTube'),true);
  assert.deepEqual(ONBOARDING_CHANNELS.map(item=>item.label),['Instagram','TikTok','LinkedIn']);
  assert.deepEqual(onboardingChannels(['Instagram']).map(item=>item.label),['Instagram','TikTok','LinkedIn']);
});

test('YouTube visibility and owner-bound recovery work at desktop and 375px',{
  skip:process.env.VOOM_RUN_WAVE22_BROWSER!=='1',
},async()=>{
  let bundle=buildClientBundle(`
    import {createRoot} from 'react-dom/client';
    import {createElement as h} from 'react';
    import {ThreeScreenOnboarding} from './components/voom/onboarding/ThreeScreenOnboarding.tsx';
    import {emptySetupDraft,setupCacheKey} from './lib/voom/setup.ts';
    window.__network=[];
    window.fetch=async(...args)=>{window.__network.push(String(args[0]));throw Error('No network permitted in this fixture')};
    const root=createRoot(document.getElementById('root'));let key=0;
    const draft=(channels=[])=>({...emptySetupDraft(),step:2,channels,name:'Coffee',description:'We roast coffee for our local community.',industry:'Restaurant / Café',goal:'More walk-in customers'});
    window.__render=(owner,channels=[],history=false)=>root.render(h(ThreeScreenOnboarding,{key:++key,ownerId:owner,completed:false,initial:draft(channels),hasYouTubeHistory:history}));
    window.__cache=(owner,claimedOwner)=>localStorage.setItem(setupCacheKey(owner),JSON.stringify({ownerId:claimedOwner,draft:{...draft(['YouTube']),updatedAt:123}}));
    window.__render('new-account');
  `);
  // Match Next's stable router identity. The generic fixture stub creates a
  // new router every render, which would restart the setup restoration effect.
  const routerStub='const useRouter = () => ({ push() { }, replace() { }, refresh() { }, prefetch() { }, back() { } });';
  assert.ok(bundle.includes(routerStub));
  bundle=bundle.replace(routerStub,'const fixtureRouter = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {} }; const useRouter = () => fixtureRouter;');
  assert.doesNotThrow(()=>new Function(bundle));
  const html=withClientBundle(await documentFrom('<div id="root"></div>'),bundle);
  const results=await measureRenderedPages([1440,375].map(width=>({name:String(width),width,height:1100,html,evaluate:`(async()=>{
    const wait=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,20))}throw Error('render timeout')};
    const ready=()=>!document.querySelector('fieldset')?.disabled;
    const yt=()=>[...document.querySelectorAll('label')].find(label=>label.textContent==='YouTube')?.querySelector('input');
    await wait(ready);const fresh=!yt()&&!document.body.textContent.includes('YouTube');
    window.__render('existing-account',['YouTube']);await wait(()=>ready()&&yt()?.checked);
    yt().click();await wait(()=>yt()&&!yt().checked);const canDeselect=Boolean(yt());
    window.__render('connected-account',[],true);await wait(()=>ready()&&yt()&&!yt().checked);const connectedUnchecked=!yt().checked;
    window.__render('new-account');await wait(()=>ready()&&!yt());const switched=!yt();
    window.__cache('new-account','existing-account');window.__render('new-account');await wait(ready);const foreignCacheHidden=!yt();
    window.__cache('returning-account','returning-account');window.__render('returning-account');await wait(()=>ready()&&yt()?.checked);
    yt().click();await wait(()=>yt()&&!yt().checked);const recoveredCanDeselect=Boolean(yt());
    return {fresh,canDeselect,connectedUnchecked,switched,foreignCacheHidden,recoveredCanDeselect,network:window.__network,overflow:document.documentElement.scrollWidth>innerWidth};
  })()`})));
  for(const result of results){
    assert.equal(result.evaluateError,null,JSON.stringify(result));
    assert.deepEqual(result.evaluate,{fresh:true,canDeselect:true,connectedUnchecked:true,switched:true,foreignCacheHidden:true,recoveredCanDeselect:true,network:[],overflow:false});
  }
});
