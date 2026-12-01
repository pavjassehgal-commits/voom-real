import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { importApp } from './helpers/rendered-surface.mjs';
import * as doubles from './helpers/generate-route-doubles.mjs';
const url = new URL('./helpers/generate-route-doubles.mjs', import.meta.url).href;
const io = new Set(['@/lib/ai','@/lib/media','@/lib/media/media-inspect','@/lib/media/image-overlay','@/lib/voom/server-data','@/lib/post/server-data','@/lib/mara/video-service','@/lib/mara/media-spend','@/lib/rate-limit','@/utils/supabase/admin']);
registerHooks({resolve(name,ctx,next){if(io.has(name)&&decodeURIComponent(ctx.parentURL??'').endsWith('/app/api/posts/[id]/generate/route.ts')) return {url,shortCircuit:true};return next(name,ctx);}});
const route=await importApp('app/api/posts/[id]/generate/route.ts');
const generate=body=>route.POST(new Request('http://voom.test/api/posts/'+doubles.POST_ID+'/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),{params:Promise.resolve({id:doubles.POST_ID})});

for(const [label,visual,body] of [
  ['existing visual, including old clients',{},{}],
  ['explicit image-only request on a manual draft',null,{preserveCopy:true}],
  ['existing visual cannot opt into a silent rewrite',{}, {preserveCopy:false}],
]) test('image generation preserves saved copy: '+label, async()=>{
  doubles.reset({plan:'pro',postOverrides:{visual}});
  const response=await generate(body);
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
  assert.equal(doubles.state.imageCalls,1);assert.equal(doubles.state.assetPuts,1);
  assert.equal(doubles.draftCopyWrites().length,0);
  assert.match((await response.json()).message,/saved title and caption were kept/);
});

test('first Create with MARA still stores generated copy after the visual', async()=>{
  doubles.reset({plan:'pro'});
  assert.equal((await generate({})).status,200);
  assert.equal(doubles.draftCopyWrites().length,1);
  assert.equal(doubles.draftCopyWrites()[0].patch.title,'Fresh concept');
  assert.match(doubles.draftCopyWrites()[0].patch.content,/New caption/);
});

test('a concurrent saved caption during image regeneration is never overwritten', async()=>{
  doubles.reset({plan:'pro',postOverrides:{visual:{}},onImage:async()=>{doubles.state.postOverrides.content='Owner edited in tab B';}});
  const response=await generate({preserveCopy:true});
  assert.equal(response.status,200);
  assert.equal(doubles.draftCopyWrites().length,0);
  assert.equal((await response.json()).post.content,'Owner edited in tab B');
});

test('refused credits and provider failure cannot change the caption', async()=>{
  doubles.reset({plan:'free',postOverrides:{visual:{}}});
  assert.equal((await generate({preserveCopy:true})).status,402);
  assert.equal(doubles.state.aiCalls,0);assert.equal(doubles.state.imageCalls,0);assert.equal(doubles.draftCopyWrites().length,0);
  doubles.reset({plan:'pro',imageFails:true,postOverrides:{visual:{}}});
  assert.equal((await generate({preserveCopy:true})).status,503);
  assert.equal(doubles.state.assetPuts,0);assert.equal(doubles.draftCopyWrites().length,0);
});

test('regenerating an approved post retains its exact approved title and caption',async()=>{
  doubles.reset({plan:'pro',postOverrides:{visual:{},status:'approved',internalState:'approved',title:'Owner approved title',content:'Owner approved caption ✓'}});
  const response=await generate({preserveCopy:true});assert.equal(response.status,200);assert.equal(doubles.draftCopyWrites().length,0);
  const body=await response.json();assert.equal(body.post.title,'Owner approved title');assert.equal(body.post.content,'Owner approved caption ✓');
});
