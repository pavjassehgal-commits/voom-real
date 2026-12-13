import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { importApp } from './helpers/rendered-surface.mjs';
registerHooks({resolve(specifier,context,nextResolve){if(specifier==='next/server')return {url:new URL('../node_modules/next/server.js',import.meta.url).href,shortCircuit:true};return nextResolve(specifier,context);}});
process.env.NEXT_PUBLIC_SUPABASE_URL='https://sandbox.example.invalid';
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='test-key';
process.env.VOOM_GOOGLE_CONNECT_ENABLED='true';
process.env.VOOM_GOOGLE_CONNECT_CLIENT_ID='sandbox.apps.googleusercontent.com';
process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK='true';
process.env.VERCEL_URL='immutable-preview.vercel.app';
process.env.VOOM_GOOGLE_CONNECT_ORIGIN='https://google-connect-staging.voom.today';
const {POST}=await importApp('app/api/auth/connect-google/route.ts');
const configured=process.env.VOOM_GOOGLE_CONNECT_ORIGIN;
const request=(url,origin=url)=>new Request(url+'/api/auth/connect-google',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'});
test('configured first-party host reaches authentication without granting anonymous access',async()=>{
 assert.equal((await POST(request(configured))).status,401);
});
test('immutable alias cannot collect proofs after switching to the first-party origin',async()=>{
 assert.equal((await POST(request('https://immutable-preview.vercel.app'))).status,403);
});
test('spoofed origin cannot authorize an unrelated host',async()=>{
 assert.equal((await POST(request('https://unrelated.example',configured))).status,403);
});
test('different incoming origin cannot authorize the configured host',async()=>{
 assert.equal((await POST(request(configured,'https://unrelated.example'))).status,403);
});
