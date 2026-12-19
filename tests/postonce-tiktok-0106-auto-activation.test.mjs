import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';

const migration = readFileSync(new URL('../supabase/migrations/0106_postonce_automatic_customer_activation.sql',import.meta.url),'utf8');
const rollback = readFileSync(new URL('../supabase/rollbacks/0106_postonce_automatic_customer_activation.sql',import.meta.url),'utf8');
const owner = '11111111-1111-4111-8111-111111111111';
const qa = '22222222-2222-4222-8222-222222222222';
const rows = async (db,sql,args=[]) => (await db.query(sql,args)).rows;

test('0106 backfills confirmed owners, auto-releases onboarding, honors QA, plan, revocation, stop and rollback',async()=>{
  const {db}=await createSupabaseLite({stopBefore:'0106'});
  try {
    await rows(db,"insert into auth.users(id,email,email_confirmed_at) values($1,'customer@example.com',now()),($2,'qa@test.com',now())",[owner,qa]);
    const business=(await rows(db,"insert into businesses(owner_user_id,brand_name,onboarding_completed,plan) values($1,'Customer',true,'free') returning id",[owner]))[0].id;
    const qaBusiness=(await rows(db,"insert into businesses(owner_user_id,brand_name,onboarding_completed,plan) values($1,'QA Demo',true,'max') returning id",[qa]))[0].id;
    const synthetic='66666666-6666-4666-8666-666666666666';
    await rows(db,"insert into auth.users(id,email,email_confirmed_at) values($1,'fixture+voomstga@example.com',now())",[synthetic]);
    const syntheticId=(await rows(db,"insert into businesses(owner_user_id,brand_name,onboarding_completed,plan) values($1,'Test Bakery A',true,'free') returning id",[synthetic]))[0].id;
    await db.exec("update postonce_tiktok_emergency_stop set engaged=false");
    await assert.rejects(db.exec(migration),/postonce_0106_requires_engaged_stop/);
    await db.exec("update postonce_tiktok_emergency_stop set engaged=true");
    await db.exec(migration);
    assert.deepEqual((await rows(db,"select daily_send_limit from postonce_tiktok_business_releases where business_id=$1",[business]))[0].daily_send_limit,1);
    assert.equal((await rows(db,"select count(*)::integer n from postonce_tiktok_business_releases where business_id=$1",[qaBusiness]))[0].n,0);
    assert.equal((await rows(db,"select count(*)::integer n from postonce_tiktok_business_releases where business_id=$1",[syntheticId]))[0].n,0);
    await rows(db,"update businesses set plan='max' where id=$1",[business]);
    assert.equal((await rows(db,"select daily_send_limit from postonce_tiktok_business_releases where business_id=$1",[business]))[0].daily_send_limit,10);
    await rows(db,"select revoke_postonce_tiktok_business_release($1,'owner_revocation')",[business]);
    await rows(db,"update businesses set plan='pro' where id=$1",[business]);
    assert.equal((await rows(db,"select revoked_reason from postonce_tiktok_business_releases where business_id=$1",[business]))[0].revoked_reason,'owner_revocation');
    const fresh='33333333-3333-4333-8333-333333333333';
    await rows(db,"insert into auth.users(id,email,email_confirmed_at) values($1,'new@example.com',now())",[fresh]);
    const newId=(await rows(db,"insert into businesses(owner_user_id,plan,onboarding_completed) values($1,'pro',false) returning id",[fresh]))[0].id;
    assert.equal((await rows(db,"select count(*)::integer n from postonce_tiktok_business_releases where business_id=$1",[newId]))[0].n,0);
    await rows(db,"update businesses set onboarding_completed=true where id=$1",[newId]);
    assert.equal((await rows(db,"select daily_send_limit from postonce_tiktok_business_releases where business_id=$1",[newId]))[0].daily_send_limit,3);
    await rows(db,"select exclude_postonce_tiktok_business($1,'qa_quarantine')",[newId]);
    await rows(db,"update businesses set plan='max' where id=$1",[newId]);
    assert.equal((await rows(db,"select revoked_reason from postonce_tiktok_business_releases where business_id=$1",[newId]))[0].revoked_reason,'operator_exclusion');
    const unconfirmed='44444444-4444-4444-8444-444444444444';
    await rows(db,"insert into auth.users(id,email) values($1,'unconfirmed@example.com')",[unconfirmed]);
    const unconfirmedId=(await rows(db,"insert into businesses(owner_user_id,plan,onboarding_completed) values($1,'free',true) returning id",[unconfirmed]))[0].id;
    assert.equal((await rows(db,"select count(*)::integer n from postonce_tiktok_business_releases where business_id=$1",[unconfirmedId]))[0].n,0);
    const rollbackOwner='55555555-5555-4555-8555-555555555555';
    await rows(db,"insert into auth.users(id,email,email_confirmed_at) values($1,'rollback@example.com',now())",[rollbackOwner]);
    const rollbackId=(await rows(db,"insert into businesses(owner_user_id,plan,onboarding_completed) values($1,'free',true) returning id",[rollbackOwner]))[0].id;
    await db.exec(rollback);
    assert.equal((await rows(db,"select revoked_reason from postonce_tiktok_business_releases where business_id=$1",[rollbackId]))[0].revoked_reason,'automatic_rollback');
    assert.equal((await rows(db,"select revoked_reason from postonce_tiktok_business_releases where business_id=$1",[newId]))[0].revoked_reason,'operator_exclusion');
    assert.equal((await rows(db,"select revoked_reason from postonce_tiktok_business_releases where business_id=$1",[business]))[0].revoked_reason,'owner_revocation');
  } finally {await db.close();}
});
