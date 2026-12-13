import test from 'node:test';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier,context,nextResolve){if(specifier==='next/server')return {url:new URL('../node_modules/next/server.js',import.meta.url).href,shortCircuit:true};return nextResolve(specifier,context);}});
import assert from 'node:assert/strict';
import { importApp } from './helpers/rendered-surface.mjs';
process.env.NEXT_PUBLIC_SUPABASE_URL='https://sandbox.example.invalid';
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='test-public-key';
const { GET,POST }=await importApp('app/api/auth/connect-google/route.ts');
const origin='https://connect.example.test';
function enabled(){process.env.VOOM_GOOGLE_CONNECT_ENABLED='true'; process.env.VOOM_GOOGLE_CONNECT_CLIENT_ID='test.apps.googleusercontent.com';process.env.VOOM_GOOGLE_CONNECT_ORIGIN=origin;delete process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK;}
function request(headers={},url=origin){return new Request(url+'/api/auth/connect-google',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:'{}'});}
test('disabled feature creates no proof and gives no client configuration',async()=>{
 delete process.env.VOOM_GOOGLE_CONNECT_ENABLED;
 assert.deepEqual(await (await GET()).json(),{enabled:false}); assert.equal((await POST(request())).status,503);
});
for(const [name,headers,url] of [
 ['cross-origin',{Origin:'https://evil.example'}],['null Origin',{Origin:'null'}],['missing Origin',{Origin:''}],
 ['cross-site fetch',{'sec-fetch-site':'cross-site'}],['form content type',{'Content-Type':'application/x-www-form-urlencoded'}],
 ['host mismatch',{},'https://evil.example'],
]) test(`CSRF: deny ${name} before authentication`,async()=>{enabled();assert.equal((await POST(request(headers,url))).status,403);});
test('valid same-origin anonymous request cannot approve; configuration is private/no-store',async()=>{
 enabled();const response=await POST(request());assert.equal(response.status,401);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.equal((await GET()).status,401);
});
test('invalid configured origin fails closed',async()=>{enabled();process.env.VOOM_GOOGLE_CONNECT_ORIGIN='bad URL';assert.equal((await POST(request())).status,503);});
test('staging callback mode requires a valid server-provided Vercel deployment host',async()=>{
 enabled();process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK='true';process.env.VERCEL_URL='evil.example';assert.equal((await POST(request())).status,503);
 process.env.VERCEL_URL='protected-preview.vercel.app';delete process.env.VOOM_GOOGLE_CONNECT_ORIGIN;assert.equal((await POST(request())).status,403);
 assert.equal((await POST(request({Origin:'https://protected-preview.vercel.app'},'https://protected-preview.vercel.app'))).status,401);
});
