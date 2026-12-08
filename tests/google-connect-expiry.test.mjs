import test from 'node:test';
import assert from 'node:assert/strict';
import { importApp } from './helpers/rendered-surface.mjs';
const { createGoogleConnectWindow,googleConnectRequestIsCurrent,googleConnectBrowserClock }=await importApp('lib/auth/google-connect-window.ts');
const { beginGoogleConnect,finishGoogleConnect }=await importApp('lib/auth/google-connect-service.ts');
function fixture(ms=600000) {
 let now=0,id=0,removed=0;
 const timers=new Map();
 const clock={now:()=>now,setTimeout:(callback,delay)=>{const key=++id;timers.set(key,{callback,at:now+delay});return key;},clearTimeout:(key)=>timers.delete(key)};
 const guard=createGoogleConnectWindow(ms,()=>removed++,clock);
 return {guard,timers,removed:()=>removed,advance(value,run=true){now+=value;if(run){for(const [key,timer] of [...timers])if(timer.at<=now){timers.delete(key);timer.callback();}}}};
}
test('Google control is removed at the exact deadline, once',()=>{
 const f=fixture();f.advance(599999);assert.equal(f.guard.check(),true);assert.equal(f.removed(),0);
 f.advance(1);assert.equal(f.guard.check(),false);assert.equal(f.removed(),1);assert.equal(f.guard.remainingMs(),0);
 f.guard.invalidate();assert.equal(f.removed(),1);
});
test('a background/throttled timer cannot admit a late Google callback',()=>{
 const f=fixture();f.advance(700000,false);assert.equal(f.removed(),0);
 assert.equal(f.guard.check(),false);assert.equal(f.removed(),1);
});
test('session invalidation removes the Google control before expiry',()=>{
 const f=fixture();f.guard.invalidate();assert.equal(f.guard.check(),false);assert.equal(f.removed(),1);assert.equal(f.timers.size,0);
});
test('old window cleanup cannot invalidate a replacement window',()=>{
 const old=fixture();old.guard.dispose();old.advance(700000);assert.equal(old.removed(),0);
 const current=fixture();assert.equal(current.guard.check(),true);
});
for(const ms of [0,-1,NaN,Infinity]) test(`invalid/expired lifetime ${ms} fails closed immediately`,()=>{
 const f=fixture(ms);assert.equal(f.guard.check(),false);assert.equal(f.removed(),1);
});
test('untrusted lifetime cannot extend the ten-minute maximum',()=>{
 const f=fixture(900000);f.advance(600000);assert.equal(f.guard.check(),false);
});
for(const status of [401,403,410,503]) test(`stale-session check HTTP ${status} denies the Google step`,async()=>{
 assert.equal(await googleConnectRequestIsCurrent('audit-request',async()=>new Response('{}',{status})),false);
});
test('a missing or malformed validation result fails closed',async()=>{
 assert.equal(await googleConnectRequestIsCurrent('audit-request',async()=>Response.json({enabled:true})),false);
 assert.equal(await googleConnectRequestIsCurrent('audit-request',async()=>new Response('not-json')),false);
});
test('failed session recheck cannot leave the Google step usable',async()=>{
 const f=fixture();const current=await googleConnectRequestIsCurrent('audit-request',async()=>{throw Error('offline');});
 if(!current)f.guard.invalidate();assert.equal(f.guard.check(),false);assert.equal(f.removed(),1);
});
test('same bound session remains usable; status recheck is non-cached',async()=>{
 const calls=[];assert.equal(await googleConnectRequestIsCurrent('audit-request',async(url,options)=>{calls.push({url,options});return Response.json({valid:true});}),true);
 assert.equal(calls[0].options.cache,'no-store');assert.equal(calls[0].url,'/api/auth/connect-google?request=audit-request');
});
const now=Date.parse('2026-12-06T20:00:00Z');
const ctx={userId:'owner',sessionId:'original-session',email:'owner@example.com'};
function deps(createdAt=new Date(now-90000).toISOString()) {
 const calls=[];
 return {calls,now:()=>now,rpc:async(args)=>{calls.push(args);return args.p_action==='read'?{created_at:createdAt,nonce_hash:'hash'}:{};},
 password:async()=>({userId:'owner',token:`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({sub:'owner',session_id:'fresh-session'})).toString('base64url')}.sig`})};
}
test('reauth does not restart the DB window; response carries the original deadline',async()=>{
 const d=deps();const ticket=await beginGoogleConnect(ctx,'not-logged',d);
 assert.equal(ticket.remainingMs,510000);assert.equal(ticket.expiresAt,'2026-12-06T20:08:30.000Z');
 assert.deepEqual(d.calls.map(x=>x.p_action),['begin','password','read']);
});
test('a proof expiring during password authentication never returns a usable ticket',async()=>{
 const d=deps(new Date(now-600000).toISOString());await assert.rejects(beginGoogleConnect(ctx,'not-logged',d),/connect_expired/);
 assert.equal(d.calls.at(-1).p_action,'fail');
});
test('a failed/stale authoritative deadline read cannot return a usable ticket',async()=>{
 const d=deps();d.rpc=async(args)=>{d.calls.push(args);if(args.p_action==='read'||args.p_action==='fail')throw Error('connect_expired');return {};};
 await assert.rejects(beginGoogleConnect(ctx,'not-logged',d),/connect_expired/);
});
test('changed session is rejected before Google credential verification or approval',async()=>{
 let googleCalled=false,approved=false;
 const d={rpc:async(args)=>{if(args.p_action==='read')throw Error('connect_expired');if(args.p_action==='approve')approved=true;return {};},google:async()=>{googleCalled=true;return {};},password:async()=>{throw Error('unused');}};
 await assert.rejects(finishGoogleConnect({...ctx,sessionId:'changed-session'},'ticket','binding','credential','client',d),/connect_expired/);
 assert.equal(googleCalled,false);assert.equal(approved,false);
});

test('backwards wall-clock adjustment never extends the browser guard',()=>{
 let mono=100,wall=10000;const clock=googleConnectBrowserClock(()=>mono,()=>wall);mono+=600000;wall-=3600000;assert.equal(clock.now(),600000);
});
test('wall clock catches system sleep when the monotonic clock pauses',()=>{
 let mono=100,wall=10000;const clock=googleConnectBrowserClock(()=>mono,()=>wall);wall+=600001;assert.equal(clock.now(),600001);
 const f=fixture();f.advance(clock.now(),false);assert.equal(f.guard.check(),false);
});
