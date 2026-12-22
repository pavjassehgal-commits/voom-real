import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { featureVisible, discoveryHrefVisible, discoverableChannels, hasOwnedYouTubeHistory } from '../lib/voom/feature-visibility.ts';

for (const enabled of [false, true]) test(`shared discovery policy: switch ${enabled ? 'on' : 'off'}, legacy selections retained`, () => {
  for (const feature of ['email', 'campaigns', 'contacts', 'youtube']) assert.equal(featureVisible(feature, false, enabled), enabled);
  assert.equal(featureVisible('youtube', true, enabled), true);
  assert.equal(featureVisible('email', true, enabled), true);
  // 2026-12-13 owner decision: existing Campaigns/Contacts users keep them too.
  assert.equal(featureVisible('contacts', true, enabled), true);
  assert.equal(featureVisible('campaigns', true, enabled), true);
  for (const path of ['/app/campaigns', '/app/campaigns?id=1', '/app/contacts#people']) assert.equal(discoveryHrefVisible(path, enabled), enabled);
  assert.equal(discoveryHrefVisible('/app/brand', enabled), true);
  const saved = ['YouTube', 'Email', 'Legacy channel'];
  assert.deepEqual(discoverableChannels(['Instagram', 'TikTok', 'LinkedIn', 'YouTube', 'Email'], [], enabled), enabled ? ['Instagram', 'TikTok', 'LinkedIn', 'YouTube', 'Email'] : ['Instagram', 'TikTok', 'LinkedIn']);
  assert.deepEqual(discoverableChannels(['Instagram', 'YouTube', 'Email'], saved, enabled), ['Instagram', 'YouTube', 'Email']);
  assert.deepEqual(saved, ['YouTube', 'Email', 'Legacy channel']);
});

for (const flag of ['0', '1']) test(`real search route and navigation share build switch ${flag}; hidden tables are not queried`, () => {
  const code = `
    import './tests/helpers/server-only-shim.mjs';
    import { registerHooks } from 'node:module';
    const calls=[];
    const owner='aaaaaaaa-0000-4000-8000-000000000001';
    globalThis.db={from(table){const entry={table,filters:[]};calls.push(entry);const q={select(cols){entry.cols=cols;return q},eq(k,v){entry.filters.push([k,v]);return q},or(){return q},order(){return q},limit(){return q},is(){return q},then(resolve){return Promise.resolve(resolve({data:entry.cols==='id'?[]:[{id:owner,title:'Terrace',name:'Terrace',content:'Terrace',email:'fictional@example.invalid',status:'draft'}]}))}};return q}};
    registerHooks({resolve(s,c,next){const source=s==='@/lib/voom/server-data'?'export async function getCurrentUser(){return {id:"'+owner+'"}}':s==='@/utils/supabase/server'?'export async function createClient(){return globalThis.db}':null;return source?{url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true}:next(s,c)}});
    const {GET}=await import('./app/api/search/route.ts');
    const response=await GET(new Request('https://qa.invalid/api/search?q=terr'));
    const nav=await import('./components/voom/shell/nav.ts');
    const {onboardingChannels}=await import('./lib/voom/onboardingData.ts');
    const {oneOffChannels}=await import('./lib/voom/create/one-off.ts');
    console.log(JSON.stringify({status:response.status,body:await response.json(),calls,nav:nav.NAV[0].items.map(x=>x.id),setup:onboardingChannels([]).map(x=>x.label),create:oneOffChannels({youtube:false}).map(x=>x.label)}));
  `;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: new URL('../', import.meta.url), env: { ...process.env, NEXT_PUBLIC_VOOM_DEFERRED_FEATURES: flag }, encoding: 'utf8' }));
  assert.equal(result.status, 200);
  // Usage reads (select id, one row) decide discovery for owners with no Campaigns/Contacts history.
  const usageReads = result.calls.filter(x => x.cols === 'id');
  assert.deepEqual(usageReads.map(x => x.table), flag === '0' ? ['voom_campaigns', 'contacts', 'audiences'] : []);
  const tables = result.calls.filter(x => x.cols !== 'id').map(x => x.table);
  assert.deepEqual(tables, flag === '0' ? ['mara_drafts', 'content_calendar_items'] : ['mara_drafts', 'content_calendar_items', 'voom_campaigns', 'contacts', 'audiences']);
  for (const call of result.calls) assert.deepEqual(call.filters[0], [call.table === 'contacts' || call.table === 'audiences' ? 'owner_id' : 'owner_user_id', 'aaaaaaaa-0000-4000-8000-000000000001']);
  assert.deepEqual(result.body.groups.map(x => x.label), flag === '0' ? ['Content', 'Calendar'] : ['Content', 'Calendar', 'Campaigns', 'Contacts', 'Audiences']);
  assert.equal(result.nav.includes('campaigns'), flag === '1');
  assert.equal(result.nav.includes('contacts'), flag === '1');
  assert.equal(result.setup.includes('YouTube'), flag === '1');
  assert.equal(result.create.includes('YouTube'), flag === '1');
});

