import assert from 'node:assert/strict';import test from 'node:test';import {execFileSync} from 'node:child_process';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const baseline='f588ec15164b08ce866f9fc662842602da3909fe';
test('Wave 0 leaves every existing migration, publishing worker, queue, billing and email implementation unchanged',()=>{
 const paths=execFileSync('git',['ls-tree','-r','--name-only',baseline,'supabase/migrations','lib','app/api/cron'],{encoding:'utf8'}).trim().split('\n').filter(p=>p.startsWith('supabase/migrations/')||p.startsWith('app/api/cron/')||p.startsWith('lib/email/')||p.startsWith('lib/billing/')||/publish-(?:worker|flow|queue)/.test(p));
 assert.ok(paths.length>100);assert.equal(execFileSync('git',['diff','--exit-code',baseline,'--',...paths],{encoding:'utf8'}),'');
 const file='lib/social/server-drafts.ts',before=execFileSync('git',['show',baseline+':'+file],{encoding:'utf8'}),after=readFileSync(file,'utf8');
 const body=source=>ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true).statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='updateSocialDraft').getText();
 assert.equal(body(after),body(before),'social approval/update behavior stays byte-identical');
});
test('Plan build refuses a changed owner before rate limits, database, AI or workflow work',async()=>{
 let user='B',rateCalls=0;const exports={};const source=ts.transpileModule(readFileSync('app/api/plan/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const generic=new Proxy({},{get:()=>()=>{throw Error('Unexpected work before owner check');}});
 vm.runInNewContext(source,{exports,Response,require(name){if(name==='@/lib/voom/server-data')return {getCurrentUser:async()=>({id:user})};if(name==='@/lib/rate-limit')return {consumeAiRateLimit:async()=>{rateCalls++;return false;},rateLimitedResponse:()=>new Response('{}',{status:429})};return generic;}});
 const request=()=>new Request('https://local.invalid/api/plan',{method:'POST',headers:{'X-VOOM-Owner':'A','Content-Type':'application/json'},body:'{"cadence":"daily"}'});
 assert.equal((await exports.POST(request())).status,409);assert.equal(rateCalls,0);user='A';assert.equal((await exports.POST(request())).status,429);assert.equal(rateCalls,1);
});
