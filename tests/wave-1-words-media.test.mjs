import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {importApp} from './helpers/rendered-surface.mjs';
registerHooks({resolve(s,c,next){if(s==='@/lib/billing/entitlement-guard')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`
  export async function guardAndReserveMedia(){globalThis.__wordGuard.reserves++;globalThis.__wordGuard.version=2;return {allow:true,reservation:{already:false}}}
  export async function releaseReservationOnFailure(){globalThis.__wordGuard.refunds++}
  export async function confirmReservation(){}
`)};return next(s,c)}});
const {produceWorkflowMedia,buildVisualPrompt}=await importApp('lib/voom/workflow/media.ts');
function db(){return {from(table){const q={select(){return q},eq(){return q},order(){return q},limit(){return q},maybeSingle:async()=>({data:table==='mara_drafts'?{status:'draft',content_version:globalThis.__wordGuard.version}:null,error:null})};return q}}}
const request={ownerId:'owner',draftId:'draft',conversationId:'conversation',contentType:'post',concept:'Reviewed idea',visualBrief:'Reviewed picture',expectedContentVersion:1,planId:'pro',allowAutomaticPaidMedia:false};

test('stale reviewed text refuses a picture before any credit reservation',async()=>{
  globalThis.__wordGuard={version:2,reserves:0,refunds:0};let calls=0;
  const result=await produceWorkflowMedia(db(),request,{explicit:true,deps:{generateImage:async()=>{calls++;throw Error('should not call')}}});
  assert.equal(result.code,'approval_content_changed');assert.equal(globalThis.__wordGuard.reserves,0);assert.equal(calls,0);
});
test('text changing after atomic reservation releases unused credits before any provider call',async()=>{
  globalThis.__wordGuard={version:1,reserves:0,refunds:0};let calls=0;
  const result=await produceWorkflowMedia(db(),request,{explicit:true,deps:{generateImage:async()=>{calls++;throw Error('should not call')}}});
  assert.equal(result.code,'approval_content_changed');assert.equal(globalThis.__wordGuard.reserves,1);assert.equal(globalThis.__wordGuard.refunds,1);assert.equal(calls,0);
});


test('picture prompt uses the approved caption as context without rewriting its saved text',()=>{
  const caption='Customer saved Saturday terrace caption.';
  const prompt=buildVisualPrompt({...request,approvedCaption:caption});
  assert.ok(prompt.includes(caption));assert.ok(prompt.includes('do not draw these words'));assert.ok(prompt.includes('no readable text'));assert.equal(caption,'Customer saved Saturday terrace caption.');
});
