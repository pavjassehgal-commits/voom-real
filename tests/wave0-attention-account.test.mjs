import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkflowCountStore } from '../lib/voom/workflow-counts.ts';
import { watchAccountBoundary } from '../lib/voom/account-boundary.ts';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const result = (ownerId, needsYou, approvals = needsYou, status = 200) => new Response(JSON.stringify({ownerId, attention:{counts:{needsYou,approvals}}}), {status});
const tick = () => new Promise(r => setImmediate(r));

test('badges use Release A needsYou and approvals, and a change during a read gets one follow-up', async () => {
  const requests=[];
  const store=createWorkflowCountStore((_url, options)=>{ const d=deferred(); requests.push({...d,options}); return d.promise; });
  const stop=store.subscribe('A',()=>{});
  store.refresh(true); store.refresh(true);
  assert.equal(requests.length,1);
  requests[0].resolve(result('A',7,3)); await tick();
  assert.equal(requests.length,2);
  assert.deepEqual(store.snapshot('A'),{attention:0,approvals:0},'pre-mutation response is not applied');
  requests[1].resolve(result('A',4,2)); await tick();
  assert.equal(requests.length,2);
  assert.deepEqual(store.snapshot('A'),{attention:4,approvals:2});
  stop(); store.setOwner(null);
});

test('switching owners clears counts synchronously; a late old-owner result cannot replace new counts', async () => {
  const requests=[];
  const store=createWorkflowCountStore((_url, options)=>{const d=deferred(); requests.push({...d,options}); return d.promise;});
  const stopA=store.subscribe('A',()=>{});
  requests[0].resolve(result('A',9)); await tick();
  void store.refresh();
  stopA(); const stopB=store.subscribe('B',()=>{});
  assert.deepEqual(store.snapshot('B'),{attention:0,approvals:0});
  assert.deepEqual(store.snapshot('A'),{attention:0,approvals:0});
  assert.equal(requests[1].options.signal.aborted,true);
  requests[2].resolve(result('B',2,1)); await tick();
  requests[1].resolve(result('A',99)); await tick();
  assert.deepEqual(store.snapshot('B'),{attention:2,approvals:1});
  stopB(); store.setOwner(null);
});

test('wrong-owner badge responses and sign-out never retain another account total', async () => {
  let next=result('A',5);
  const store=createWorkflowCountStore(async()=>next);
  const stop=store.subscribe('A',()=>{}); await tick();
  next=result('B',17); await store.refresh();
  assert.equal(store.snapshot('A').attention,0);
  next=result('A',5); await store.refresh();
  next=result(null,0,0,401); await store.refresh();
  assert.equal(store.snapshot('A').attention,0);
  store.setOwner(null); stop();
});

test('a failed read can recover without a refresh loop', async () => {
  let fail=true, calls=0;
  const store=createWorkflowCountStore(async()=>{calls++;if(fail) throw Error('offline');return result('A',3);});
  const stop=store.subscribe('A',()=>{}); await tick();
  assert.equal(calls,1); fail=false; await store.refresh(true);
  assert.deepEqual(store.snapshot('A'),{attention:3,approvals:3});
  assert.equal(calls,2); stop(); store.setOwner(null);
});

for(const [event,session,destination] of [['SIGNED_IN',{user:{id:'B'}},'/app'],['SIGNED_OUT',null,'/login'],['INITIAL_SESSION',{user:{id:'B'}},'/app']]) {
  test(`account boundary clears badge data before navigation on ${event}`, () => {
    let callback; const calls=[];
    const cleanup=watchAccountBoundary({onAuthStateChange(fn){callback=fn;return {data:{subscription:{unsubscribe(){calls.push('unsubscribe');}}}};}},'A',()=>calls.push('clear'),path=>calls.push(path));
    callback('TOKEN_REFRESHED',{user:{id:'A'}}); assert.deepEqual(calls,[]);
    callback(event,session); assert.deepEqual(calls,['clear',destination]);
    callback(event,session); assert.equal(calls.length,2);
    cleanup(); callback(event,session); assert.deepEqual(calls,['clear',destination,'unsubscribe']);
  });
}

test('returning to the shell refreshes same-account cached counts',async()=>{
  let value=2,calls=0;
  const store=createWorkflowCountStore(async()=>{calls++;return result('A',value);});
  const a=store.subscribe('A',()=>{});await tick();a();value=5;
  const b=store.subscribe('A',()=>{});await tick();
  assert.equal(calls,2);assert.equal(store.snapshot('A').attention,5);
  b();store.setOwner(null);
});
