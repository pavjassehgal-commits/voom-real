import assert from 'node:assert/strict';import test from 'node:test';import {execFileSync} from 'node:child_process';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';import {createHash} from 'node:crypto';import {assertReviewedMigrations} from './helpers/reviewed-migrations.mjs';
const baseline='f588ec15164b08ce866f9fc662842602da3909fe';
// Files of the frozen set that a later, separately released change edited: the
// exact reviewed bytes. Any further edit fails here until it is reviewed too.
const REVIEWED_LATER={
 'lib/billing/credits.ts':'688437139e3d116133342ce8e97ae587a6c91348a30d36c140b2f352e91a1fbb', // adds a price for films; every existing price is unchanged
 // One-click unsubscribe headers; what is sent, to whom and when is unchanged.
 'lib/email/branded/dispatch.ts':'75fc69c8de9fddb03a4fe61d9d93734ddd6a29c49c643bac99bbefc241c9ef57',
 'lib/email/branded/unsubscribe.ts':'498b54f87c90738f432f1f88058dc719ad01d8197fe4b2763562ae766faaf433',
 'lib/email/branded/renderer.ts':'94174fef95a2445de1adfa27480d2bf62a744e5dac8ff8d50d3eaf5aaa8919c9', // a long footer line wraps
 'lib/email/provider.ts':'0598114f8429c9eb36f4b1341c62f5b76c68c8024600ebaadf7a9852875a2945',
 'lib/email/providers/resend.ts':'57c867cdf61026be183f76c57411d503ffe13f886f07c4c98b5b9a622c2c00a8',
  'app/api/cron/email-flows/route.ts':'b3d6f820d258df38abae904ae2f28c64be195ee439d7d2f84fe633ef4f24cf69', // records a safe failure code
  'app/api/cron/instagram-performance/route.ts':'8f554c864a97e97d4e62cbd9fafd6423541f93dcfc1253351fe82f6a16212767', // records a safe failure code
  'app/api/cron/instagram-publish/route.ts':'8e754028f7599bd04c1e7d2074a52d44a83574fedbb5e0ae043b8940040e587c', // records a safe failure code
  'app/api/cron/media-generation/route.ts':'8d8046b146d23f6ab31a3559bb09a5b0ecfe4bab459ad5370b1e19afdbb73950', // records a safe failure code; sweeps missed refunds for failed videos (0125)
  'app/api/cron/tiktok-publish/route.ts':'4adc85d66f301e0000be0b7d5f7ae67ccb455e31ec496d9e830aebed4953741d', // records a safe failure code
  'app/api/cron/tiktok-reconcile/route.ts':'391d5cb21922754984a013f611e37ffc7af2c624de033c4dfc92d4a82099677c', // records a safe failure code
  'app/api/cron/transactional-email/route.ts':'209e85d08d0be54e044d2ce6e47567966d0d882f9d47e4ec38377b04ba5754de', // records a safe failure code
  'app/api/cron/trend-collection/route.ts':'0412fa5dcb33f9405b715cbfeddc362f008c1c6293256c62952c61004d11708e', // records a safe failure code
  'app/api/cron/weekly-plans/route.ts':'b1f1d62f437d914168ec1e2656e36f714099379e5189dce68962b3ef86c0a6a4', // records a safe failure code
  'app/api/cron/youtube-performance/route.ts':'8bd1b7e72e914be1d3c6e7d93bc6f1b6644d3f97e5ec0cf91c3d53408dfa8bd7', // records a safe failure code
  'app/api/cron/youtube-publish/route.ts':'bf0a9b29ebd186ac0818bcf58d0c8c256ac4efed43d526dc5b834acef1ab6f26', // records a safe failure code
  'app/api/cron/youtube-reconcile/route.ts':'0fc67d163d5f7acb0cf70d9a88eda3e7c43ffed398e4aa11a668948cde4da6f7', // records a safe failure code
  'lib/billing/entitlement-guard.ts':'e73ee34cf2c31d46b21f6f8801ca628be550d10b346b2fb6ceefb8146b7a17a3', // starter pictures (Wave 2.1) and gifted credits
  'lib/billing/ledger.ts':'748152fee8d2937e1b9860fb1aa2f209be215a8ff9c6724017c8baeaa4b7fac3', // weekly review, starter pictures and gifted credits
  'lib/billing/plans.ts':'8be953b76d0abd207e3f3e12fa9c4cc0117b112d494dd2bb1ca2cea469dee780', // starter Assisted and gifted-credit pictures on Free
  'lib/email/branded/types.ts':'a4bee78a90f1c84835b57c9fe24e67e2477f2250a94de1867ecf942f8f9dab35', // example address in a comment
  'lib/instagram/publish-flow.ts':'6f45f2729dacfe58c6e2cc18f2c0fb2dcd304790fe2a276d9da3f8dc492402df', // says when a Studio film holds AI footage; a lost write after publishing is confirmed, never resent (stress hardening); an unreadable connection is retried
  'lib/instagram/publish-queue.ts':'230e6fbe370ba425dc1901ff02b83a3f33e1cb0cf16bfd3baa2c550ec8fc57e1', // an uncertain post keeps its container (stress hardening)
  'lib/instagram/publish-worker.ts':'f27d274d97e6764297b2b44d2624806efaac9bc8ac6349de5afbef5a690cd995', // a test film is never published and a Studio film's AI footage is labelled; an uncertain post keeps its claim (stress hardening); an unreadable connection is retried
  'lib/tiktok/publish-flow.ts':'dbf9a6dd37014116b1461e39e960b27fd75bb56b1a216456dfdfd9f760076556', // the last failed try no longer promises another; an unreadable connection is retried
  'lib/tiktok/publish-worker.ts':'3dbeee530cb924e7cf7973e3259f2bf7f849bafd547aeaeed62bbdc4e50f7a6e', // a connection that can't be read is retried, never called missing
  'lib/youtube/publish-flow.ts':'df6f35ddc126ba606f6cb1ede84f604a3a77557517b97df4e935756221c073b4', // a connection that can't be read is retried, never called missing
  'lib/youtube/publish-worker.ts':'05993ca9607f0f5aa445156e29878ed94bce0132e0f5f2c2d7a99285daf74b73', // a connection that can't be read is retried, never called missing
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
