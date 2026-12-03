/** Combined actual setup actions + real embedded PostgreSQL. No hosted services. */
import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
registerHooks({resolve(specifier,context,next){
  const modules={
    '@/utils/supabase/server':'export async function createClient(){return globalThis.__wave2.client(globalThis.__wave2.owner)}',
    '@/utils/supabase/admin':'export function createAdminClient(){return globalThis.__wave2.client(null)}',
    './workflow/read':'export async function loadWorkflowSnapshot(){return {today:"2026-12-03",planValidUntil:"2026-12-09",items:[{localDate:"2026-12-03",status:"draft",failedStage:null}]}}',
  };
  return modules[specifier]?{url:'data:text/javascript,'+encodeURIComponent(modules[specifier]),shortCircuit:true}:next(specifier,context);
}});
import {importApp,react,renderToStaticMarkup} from './helpers/rendered-surface.mjs';
const originalFetch=globalThis.fetch;
globalThis.fetch=async()=>{throw new Error('Network forbidden in isolated integration tests')};
const setup=await importApp('lib/voom/setup.ts');
const actions=await importApp('lib/voom/setup-actions.ts');
const {ThreeScreenOnboarding}=await importApp('components/voom/onboarding/ThreeScreenOnboarding.tsx');
const {guardAndReserveMedia}=await importApp('lib/billing/entitlement-guard.ts');
const {getCreditSummary,settleCredits}=await importApp('lib/billing/ledger.ts');
const {loadStarterCreditState}=await importApp('lib/billing/starter.ts');
let db,oldFree,oldPaid,oldLedger,oldConnections;
const columns=new Map();
const allowed=new Set(['businesses','profiles','brand_kits','youtube_connections','credit_reconciliation_tasks']);
const ident=value=>{assert.match(value,/^[a-z_][a-z_0-9]*$/);return '"'+value+'"'};
const signatures={starter_credit_state:['p_owner_user_id'],media_credit_balance:['p_owner_user_id','p_now'],reserve_media_credits:['p_owner_user_id','p_generation_id','p_media_type','p_credits','p_source'],settle_media_credits:['p_owner_user_id','p_generation_id'],refund_media_credits:['p_owner_user_id','p_generation_id']};
function client(owner){
  return {
    auth:{async getClaims(){return {data:{claims:owner?{sub:owner}:null},error:null}}},
    async rpc(name,args){
      assert.equal(owner,null,'funding RPCs must use the admin port');assert.ok(signatures[name],`unexpected RPC ${name}`);
      try{const keys=signatures[name],values=keys.map(key=>args[key]??(key==='p_now'?new Date().toISOString():null));return {data:(await db.query(`select public.${ident(name)}(${keys.map((_,i)=>'$'+(i+1)).join(',')}) as value`,values)).rows[0].value,error:null}}catch(error){return {data:null,error}}
    },
    from(table){
      assert.ok(allowed.has(table),`unexpected table ${table}`);
      let op='read',payload,filters=[],fields='*',ordering='',limit='',conflict;
      const run=async single=>{
        try{
          const result=await db.transaction(async tx=>{
            // User-side setup writes/reads execute under actual authenticated RLS.
            // The admin port has the harness superuser's service-style bypass.
            if(owner){await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);await tx.exec('set local role authenticated')}
            const values=[],bind=value=>{values.push(value);return '$'+values.length};
            const projection=fields==='*'?'*':fields.split(',').map(ident).join(',');
            let sql;
            const where=()=>filters.length?' where '+filters.map(([key,value])=>`${ident(key)}=${bind(value)}`).join(' and '):'';
            if(op==='read')sql=`select ${projection} from public.${ident(table)}${where()}${ordering}${limit}`;
            else{
              const keys=Object.keys(payload),types=columns.get(table);
              const encoded=keys.map(key=>types.get(key)==='jsonb'?JSON.stringify(payload[key]):payload[key]);
              if(op==='update')sql=`update public.${ident(table)} set ${keys.map((key,i)=>`${ident(key)}=${bind(encoded[i])}`).join(',')}${where()} returning ${projection}`;
              else{
                sql=`insert into public.${ident(table)}(${keys.map(ident).join(',')}) values(${encoded.map(bind).join(',')})`;
                if(op==='upsert')sql+=` on conflict(${ident(conflict)}) do update set ${keys.filter(key=>key!==conflict).map(key=>`${ident(key)}=excluded.${ident(key)}`).join(',')}`;
                sql+=` returning ${projection}`;
              }
            }
            return tx.query(sql,values);
          });
          return {data:single?result.rows[0]??null:result.rows,error:null};
        }catch(error){return {data:null,error}}
      };
      const q={select(value='*'){fields=value;return q},eq(key,value){filters.push([key,value]);return q},order(key,{ascending=true}={}){ordering=` order by ${ident(key)} ${ascending?'asc':'desc'}`;return q},limit(value){assert.ok(Number.isSafeInteger(value));limit=` limit ${value}`;return q},insert(value){op='insert';payload=value;return q},update(value){op='update';payload=value;return q},upsert(value,{onConflict}={}){op='upsert';payload=value;conflict=onConflict;return q},maybeSingle:()=>run(true),single:()=>run(true),then(resolve,reject){return run(false).then(resolve,reject)}};
      return q;
    },
  };
}
const auth=async(created)=>{const id=randomUUID();await db.query('insert into auth.users(id,created_at) values($1,coalesce($2::timestamptz,clock_timestamp()))',[id,created??null]);return id};
const use=owner=>{globalThis.__wave2.owner=owner};
const draft=(channels=['Instagram','LinkedIn'])=>({...setup.emptySetupDraft('Alex'),step:2,updatedAt:123,name:'Coffee',description:'We roast coffee for our local community.',industry:'Restaurant / Café',goal:'More walk-in customers',channels});
const ledger=async owner=>(await db.query('select to_jsonb(l) as row from voom_credit_ledger l where owner_user_id=$1 order by generation_id',[owner])).rows;
const summary=owner=>getCreditSummary(client(null),owner,'free',new Date(),{strict:true});
before(async()=>{
  const h=await createSupabaseLite({stopBefore:'0087'});db=h.db;
  oldFree=await auth('2000-01-01');oldPaid=await auth('2000-01-01');
  await db.query("insert into businesses(owner_user_id,plan,automation_level,preferred_channels) values($1,'free','manual',array['YouTube']),($2,'pro','assisted',array['YouTube'])",[oldFree,oldPaid]);
  await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status) values($1,$2,40,'purchase','granted')",[oldFree,randomUUID()]);
  await db.query("insert into youtube_connections(owner_user_id,channel_id,channel_title,scopes,status) values($1,'legacy-channel','Legacy',array['https://www.googleapis.com/auth/youtube.upload'],'connected')",[oldFree]);
  oldConnections=(await db.query('select to_jsonb(c) as row from youtube_connections c')).rows;
  await h.applyPending();oldLedger=await ledger(oldFree);
  for(const table of allowed)columns.set(table,new Map((await db.query('select column_name,data_type from information_schema.columns where table_schema=\'public\' and table_name=$1',[table])).rows.map(row=>[row.column_name,row.data_type])));
  globalThis.__wave2={owner:null,client};
});
after(async()=>{globalThis.fetch=originalFetch;delete globalThis.__wave2;await db?.close()});

