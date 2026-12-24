import assert from 'node:assert/strict';import test from 'node:test';import {execFileSync} from 'node:child_process';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';import {createHash} from 'node:crypto';import {assertReviewedMigrations} from './helpers/reviewed-migrations.mjs';
const baseline='f588ec15164b08ce866f9fc662842602da3909fe';
// Files of the frozen set that a later, separately released change edited: the
// exact reviewed bytes. Any further edit fails here until it is reviewed too.
const REVIEWED_LATER={
  'lib/billing/entitlement-guard.ts':'e73ee34cf2c31d46b21f6f8801ca628be550d10b346b2fb6ceefb8146b7a17a3', // starter pictures (Wave 2.1) and gifted credits
  'lib/billing/ledger.ts':'748152fee8d2937e1b9860fb1aa2f209be215a8ff9c6724017c8baeaa4b7fac3', // weekly review, starter pictures and gifted credits
  'lib/billing/plans.ts':'8be953b76d0abd207e3f3e12fa9c4cc0117b112d494dd2bb1ca2cea469dee780', // starter Assisted and gifted-credit pictures on Free
  'lib/email/branded/types.ts':'a4bee78a90f1c84835b57c9fe24e67e2477f2250a94de1867ecf942f8f9dab35', // example address in a comment
  'lib/instagram/publish-flow.ts':'029773a9c2f0f1fd921f0af5a9e861b5831621d43f3a78d008f3cb0b763f21a4', // a lost write after publishing is confirmed, never resent (stress hardening)
  'lib/instagram/publish-queue.ts':'230e6fbe370ba425dc1901ff02b83a3f33e1cb0cf16bfd3baa2c550ec8fc57e1', // an uncertain post keeps its container (stress hardening)
  'lib/instagram/publish-worker.ts':'fc0a6611df50cf4a3e302aecff1044810b2d7f37dfab514d99d3d621e09045d0', // an uncertain post keeps its claim (stress hardening)
};
const sha256=value=>createHash('sha256').update(value).digest('hex');
const statements=sql=>sql.replace(/^\s*--.*$/gm,'').replace(/\n\s*\n/g,'\n');
test('every migration, publishing worker, queue, billing and email file is as frozen in Wave 0 or exactly as later reviewed',()=>{
 const paths=execFileSync('git',['ls-tree','-r','--name-only',baseline,'supabase/migrations','lib','app/api/cron'],{encoding:'utf8'}).trim().split('\n').filter(p=>p.startsWith('supabase/migrations/')||p.startsWith('app/api/cron/')||p.startsWith('lib/email/')||p.startsWith('lib/billing/')||/publish-(?:worker|flow|queue)/.test(p));
 assert.ok(paths.length>100);
 assertReviewedMigrations();
 const changed=execFileSync('git',['diff','--name-only',baseline,'--',...paths],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
 // Two old migrations had example names in comments replaced; what they execute never changed.
 const comments=['supabase/migrations/0023_instagram_token_key_rotation.sql','supabase/migrations/0041_branded_email_engine.sql'];
 assert.deepEqual(changed.sort(),[...Object.keys(REVIEWED_LATER),...comments].sort(),'nothing else in the frozen set differs');
 for(const path of comments)assert.equal(statements(readFileSync(path,'utf8')),statements(execFileSync('git',['show',baseline+':'+path],{encoding:'utf8'})),path);
 for(const [path,hash] of Object.entries(REVIEWED_LATER))assert.equal(sha256(readFileSync(path)),hash,path);
 const file='lib/social/server-drafts.ts',before=execFileSync('git',['show',baseline+':'+file],{encoding:'utf8'}),after=readFileSync(file,'utf8');
 const body=(source,name)=>ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true).statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText();
 // 0084 intentionally changes the mirrors after the approval write. Keep
 // every preceding approval decision/write byte-identical, allowing only
 // capture of the version returned by that write or the existing reschedule.
 const approval=source=>body(source,'updateSocialDraft').split('  // Calendar mirror:')[0]
   .replace('  let synchronizedVersion: number;\n','')
   .replace('{ data: rescheduled, error: rescheduleError }','{ error: rescheduleError }')
   .replace('    synchronizedVersion = Number(rescheduled?.content_version);\n','')
   .replace('  synchronizedVersion = Number(written.content_version);\n','');
 assert.equal(approval(after),approval(before),'social approval decisions and writes stay byte-identical except returned-version capture');
 // The direct TikTok check moved, unchanged, behind a wrapper that also withdraws a PostOnce row (0095).
 assert.equal(body(after,'cancelAndVerifyDirectTikTokQueue').replace('cancelAndVerifyDirectTikTokQueue','cancelAndVerifyTikTokQueue'),body(before,'cancelAndVerifyTikTokQueue'),'the direct TikTok cancellation check remains byte-identical');
 assert.equal(body(after,'cancelAndVerifyTikTokQueue').replace(/^\s*\/\/.*\n/gm,'').replace(/\s+/g,' '),'async function cancelAndVerifyTikTokQueue(admin: AdminClient, ownerId: string, draftId: string): Promise<void> { await cancelAndVerifyDirectTikTokQueue(admin, ownerId, draftId); if (readPostOnceRoutingConfig()) await cancelPostOnceTikTokForDraft(admin, ownerId, draftId); }');
 for(const name of ['cancelAndVerifyYouTubeQueue','syncSocialDraftToYouTubeQueue'])
   assert.equal(body(after,name),body(before,name),name+' remains byte-identical');
});
test('Plan build refuses a changed owner before rate limits, database, AI or workflow work',async()=>{
 let user='B',rateCalls=0;const exports={};const source=ts.transpileModule(readFileSync('app/api/plan/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const generic=new Proxy({},{get:()=>()=>{throw Error('Unexpected work before owner check');}});
 vm.runInNewContext(source,{exports,Response,require(name){if(name==='@/lib/voom/server-data')return {getCurrentUser:async()=>({id:user})};if(name==='@/lib/rate-limit')return {consumeAiRateLimit:async()=>{rateCalls++;return false;},rateLimitedResponse:()=>new Response('{}',{status:429})};return generic;}});
 const request=()=>new Request('https://local.invalid/api/plan',{method:'POST',headers:{'X-VOOM-Owner':'A','Content-Type':'application/json'},body:'{"cadence":"daily"}'});
 assert.equal((await exports.POST(request())).status,409);assert.equal(rateCalls,0);user='A';assert.equal((await exports.POST(request())).status,429);assert.equal(rateCalls,1);
});
