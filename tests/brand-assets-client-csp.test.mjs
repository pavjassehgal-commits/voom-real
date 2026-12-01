import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClientBundle } from './helpers/client-bundle.mjs';
import { importApp } from './helpers/rendered-surface.mjs';

test('VoomProvider client graph excludes Zod and its eval capability probe', () => {
  const bundle = buildClientBundle(`import {VoomProvider} from './lib/voom/store'; window.Provider=VoomProvider;`);
  assert.doesNotMatch(bundle, /node_modules[/\\]zod[/\\]/);
  assert.doesNotMatch(bundle, /new F\(""\)/);
});

test('real asset editing helpers execute with dynamic code generation forbidden', () => {
  const bundle = buildClientBundle(`import * as assets from './lib/brand/assets-client'; window.assets=assets;`);
  const sandbox = { window: {} };
  runInNewContext(bundle, sandbox, { contextCodeGeneration: { strings: false, wasm: false }, timeout: 1000 });
  const a = sandbox.window.assets;
  const asset = {path:'synthetic',kind:'past_post',description:'Owner text',chips:[],look:'',describedBy:'owner'};
  const added = a.withAddedAsset([],asset);
  assert.equal(added.length,1);
  assert.equal(a.withAssetText(added,'synthetic',{description:'Late AI text'},'mara')[0].description,'Owner text');
  assert.equal(a.withoutAsset(added,'synthetic').length,0);
  const colours = a.coloursAfterLogo(null,{primary:'#112233',secondary:'#445566'});
  assert.equal(colours.primary,'#112233');
  assert.equal(a.coloursAfterWebsite(colours,{primary:'#778899',secondary:null}).primary,'#112233');
  assert.equal(a.coloursAfterLogoRemoved(a.coloursAfterWebsite(colours,{primary:'#778899',secondary:null})).primary,'#778899');
});

test('validation facade retains schema rejection, defaults and unknown-field stripping', async () => {
  const a = await importApp('lib/brand/assets.ts');
  const client = await importApp('lib/brand/assets-client.ts');
  assert.equal(a.withAssetText,client.withAssetText);
  const id='33333333-3333-4333-8333-333333333333';
  const asset={id,kind:'logo',path:`${id}/logo/${id}.png`,mimeType:'image/png',byteSize:1};
  const clean=a.cleanBrandAssets([{...asset,unexpected:true}]);
  assert.equal(clean[0].description,'');
  assert.equal(Object.hasOwn(clean[0],'unexpected'),false);
  for(const invalid of [{id:'invalid'},{kind:'other'},{path:'foreign.png'},{mimeType:'text/html'},
    {byteSize:0},{byteSize:1.5},{byteSize:10*1024*1024+1},{description:7},{chips:[1]},{describedBy:'untrusted'}]){
    assert.equal(a.cleanBrandAssets([{...asset,...invalid}]),null,JSON.stringify(invalid));
  }
});
