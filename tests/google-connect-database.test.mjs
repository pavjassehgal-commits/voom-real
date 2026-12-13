import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const original = readFileSync(new URL('../supabase/migrations/0091_google_only_admission.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/0094_google_self_service_connect.sql', import.meta.url), 'utf8');
const uid = '00000000-0000-4000-8000-000000000001', other = '00000000-0000-4000-8000-000000000002';
const session = '00000000-0000-4000-8000-000000000003', fresh = '00000000-0000-4000-8000-000000000004';
const request = '00000000-0000-4000-8000-000000000005';
const hash = 'a'.repeat(64), nonce = 'b'.repeat(64);
async function fixture() {
 const db = new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
 create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),
 deleted_at timestamptz,banned_until timestamptz,encrypted_password text default 'password-hash',is_sso_user boolean default false,
 is_anonymous boolean default false,email_change text default '',raw_app_meta_data jsonb default '{"provider":"email"}');
 create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default clock_timestamp(),not_after timestamptz);
 create table auth.mfa_amr_claims(session_id uuid,authentication_method text);
 create table auth.mfa_factors(user_id uuid,status text);
 insert into auth.users(id,email) values('${uid}','owner@example.com'),('${other}','other@example.com');
 create table auth.identities(user_id uuid,provider text,provider_id text);
 insert into auth.identities values('${uid}','email','${uid}');
 insert into auth.sessions(id,user_id) values('${session}','${uid}'),('${fresh}','${uid}');
 insert into auth.mfa_amr_claims values('${fresh}','password');`);
 await db.exec(original); await db.exec(migration);
 return db;
}
function call(db, action, overrides = {}) {
 const args = { p_action: action,p_user: uid,p_session: session,p_request: request,p_binding: hash,
 p_nonce: nonce,p_password_session: fresh,p_google_subject: 'google-owner',p_google_email_hash: null,
 p_google_issued_at: new Date().toISOString(), p_google_token_hash: hash, p_google_client_id: 'test.apps.googleusercontent.com', p_google_key_id: 'test-key', ...overrides };
 return db.query(`select public.voom_google_connect(${Object.entries(args).map(([k, v]) => `${k} => ${v == null ? 'null' : "'" + String(v).replaceAll("'", "''") + "'"}`).join(',')}) as result`);
}
async function ready(db) { await call(db,'begin'); await call(db,'password'); }
async function approve(db, overrides = {}) {
 const { rows } = await db.query(`select encode(sha256(convert_to('owner@example.com','UTF8')),'hex') as h`);
 return call(db,'approve',{p_google_email_hash: rows[0].h, ...overrides});
}
test('dual proof creates one auditable approval and preserves Auth accounts, identities and sessions', async () => {
 const db = await fixture(); try {
 await ready(db); await approve(db);
 assert.equal((await db.query('select count(*)::int n from voom_google_private.ownership_approvals')).rows[0].n,1);
 const row=(await db.query('select * from voom_google_private.ownership_approvals')).rows[0];
 assert.equal(row.user_id,uid); assert.equal(row.evidence_reference,`google-connect:${request}`);
 assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n,2);
 assert.equal((await db.query('select count(*)::int n from auth.identities')).rows[0].n,1);
 assert.equal((await db.query('select count(*)::int n from auth.sessions')).rows[0].n,2);
 await assert.rejects(approve(db));
 } finally { await db.close(); }
});
for (const [name, setup] of Object.entries({
 banned: `update auth.users set banned_until=now()+interval '100 years' where id='${uid}'`,
 unconfirmed: `update auth.users set email_confirmed_at=null where id='${uid}'`,
 MFA: `insert into auth.mfa_factors values('${uid}','verified')`,
 SSO: `update auth.users set is_sso_user=true where id='${uid}'`,
 'pending email change': `update auth.users set email_change='new@example.com' where id='${uid}'`,
 'revoked session': `delete from auth.sessions where id='${session}'`,
 'revoked approval': `insert into voom_google_private.ownership_approvals values('${uid}','reviewer','evidence',now(),now())`,
})) test(`self-service denies ${name}`,async()=> { const db=await fixture(); try { await db.exec(setup); await assert.rejects(call(db,'begin')); } finally { await db.close(); } });
for(const [name, action, overrides] of [
 ['other UUID','read',{p_user:other}],['other session','read',{p_session:fresh}],['wrong binding','read',{p_binding:'c'.repeat(64)}],
 ['wrong nonce cannot replace stored proof','read',{p_nonce:'c'.repeat(64)}],
]) test(`request binding: ${name}`,async()=> {const db=await fixture(); try {await ready(db);
 if(name.startsWith('wrong nonce')) assert.equal((await call(db,action,overrides)).rows[0].result.nonce_hash,nonce);
 else await assert.rejects(call(db,action,overrides)); } finally {await db.close();}});
for(const [name, setup] of Object.entries({
 'expired request': `update voom_google_private.google_connect_requests set expires_at=now()-interval '1 second'`,
 'changed account email': `update auth.users set email='changed@example.com' where id='${uid}'`,
 'changed password': `update auth.users set encrypted_password='changed-password' where id='${uid}'`,
 'revoked password proof': `delete from auth.sessions where id='${fresh}'`,
 'Google identity on another account': `insert into auth.identities values('${other}','google','google-owner')`,
 'different existing Google identity': `insert into auth.identities values('${uid}','google','different-google')`,
})) test(`approval denies ${name}`,async()=> {const db=await fixture();try{await ready(db);await db.exec(setup);await assert.rejects(approve(db));
 assert.equal((await db.query('select count(*)::int n from voom_google_private.ownership_approvals')).rows[0].n,0);
 }finally{await db.close();}});
test('already auto-linked identity still requires both proofs; same sub is supported',async()=> {const db=await fixture();try{
 await db.exec(`insert into auth.identities values('${uid}','google','google-owner')`);
 await call(db,'begin');await assert.rejects(approve(db)); await call(db,'password');await approve(db);
 }finally{await db.close();}});
test('mismatched Google mailbox cannot approve',async()=>{const db=await fixture();try{await ready(db);await assert.rejects(approve(db,{p_google_email_hash:hash}));}finally{await db.close();}});
test('attempt limit is persistent, including failed proofs',async()=>{const db=await fixture();try{
 for(let i=0;i<5;i++) await call(db,'begin',{p_request:`00000000-0000-4000-8000-00000000001${i}`});
 await assert.rejects(call(db,'begin'));
 }finally{await db.close();}});
test('future password-first accounts require approval; Google-first registration remains eligible',async()=>{const db=await fixture();try{
 await db.exec(`insert into auth.users(id,email) values('00000000-0000-4000-8000-000000000006','new@example.com');
 insert into auth.users(id,email,encrypted_password,raw_app_meta_data) values('00000000-0000-4000-8000-000000000007','google@example.com','','{"provider":"google"}');
 update voom_google_private.admission_control set oauth_open=true;`);
 const event=(id,method)=>({user_id:id,authentication_method:method,claims:{sub:id,session_id:session,amr:[{method,timestamp:1}]}});
 for(const [id,method,allowed] of [['00000000-0000-4000-8000-000000000006','oauth',false],['00000000-0000-4000-8000-000000000007','oauth',true],[uid,'password',true],[uid,'recovery',true],[uid,'oauth',false]]) {
 const {rows}=await db.query('select public.voom_google_admission_hook($1::jsonb) result',[JSON.stringify(event(id,method))]);
 assert.equal(Boolean(rows[0].result.claims),allowed,`${id}/${method}`);
 }
 await ready(db);await approve(db);
 assert.ok((await db.query('select public.voom_google_admission_hook($1::jsonb) result',[JSON.stringify(event(uid,'oauth'))])).rows[0].result.claims);
 }finally{await db.close();}});
test('browser/Auth roles cannot invoke the approval RPC or read private audit; service role cannot insert approvals',async()=>{const db=await fixture();try{
 for(const role of ['anon','authenticated','supabase_auth_admin']){
 await db.exec(`set role ${role}`);
 await assert.rejects(call(db,'begin'));
 await assert.rejects(db.query('select * from voom_google_private.google_connect_requests'));
 await db.exec('reset role');
 }
 await db.exec('set role service_role'); await assert.rejects(db.query(`insert into voom_google_private.ownership_approvals values('${uid}','x','x',now(),null)`));
 await call(db,'begin'); await db.exec('reset role');
 }finally{await db.close();}});
