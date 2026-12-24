import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {importApp} from './helpers/rendered-surface.mjs';

// Regression: Production showed "2026-12-04 – 2026-10-05" in Plan's weekly
// review because the active plan's stored end date was older than today.
const helpers=await importApp('lib/voom/workflow/weekly-review.ts');
const {weeklyPeriodLabel}=helpers;

test('a current week reads as a forward, human date range in the business timezone',()=>{
  assert.equal(weeklyPeriodLabel('2026-12-01','2026-12-07','Asia/Dubai'),'1 Dec – 7 Dec 2026 · Asia/Dubai');
  assert.equal(weeklyPeriodLabel('2026-12-29','2027-01-04','Asia/Dubai'),'29 Dec 2026 – 4 Jan 2027 · Asia/Dubai');
  assert.equal(weeklyPeriodLabel('2026-12-05','2026-12-05','UTC'),'5 Dec 2026 · UTC');
});

test('an end date before today is never shown as a backwards range',()=>{
  const label=weeklyPeriodLabel('2026-12-04','2026-10-05','Asia/Dubai');
  assert.equal(label,"This plan's dates ended on 5 Oct 2026 · Asia/Dubai");
  assert.doesNotMatch(label,/2026-12-04|–/);
});

test('missing or malformed dates fail safe instead of printing null or raw values',()=>{
  assert.equal(weeklyPeriodLabel('2026-12-04',null,'Asia/Dubai'),'From 4 Dec 2026 · Asia/Dubai');
  assert.equal(weeklyPeriodLabel('2026-12-04','not-a-date','Asia/Dubai'),'From 4 Dec 2026 · Asia/Dubai');
  assert.equal(weeklyPeriodLabel('2026-02-30','2026-03-05','UTC'),'UTC');
  assert.equal(weeklyPeriodLabel(null,null,null),'');
});

test('dates are calendar dates: formatting never shifts them across the day boundary',()=>{
  // Plan dates are already business-local; a far-east/west zone must not move them.
  assert.equal(weeklyPeriodLabel('2026-12-01','2026-12-07','Pacific/Kiritimati'),'1 Dec – 7 Dec 2026 · Pacific/Kiritimati');
  assert.equal(weeklyPeriodLabel('2026-12-01','2026-12-07','Pacific/Pago_Pago'),'1 Dec – 7 Dec 2026 · Pacific/Pago_Pago');
});

test('the weekly review renders the server period through the safe label',async()=>{
  const source=ts.transpileModule(readFileSync(new URL('../components/voom/operating/WeeklyReview.tsx',import.meta.url),'utf8'),{fileName:'WeeklyReview.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const owner='77777777-7777-4777-8777-777777777777';
  // The section shows only while a post still needs the owner.
  const row={item:{draftId:'d1',status:'needs_approval',channel:'instagram',contentVersion:1,approvalGranted:false,mediaStatus:null,queueStatus:null,failedStage:null,concept:'Synthetic post',localDate:'2026-12-04'},words:null};
  assert.equal(helpers.weeklyNeedsReview(row),true);
  const slots=[];let cursor=0,tree;const exports={};
  const state=initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];};
  runInNewContext(source,{exports,Date,Event,window:{dispatchEvent(){}},
    fetch:async()=>({ok:true,json:async()=>({ownerId:owner,rows:[row],today:'2026-12-04',until:'2026-10-05',timeZone:'Asia/Dubai'})}),
    require(name){if(name==='react/jsx-runtime')return jsx;if(name==='react')return {useState:state,useRef:initial=>{const [ref]=state({current:initial});return ref;},useEffect(){},useCallback:fn=>fn};if(name.includes('weekly-review'))return helpers;return {BTN:{outline:'',primary:'',quiet:''},ChannelGlyph:()=>null};}});
  const all=n=>Array.isArray(n)?n.flatMap(all):n?.props?[n,...all(n.props.children)]:[];
  const text=n=>Array.isArray(n)?n.map(text).join(''):n?.props?text(n.props.children):typeof n==='string'||typeof n==='number'?String(n):'';
  const render=()=>{cursor=0;tree=exports.WeeklyReview({ownerId:owner,snapshot:{today:'2026-12-04',planValidUntil:null,timeZone:'Asia/Dubai'},onOpen(){},onChanged(){}});};
  render();
  assert.match(text(tree),/From 4 Dec 2026 · Asia\/Dubai/);
  assert.doesNotMatch(text(tree),/null/);
  all(tree).find(n=>n.type==='button'&&text(n).startsWith('Refresh weekly status')).props.onClick();
  await new Promise(setImmediate);render();
  assert.match(text(tree),/This plan's dates ended on 5 Oct 2026 · Asia\/Dubai/);
  assert.doesNotMatch(text(tree),/2026-12-04 – 2026-10-05/);
});
