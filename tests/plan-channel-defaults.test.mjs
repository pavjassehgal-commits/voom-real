import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { resolvePlanChannels, resolveAutomatedPlanChannels } from '../lib/voom/workflow/channel-defaults.ts';

const OLD='aaaaaaaa-0000-4000-8000-000000000061';
const NEW='aaaaaaaa-0000-4000-8000-000000000062';

test('connected operational channels are defaults, explicit opt-outs win, and unsupported/unready connections do not grant execution',()=>{
  const readiness=[
    {channel:'instagram',connected:true,configured:true}, {channel:'tiktok',connected:true,configured:true},
    {channel:'youtube',connected:true,configured:false}, {channel:'linkedin',connected:false,configured:true},
  ];
  assert.deepEqual(resolvePlanChannels(['LinkedIn'], ['tiktok'], readiness), ['instagram','linkedin']);
  assert.deepEqual(resolvePlanChannels([], [], readiness), ['instagram','tiktok']);
  assert.deepEqual(resolvePlanChannels(['Instagram'], ['instagram'], readiness), ['tiktok']);
});

test('migration preserves prior channel choices, new businesses default in, and subsequent opt-outs persist',async()=>{
  const h=await createSupabaseLite({stopBefore:'0111_'});
  await h.db.query('insert into auth.users(id) values ($1),($2)',[OLD,NEW]);
  await h.db.query("insert into public.businesses(owner_user_id,preferred_channels) values($1,array['Instagram','youtube_short','Email'])",[OLD]);
  await h.applyPending();
  const get=async(owner)=>(await h.db.query('select automation_plan_channel_opt_outs as excluded from public.businesses where owner_user_id=$1',[owner])).rows[0].excluded.sort();
  assert.deepEqual(await get(OLD),['linkedin','tiktok']);
  await h.db.query("insert into public.businesses(owner_user_id,preferred_channels) values($1,array['Instagram'])",[NEW]);
  assert.deepEqual(await get(NEW),[]);
  await h.db.query("update public.businesses set preferred_channels=array['YouTube'] where owner_user_id=$1",[NEW]);
  assert.deepEqual(await get(NEW),['instagram']);
  await h.db.query("update public.businesses set preferred_channels=array['Instagram','YouTube'] where owner_user_id=$1",[NEW]);
  assert.deepEqual(await get(NEW),[]);
  await h.db.query("update public.businesses set automation_plan_channel_opt_outs=array['tiktok'] where owner_user_id=$1",[NEW]);
  assert.deepEqual(await get(NEW),['tiktok']);
  await assert.rejects(()=>h.db.query("update public.businesses set automation_plan_channel_opt_outs=array['email'] where owner_user_id=$1",[NEW]),/check constraint/);
  await h.db.query("select set_config('request.jwt.claim.sub',$1,false)",[NEW]);
  // Supabase grants its API roles access to auth.uid(); the isolated scaffold does not.
  await h.db.exec('grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated; set role authenticated');
  const call = async (expected, excluded, preferred, optOuts) => (await h.db.query('select public.save_plan_channel_preferences($1,$2,$3,$4) as saved',[expected,excluded,preferred,optOuts])).rows[0].saved;
  assert.equal(await call(['Instagram','YouTube'],['tiktok'],['Instagram'],['tiktok','youtube']),true);
  assert.equal(await call(['Instagram','YouTube'],['tiktok'],['YouTube'],[]),false, 'a stale tab cannot undo a newer choice');
  await h.db.exec('reset role');
  assert.deepEqual(await get(NEW),['tiktok','youtube']);
  assert.deepEqual(await get(OLD),['linkedin','tiktok'], 'another owner is untouched');
});

test('automated plans exclude selected disconnected and unconfigured channels, preserving opt-outs',()=>{
  const readiness=[{channel:'instagram',connected:true,configured:true},{channel:'tiktok',connected:true,configured:true},
    {channel:'youtube',connected:true,configured:false},{channel:'linkedin',connected:false,configured:true}];
  assert.deepEqual(resolveAutomatedPlanChannels(['LinkedIn','YouTube'],['tiktok'],readiness),['instagram']);
  assert.deepEqual(resolveAutomatedPlanChannels(['LinkedIn'],['instagram','tiktok'],readiness),[]);
  assert.deepEqual(resolvePlanChannels(['LinkedIn'],['tiktok'],readiness),['instagram','linkedin'],'stored/manual view remains intact');
});
