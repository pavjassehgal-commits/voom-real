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

test('an unavailable first-week build keeps saved setup incomplete and retryable, with no extra generation',async()=>{
 const owner='77777777-7777-4777-8777-777777777777';
 const initial={...setup.emptySetupDraft('Alex'),step:2,updatedAt:100,name:'Bean & Co.',description:'We roast coffee for our local community.',industry:'Restaurant / Café',goal:'More walk-in customers',channels:['Instagram'],cadence:'3x_week'};
 const cache=new Map([[setup.setupCacheKey(owner),JSON.stringify({ownerId:owner,draft:{...initial,updatedAt:200}})]]);
 const slots=[],effects=[],calls=[],requests=[],destinations=[];let cursor=0,tree,available=false;
 const source=ts.transpileModule(readFileSync(new URL('../components/voom/onboarding/ThreeScreenOnboarding.tsx',import.meta.url),'utf8'),{fileName:'ThreeScreenOnboarding.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 const state=initial=>{const index=cursor++;if(!(index in slots))slots[index]=initial;return [slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];};
 runInNewContext(source,{exports,Date,Promise,
  localStorage:{getItem:key=>cache.get(key)??null,setItem:(key,value)=>cache.set(key,value),removeItem:key=>cache.delete(key)},
  window:{setTimeout(fn){fn();return 1;},clearTimeout(){},location:{assign:value=>destinations.push(value)}},
  fetch:async(url,options)=>{calls.push('plan');assert.equal(url,'/api/plan');requests.push(JSON.parse(options.body));return {ok:available,status:available?200:503,json:async()=>available?{outcome:{state:'added'},snapshot:{items:[{id:'real-post'}]}}:{outcome:{state:'failed'},snapshot:{items:[]},error:"Your existing plan hasn't been changed. Try again."}};},
  require(name){
   if(name==='react/jsx-runtime')return jsx;
   if(name==='react')return {useState:state,useRef:value=>{const [ref]=state({current:value});return ref;},useEffect:fn=>effects.push(fn)};
   if(name==='next/navigation')return {useRouter:()=>({replace:value=>destinations.push(value)})};
   if(name.endsWith('/setup'))return setup;
   if(name.endsWith('/failure-text'))return failure;
   if(name.endsWith('/onboardingData'))return data;
   if(name.endsWith('/setup-actions'))return {saveSetupProgress:async()=>{calls.push('progress');return {ok:true};},prepareSetupWeek:async()=>{calls.push('prepare');return {ok:true};},completeSetupWeek:async()=>{calls.push('complete');return {ok:true};}};
   return {FORM:{field:'',area:''},ChannelGlyph:()=>null,VoomLogo:()=>null,BrandAssetsEditor:()=>null};
  }
 });
 const all=n=>Array.isArray(n)?n.flatMap(all):n?.props?[n,...all(n.props.children)]:[];
 const text=n=>Array.isArray(n)?n.map(text).join(''):n?.props?text(n.props.children):typeof n==='string'?n:'';
 const render=()=>{cursor=0;tree=exports.ThreeScreenOnboarding({ownerId:owner,completed:false,initial});};
 const build=()=>all(tree).find(n=>n.type==='button'&&text(n)==='Build my first week');
 render();effects[0]();render();assert.equal(build().props.disabled,false);
 build().props.onClick();await new Promise(setImmediate);render();
 assert.deepEqual(calls,['progress','prepare','plan']);assert.equal(requests.length,1);assert.equal(requests[0].stage,'planning_only');assert.match(text(tree),/Content generation is temporarily unavailable/);assert.match(text(tree),/setup progress is saved/);assert.doesNotMatch(text(tree),/existing plan/);assert.equal(destinations.length,0);assert.ok(cache.has(setup.setupCacheKey(owner)));assert.equal(build().props.disabled,false);
 await new Promise(setImmediate);assert.equal(requests.length,1,'no automatic retry or image request');
 available=true;build().props.onClick();await new Promise(setImmediate);render();
 assert.equal(requests.length,2);assert.equal(calls.filter(value=>value==='complete').length,1);assert.deepEqual(destinations,['/app/plan']);assert.equal(cache.has(setup.setupCacheKey(owner)),false);
});