test('new Free signup, retries and actual setup combine 15 credits, Assisted and hidden YouTube',async()=>{
  const owner=await auth();use(owner);
  await Promise.all(Array.from({length:4},()=>db.query('insert into auth.users(id) values($1) on conflict(id) do nothing',[owner])));
  assert.equal((await summary(owner)).starterRemaining,15);
  let state=await actions.loadSetupState();assert.equal(state.hasYouTubeHistory,false);assert.deepEqual(state.draft.channels,[]);
  for(const value of [draft(),draft()]){const saved=await actions.prepareSetupWeek(owner,value);assert.equal(saved.ok,true,JSON.stringify(saved))}
  state=await actions.loadSetupState();assert.equal(state.hasYouTubeHistory,false);
  const business=(await db.query('select * from businesses where owner_user_id=$1',[owner])).rows[0];
  assert.equal(business.plan,'free');assert.equal(business.automation_level,'assisted');assert.equal(business.onboarding_completed,false);
  assert.equal((await summary(owner)).starterRemaining,15);assert.equal((await ledger(owner)).length,1);
  for(const step of [0,1,2])assert.doesNotMatch(renderToStaticMarkup(react.createElement(ThreeScreenOnboarding,{ownerId:owner,completed:false,initial:{...state.draft,step},hasYouTubeHistory:state.hasYouTubeHistory})),/YouTube/);
  let providerSubmissions=0;
  for(let i=0;i<3;i++){const id=randomUUID(),permission=await guardAndReserveMedia(client(null),{ownerId:owner,planId:'free',mode:'assisted',mediaType:'image',source:'user_request',allowAutomaticPaidMedia:false,generationId:id});assert.equal(permission.allow,true);providerSubmissions++;assert.equal((await settleCredits(client(null),owner,id)).settled,true)}
  assert.equal((await guardAndReserveMedia(client(null),{ownerId:owner,planId:'free',mode:'assisted',mediaType:'image',source:'user_request',allowAutomaticPaidMedia:false,generationId:randomUUID()})).allow,false);
  assert.equal(providerSubmissions,3);
});

