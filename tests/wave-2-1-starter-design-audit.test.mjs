/** Characterizes the baseline gap. Not acceptance of an implemented starter trial.
 * Actual existing SQL + application gates, isolated PGlite, no HTTP/providers.
 */
import assert from 'node:assert/strict';
import test,{before,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {importApp} from './helpers/rendered-surface.mjs';
const plans=await importApp('lib/billing/plans.ts');
const {creditCostForMedia}=await importApp('lib/billing/credits.ts');
const {guardAndReserveMedia}=await importApp('lib/billing/entitlement-guard.ts');
const {getCreditSummary}=await importApp('lib/billing/ledger.ts');
const {effectiveAutomationMode}=await importApp('lib/voom/automation-safety.ts');
let db;
before(async()=>{({db}=await createSupabaseLite())});
after(async()=>{await db.close()});
const summaryClient={from(table){assert.equal(table,'voom_credit_ledger');let owner,since;const q={select(){return q},eq(key,value){assert.equal(key,'owner_user_id');owner=value;return q},gte(key,value){assert.equal(key,'created_at');since=value;return q},async then(resolve,reject){try{const result=await db.query('select credits,source,status,created_at from public.voom_credit_ledger where owner_user_id=$1 and created_at >= $2',[owner,since]);return resolve({data:result.rows,error:null})}catch(error){return reject(error)}}};return q}};
async function account(){
  const id=randomUUID();await db.query('insert into auth.users(id) values($1)',[id]);
  await db.query("insert into public.businesses(owner_user_id,plan,automation_level) values($1,'free','manual')",[id]);return id;
}
async function grant(owner,key,previousMonth=false){
  await db.query(`insert into public.voom_credit_ledger(owner_user_id,generation_id,credits,source,status,created_at)
    values($1,$2,15,'grant','granted',case when $3::boolean then date_trunc('month',now())-interval '1 day' else now() end)`,[owner,key,previousMonth]);
}

test('baseline Free still blocks Assisted and images despite a 15-credit balance',async()=>{
  const owner=await account();await grant(owner,`starter:v1:${owner}`);
  assert.equal((await getCreditSummary(summaryClient,owner,'free')).remaining,15);
  assert.equal(plans.canUseAutomationMode('free','assisted'),false);
  assert.equal(effectiveAutomationMode('assisted','free'),'manual');
  assert.equal(creditCostForMedia({mediaType:'image'}),5);
  const result=await guardAndReserveMedia({rpc(){throw Error('No reservation/provider call allowed')}},{ownerId:owner,planId:'free',mode:'manual',allowAutomaticPaidMedia:false,mediaType:'image',source:'user_request',generationId:randomUUID()});
  assert.equal(result.allow,false);assert.equal(result.code,'plan_not_allowed');
});

test('existing service-only SQL pools starter-looking and ordinary grants with no funding attribution',async()=>{
  const results=[];
  for(const starter of [true,false]){
    const owner=await account();await grant(owner,starter?`starter:v1:${owner}`:`ordinary:${owner}`);
    const value=(await db.query("select public.reserve_media_credits($1,$2,'image',5,'user_request') as value",[owner,randomUUID()])).rows[0].value;
    assert.equal(value.ok,true);assert.equal(value.remaining,10);results.push(value.remaining);
    // This raw service-only SQL call is NOT provider authorization. The app
    // guard above still blocks Free. The proposed exception must tighten this.
    const columns=(await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='voom_credit_ledger'")).rows.map(row=>row.column_name);
    assert.equal(columns.some(column=>/starter|funding/.test(column)),false);
  }
  assert.deepEqual(results,[10,10]);
});

test('ordinary grant semantics expire at the UTC month boundary; they do not provide a lifetime starter pool',async()=>{
  const owner=await account();await grant(owner,`starter:v1:${owner}`,true);
  assert.equal((await getCreditSummary(summaryClient,owner,'free')).remaining,0);
  assert.equal((await db.query('select count(*)::int as count from voom_credit_ledger where owner_user_id=$1',[owner])).rows[0].count,1,'old history still exists, but is excluded from monthly accounting');
});