test('relevant discovery surfaces consume the common policy; deep links and saved values are not removed', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  for (const path of ['components/voom/shell/nav.ts', 'components/voom/shell/Topbar.tsx', 'app/api/search/route.ts', 'app/app/(shell)/connections/page.tsx', 'app/app/(shell)/settings/page.tsx', 'components/voom/brand/BrandHub.tsx', 'components/voom/operating/PlanWorkspace.tsx', 'app/app/(shell)/automations/page.tsx']) assert.match(read(path), /feature-visibility/);
  assert.match(read('app/app/(shell)/settings/page.tsx'), /SECTION_IDS\.has\(id\)/, 'legacy settings hashes still resolve');
  assert.match(read('app/app/(shell)/settings/page.tsx'), /preferredChannels: section === \"channels\" \? channels : brand\.channels/, 'other sections preserve stored channels');
  assert.match(read('app/app/(shell)/settings/page.tsx'), /planChannelOptOuts: channelOptOuts, planChannelExpected: channelSettings\.expected/, 'channel changes include CAS values and opt-outs');
  for (const path of ['app/app/(shell)/campaigns/page.tsx', 'app/app/(shell)/contacts/page.tsx', 'app/app/(shell)/youtube/page.tsx']) assert.doesNotMatch(read(path), /featureVisible|notFound\(\)/, 'deep links remain available');
});

test('owned disconnected/expired YouTube history stays manageable without selecting it or enabling deferred features', () => {
  for (const status of ['disconnected', 'expired', 'revoked', 'error', 'connected']) {
    assert.equal(hasOwnedYouTubeHistory({ status }), true);
    assert.deepEqual(discoverableChannels(['Instagram', 'YouTube', 'Email'], [], false, hasOwnedYouTubeHistory({ status })), ['Instagram', 'YouTube']);
  }
  for (const view of [null, undefined, { status: 'not_connected' }]) assert.equal(hasOwnedYouTubeHistory(view), false);
});

for (const flag of ['0', '1']) test(`Channels rendering matches discovery policy ${flag}, preserving owned disconnected history and saved Email`, () => {
  const code = `
    import {registerHooks} from 'node:module';
    import {importApp,react,renderToStaticMarkup} from './tests/helpers/rendered-surface.mjs';
    globalThis.fixtureChannels=[];globalThis.fixtureYouTube={connected:false,status:'not_connected',scopes:[],configured:false};
    registerHooks({resolve(s,c,next){let code=null;
      if(s==='@/lib/voom/operating-data')code='export async function getOperatingData(){return {user:{id:"fixture-owner"},business:{preferred_channels:globalThis.fixtureChannels},snapshot:{selectedChannels:globalThis.fixtureChannels.map(x=>x.toLowerCase())},coordinator:null}}';
      else if(s==='@/utils/supabase/admin')code='export function createAdminClient(){return {}}';
      else if(s==='@/lib/email/config')code='export function getResendAvailability(){return {configured:false}}';
      else if(/^@\\/lib\\/(instagram|youtube|tiktok|linkedin)\\/config$/.test(s)){const channel=s.split('/')[2];const name={instagram:'Instagram',youtube:'YouTube',tiktok:'TikTok',linkedin:'LinkedIn'}[channel];code='export function read'+name+'Config(){return null}';}
      else if(/^@\\/lib\\/(instagram|youtube|tiktok|linkedin)\\/data$/.test(s)){const channel=s.split('/')[2];const name={instagram:'Instagram',youtube:'YouTube',tiktok:'TikTok',linkedin:'LinkedIn'}[channel];code='export async function get'+name+'Connection(){return '+(channel==='youtube'?'globalThis.fixtureYouTube':'{connected:false,configured:false,status:"not_connected",scopes:[]}')+'}';}
      return code?{url:'data:text/javascript,'+encodeURIComponent(code),shortCircuit:true}:next(s,c)}});
    const {default:Page}=await importApp('app/app/(shell)/connections/page.tsx');
    const fresh=renderToStaticMarkup(await Page());
    globalThis.fixtureYouTube={connected:false,status:'disconnected',scopes:[],configured:false};
    globalThis.fixtureChannels=['Email'];
    const legacy=renderToStaticMarkup(await Page());
    console.log(JSON.stringify({fresh,legacy}));
  `;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd:new URL('../',import.meta.url), env:{...process.env,NEXT_PUBLIC_VOOM_DEFERRED_FEATURES:flag}, encoding:'utf8' }));
  assert.equal(/aria-label="YouTube —/.test(result.fresh),flag==='1');
  assert.equal(/aria-label="Email —/.test(result.fresh),flag==='1');
  assert.match(result.fresh,new RegExp(`0 of ${flag==='1'?'4':'3'} social accounts`));
  assert.match(result.legacy,/aria-label="YouTube —/);
  assert.match(result.legacy,/aria-label="Email —/);
  assert.match(result.legacy,/href="\/app\/settings#email"/);
});

test('pure shell and Create rules remain directly importable without Next alias hooks', () => {
  const code = `const nav=await import('./components/voom/shell/nav.ts');const create=await import('./lib/voom/create/one-off.ts');console.log(JSON.stringify({primary:nav.PRIMARY_NAV.length,formats:create.oneOffChannel('instagram',{youtube:false}).formats.map(x=>x.label)}))`;
  const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:new URL('../',import.meta.url),env:{...process.env,NEXT_PUBLIC_VOOM_DEFERRED_FEATURES:'0'},encoding:'utf8'}));
  assert.deepEqual(result,{primary:6,formats:['Post','Reel','Story']});
});