test('existing YouTube-only setup preserves balance, mode, connection and publishing state through resume',async()=>{
  for(const owner of [oldFree,oldPaid]){
    use(owner);const before=(await db.query('select automation_level from businesses where owner_user_id=$1',[owner])).rows[0].automation_level;
    const state=await actions.loadSetupState();assert.equal(state.hasYouTubeHistory,true);assert.deepEqual(state.draft.channels,['YouTube']);
    const saved=await actions.prepareSetupWeek(owner,draft(['YouTube']));assert.equal(saved.ok,true,JSON.stringify(saved));
    assert.equal((await db.query('select automation_level from businesses where owner_user_id=$1',[owner])).rows[0].automation_level,before);
    assert.equal((await loadStarterCreditState(client(null),owner)).eligible,false);
  }
  assert.deepEqual(await ledger(oldFree),oldLedger);assert.equal((await summary(oldFree)).remaining,40);
  assert.equal((await getCreditSummary(client(null),oldPaid,'pro',new Date(),{strict:true})).remaining,150);assert.deepEqual(await ledger(oldPaid),[]);
  assert.deepEqual((await db.query('select to_jsonb(c) as row from youtube_connections c')).rows,oldConnections);
  for(const table of ['youtube_publish_queue','instagram_publish_queue','mara_drafts','post_draft_assets'])assert.equal((await db.query(`select count(*)::int as count from ${ident(table)}`)).rows[0].count,0);
});

test('concurrent setup retries preserve a new owner Manual choice without issuing more grants',async()=>{
  const owner=await auth();use(owner);assert.equal((await actions.prepareSetupWeek(owner,draft())).ok,true);
  await db.query("update businesses set automation_level='manual' where owner_user_id=$1",[owner]);
  const results=await Promise.all([actions.prepareSetupWeek(owner,draft()),actions.prepareSetupWeek(owner,draft())]);
  assert.ok(results.every(result=>result.ok),JSON.stringify(results));
  assert.equal((await db.query('select automation_level from businesses where owner_user_id=$1',[owner])).rows[0].automation_level,'manual');
  assert.equal((await ledger(owner)).length,1);assert.equal((await summary(owner)).starterRemaining,15);
});

test('switching accounts cannot restore foreign YouTube/setup or write under its identity',async()=>{
  const owner=await auth();use(owner);const before=await ledger(oldFree);
  const state=await actions.loadSetupState();assert.equal(state.hasYouTubeHistory,false);assert.deepEqual(state.draft.channels,[]);
  assert.equal((await actions.prepareSetupWeek(oldFree,draft(['YouTube']))).ok,false);
  assert.equal((await actions.saveSetupProgress(oldFree,draft(['YouTube']))).ok,false);
  assert.equal((await client(owner).from('youtube_connections').select('owner_user_id').eq('owner_user_id',oldFree).maybeSingle()).data,null);
  assert.deepEqual(await ledger(oldFree),before);assert.equal((await summary(owner)).starterRemaining,15);
  const foreign=setup.localSetupDraft(JSON.stringify({ownerId:oldFree,draft:draft(['YouTube'])}),owner,setup.emptySetupDraft());assert.deepEqual(foreign.channels,[]);
});
