import test from 'node:test';
import assert from 'node:assert/strict';
import { retryDeadlock } from '../lib/db/retry-deadlock.ts';

test('only rolled-back deadlocks retry, bounded; ambiguous errors never replay',async()=>{
 let calls=0;const success=await retryDeadlock(async()=>({error:++calls<3?{code:'40P01'}:null}));
 assert.equal(calls,3);assert.equal(success.error,null);
 calls=0;const locked=await retryDeadlock(async()=>{calls++;return {error:{code:'40P01'}}});
 assert.equal(calls,3);assert.equal(locked.error.code,'40P01');
 calls=0;await retryDeadlock(async()=>{calls++;return {error:{code:'08006'}}});assert.equal(calls,1);
});
