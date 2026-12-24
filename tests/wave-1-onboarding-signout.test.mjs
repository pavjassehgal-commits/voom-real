import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {importApp} from './helpers/rendered-surface.mjs';
const setup=await importApp('lib/voom/setup.ts');
const data=await importApp('lib/voom/onboardingData.ts');
const failure=await importApp('lib/voom/failure-text.ts');
const {signOutAcrossTabs}=await importApp('lib/voom/account-boundary.ts');
const A='77777777-7777-4777-8777-777777777777',B='88888888-8888-4888-8888-888888888888';
const tick=()=>new Promise(setImmediate);
function surface(step,{waitSave=false,saveFails=false,logoutFails=false}={}){
 const initial={...setup.emptySetupDraft('Alex'),step,updatedAt:100,name:'Private A business',description:'We roast coffee for our local community.',industry:'Restaurant / Café',goal:'More walk-in customers',channels:['Instagram']};
 const latest={...initial,updatedAt:200};
 const cache=new Map([[setup.setupCacheKey(A),JSON.stringify({ownerId:A,draft:latest})],[setup.setupCacheKey(B),'B private recovery data']]);
 const durable=new Map(),slots=[],effects=[],calls=[];let cursor=0,tree,currentOwner=A,releaseSave;
 const saving=new Promise(resolve=>{releaseSave=resolve;});
 const source=ts.transpileModule(readFileSync(new URL('../components/voom/onboarding/ThreeScreenOnboarding.tsx',import.meta.url),'utf8'),{fileName:'ThreeScreenOnboarding.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 const state=initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];};
 runInNewContext(source,{exports,Date,Promise,Error,
  localStorage:{getItem:key=>cache.get(key)??null,setItem:(key,value)=>cache.set(key,value),removeItem:key=>cache.delete(key)},
  window:{setTimeout(fn){fn();return 1;},clearTimeout(){},location:{assign:href=>calls.push(href)}},
  fetch:async()=>{throw Error('Sign-out must not generate any content');},
  require(name){
   if(name==='react/jsx-runtime')return jsx;
   if(name==='react')return {useState:state,useRef:value=>{const [ref]=state({current:value});return ref;},useEffect:fn=>effects.push(fn)};
   if(name==='next/navigation')return {useRouter:()=>({replace:href=>calls.push(href)})};
   if(name.endsWith('/setup'))return setup;
   if(name.endsWith('/failure-text'))return failure;
   if(name.endsWith('/onboardingData'))return data;
   if(name.endsWith('/workflow-counts'))return {workflowCountStore:{setOwner:owner=>calls.push(['counts',owner])}};
   if(name.endsWith('/account-boundary'))return {signOutAcrossTabs:(logout,owner,navigate)=>signOutAcrossTabs(logout,owner,navigate,()=>({postMessage:message=>calls.push(message),close(){}}))};
   if(name.endsWith('/setup-actions'))return {
    saveSetupProgress:async(owner,draft)=>{assert.equal(owner,A);calls.push('save');if(waitSave)await saving;if(saveFails)return {ok:false,error:'Save unavailable'};durable.set(owner,JSON.parse(JSON.stringify(draft)));return {ok:true};},
    signOutSetup:async owner=>{if(owner!==currentOwner)throw Error('Your account changed. Reload before signing out.');calls.push('logout');if(logoutFails)throw Error('Sign out failed. Please retry.');currentOwner=null;},
   };
   return {FORM:{field:'',area:''},ChannelGlyph:()=>null,VoomLogo:()=>null,BrandAssetsEditor:()=>null};
  }
 });
 const all=n=>Array.isArray(n)?n.flatMap(all):n?.props?[n,...all(n.props.children)]:[];
 const text=n=>Array.isArray(n)?n.map(text).join(''):n?.props?text(n.props.children):typeof n==='string'?n:'';
 const render=()=>{cursor=0;tree=exports.ThreeScreenOnboarding({ownerId:A,completed:false,initial});};
 const button=()=>all(tree).find(n=>n.type==='button'&&text(n)==='Sign out');
 render();effects[0]();render();
 return {render,button,calls,cache,durable,releaseSave,owner:()=>currentOwner,switchOwner:()=>{currentOwner=B;},text:()=>text(tree)};
}
for(const step of [0,1,2])test(`screen ${step+1} exposes accessible sign-out and preserves durable progress before clearing session/state`,async()=>{
 const ui=surface(step);const button=ui.button();assert.equal(button.props.type,'button');assert.equal(button.props.disabled,false);assert.match(button.props.className,/min-h-11/);
 button.props.onClick();await tick();ui.render();
 assert.equal(ui.owner(),null);assert.equal(ui.durable.get(A).step,step);assert.equal(ui.durable.get(A).name,'Private A business');assert.equal(ui.cache.has(setup.setupCacheKey(A)),false);assert.equal(ui.cache.get(setup.setupCacheKey(B)),'B private recovery data');
 assert.deepEqual(ui.calls.slice(0,2),['save','logout']);assert.deepEqual(ui.calls[2],{type:'SIGNED_OUT',ownerId:A});assert.deepEqual(ui.calls.at(-2),['counts',null]);assert.equal(ui.calls.at(-1),'/login');assert.doesNotMatch(ui.text(),/Private A business/);
});
test('sign-out waits for pending progress and ignores duplicate clicks',async()=>{
 const ui=surface(2,{waitSave:true});const button=ui.button();button.props.onClick();button.props.onClick();await tick();assert.deepEqual(ui.calls,['save']);assert.equal(ui.owner(),A);
 ui.releaseSave();await tick();assert.equal(ui.calls.filter(call=>call==='logout').length,1);assert.equal(ui.calls.at(-1),'/login');
});
for(const failure of ['saveFails','logoutFails'])test(`${failure} leaves recovery data and session available for retry`,async()=>{
 const ui=surface(1,{[failure]:true});ui.button().props.onClick();await tick();ui.render();assert.equal(ui.owner(),A);assert.ok(ui.cache.has(setup.setupCacheKey(A)));assert.ok(ui.button());assert.equal(ui.calls.includes('/login'),false);assert.match(ui.text(),failure==='saveFails'?/Save your setup progress/:/Sign out failed/);
 if(failure==='saveFails')assert.equal(ui.calls.includes('logout'),false);
});
test('switching accounts during a pending save cannot sign out the new owner or clear its cache',async()=>{
 const ui=surface(0,{waitSave:true});ui.button().props.onClick();await tick();ui.switchOwner();ui.releaseSave();await tick();ui.render();
 assert.equal(ui.owner(),B);assert.equal(ui.calls.includes('logout'),false);assert.equal(ui.cache.get(setup.setupCacheKey(B)),'B private recovery data');assert.match(ui.text(),/account changed/);
});
