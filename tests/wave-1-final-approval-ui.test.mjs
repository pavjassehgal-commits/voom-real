import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {importApp} from './helpers/rendered-surface.mjs';
const helpers=await importApp('lib/voom/workflow/weekly-review.ts');
const owner='77777777-7777-4777-8777-777777777777';
const row=(id,channel='instagram')=>({item:{draftId:id,contentVersion:4,concept:'Saved '+channel,channel,dayLabel:'Monday',localTime:'16:00',publishAt:'2099-01-01T12:00:00Z',hasMedia:true,approvalGranted:false,status:'ready_for_approval',queueStatus:null,connectionReady:true,mediaPreviewUrl:'https://example.invalid/photo.png'},words:{id,version:4,fingerprint:'a'.repeat(64),title:'Reviewed '+channel,caption:'Exact saved customer words',description:'',script:[],mediaBrief:'Our photo',reviewed:true,hasMedia:true,imageSupported:channel==='instagram',credits:5,remaining:20,entitled:true}});
async function surface(){
 const rows=[row('11111111-1111-4111-8111-111111111111'),row('22222222-2222-4222-8222-222222222222','tiktok')];
 const slots=[],requests=[],opened=[],events=[];let refreshes=0,cursor=0,tree;
 const source=ts.transpileModule(readFileSync(new URL('../components/voom/operating/WeeklyReview.tsx',import.meta.url),'utf8'),{fileName:'WeeklyReview.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 const state=initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];};
 runInNewContext(source,{exports,Date,Event,crypto:{randomUUID},window:{dispatchEvent(event){events.push(event.type);}},
  fetch:async(_url,options={})=>{if(options.method==='POST'){const body=JSON.parse(options.body);requests.push(body);return {ok:true,json:async()=>({ownerId:owner,results:body.items.map(item=>({id:item.id,state:'succeeded',message:'Saved'}))})};}return {ok:true,json:async()=>({ownerId:owner,rows,today:'2099-01-01',until:'2099-01-07',timeZone:'Asia/Dubai'})};},
  require(name){if(name==='react/jsx-runtime')return jsx;if(name==='react')return {useState:state,useRef:initial=>{const [ref]=state({current:initial});return ref;},useEffect(){},useCallback:fn=>fn};if(name.includes('weekly-review'))return helpers;return {BTN:{outline:'',primary:'',quiet:''},ChannelGlyph:()=>null};}
 });
 const all=n=>Array.isArray(n)?n.flatMap(all):n?.props?[n,...all(n.props.children)]:[];
 const text=n=>Array.isArray(n)?n.map(text).join(''):n?.props?text(n.props.children):typeof n==='string'||typeof n==='number'?String(n):'';
 const render=()=>{cursor=0;tree=exports.WeeklyReview({ownerId:owner,snapshot:{today:'2099-01-01',planValidUntil:'2099-01-07',timeZone:'Asia/Dubai'},onOpen:id=>opened.push(id),onChanged(){refreshes++;}});};
 const button=label=>all(tree).find(n=>n.type==='button'&&text(n).startsWith(label));
 const settle=async()=>{await new Promise(setImmediate);render();};
 render();button('Refresh weekly status').props.onClick();await settle();
 return {rows,requests,opened,events,refreshes:()=>refreshes,render,settle,button,nodes:()=>all(tree),text:()=>text(tree),select(index){all(tree).filter(n=>n.type==='input')[index].props.onChange({target:{checked:true}});render();}};
}
test('weekly UI requires an exact-post final confirmation and suppresses duplicate clicks',async()=>{
 const ui=await surface();ui.select(0);ui.select(1);ui.button('Final approve selected').props.onClick();ui.render();
 assert.equal(ui.requests.length,0);assert.match(ui.text(),/Final approval for these exact posts/);assert.match(ui.text(),/Reviewed instagram · version 4/);assert.match(ui.text(),/Monday · 16:00 · Asia\/Dubai/);assert.match(ui.text(),/1 selected posts are excluded/);
 const confirm=ui.button('Confirm final approval of 1');confirm.props.onClick();confirm.props.onClick();await ui.settle();
 assert.equal(ui.requests.length,1);const sent=ui.requests[0];assert.equal(sent.action,'approve');assert.deepEqual(ui.events,['voom:data-changed']);assert.equal(ui.refreshes(),0,'the shared event already refreshes the parent');assert.equal(sent.totalCredits,0);assert.deepEqual(JSON.parse(JSON.stringify(sent.items)),[{id:ui.rows[0].words.id,version:4,fingerprint:'a'.repeat(64)}]);
});
test('cancelling final confirmation submits nothing and keeps individual review available',async()=>{
 const ui=await surface();ui.select(0);ui.button('Final approve selected').props.onClick();ui.render();ui.button('Cancel').props.onClick();ui.render();assert.equal(ui.requests.length,0);assert.doesNotMatch(ui.text(),/Final approval for these exact posts/);
 ui.button('Review or edit this post').props.onClick();assert.deepEqual(ui.opened,[ui.rows[0].item.draftId]);
});
test('a failed visual preview excludes that post from final bulk approval',async()=>{
 const ui=await surface();ui.select(0);ui.nodes().find(n=>n.type==='img').props.onError();ui.render();assert.equal(ui.button('Final approve selected').props.disabled,true);assert.equal(ui.requests.length,0);assert.match(ui.text(),/visual did not load/);
});
