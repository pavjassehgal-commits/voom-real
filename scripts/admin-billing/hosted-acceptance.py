#!/usr/bin/env python3
"""Isolated staging acceptance only. Never writes Production or contacts media providers."""
import argparse
import hashlib
import json
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STAGE = 'qcdpegwjofrqnfudyrqq'
PROD = 'spqkkbznzxxkdtexyqzh'
TEAM = 'team_hmdP3CVyiO6E5v7oa3t3IeDg'
STAGE_PROJECT = 'prj_owpfQY8tS9g3Fg8QSkOFVO48BeEh'
GOOGLE_SOURCE = '206f1e601fef66b6299b2e49bde01955a53f4418'
SQL_SHA = '8448f9e62989f6bf4987839ec09bf94c6bdd749f7436e1f1622f20c5050f7df5'
CLI = '/Users/pavjassingh/.npm/_npx/67eb4586ca667318/node_modules/vercel/dist/vc.js'
RECORD = ROOT/'docs/evidence/admin-billing-hosted-acceptance-20261206.json'

PHASE = 'starting checks'

def phase(label):
    global PHASE
    PHASE=label
    print('CHECK '+label, flush=True)

def request(url, headers, body=None, method='GET', expected=(200, 201, 204)):
    req = urllib.request.Request(url, headers=headers, method=method,
        data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=45) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        # Do not print headers, credentials, or arbitrary response bodies.
        if error.code in expected:
            raw = error.read()
            return error.code, json.loads(raw) if raw else None
        detail=''
        if url.startswith('https://api.supabase.com/') and '/database/query' in url:
            try:
                payload=json.loads(error.read())
                message=payload.get('message',payload.get('error','')) if isinstance(payload,dict) else ''
                if isinstance(message,str):detail=': '+message[:500]
            except (ValueError,UnicodeError):pass
        raise RuntimeError('HTTP '+str(error.code)+' during '+PHASE+detail) from None

def sql(ref, query, readonly=True):
    # All mutations have one fixed isolated destination.
    assert readonly or ref == STAGE, 'Production writes are forbidden'
    endpoint = '/database/query/read-only' if readonly else '/database/query'
    return request('https://api.supabase.com/v1/projects/'+ref+endpoint, management,
        {'query':query}, 'POST')[1]

def google_state():
    conf = request('https://api.supabase.com/v1/projects/'+PROD+'/config/auth', management)[1]
    state = sql(PROD, "select (select oauth_open from voom_google_private.admission_control where singleton) as oauth_open,(select to_jsonb(c) from voom_google_private.controlled_test c where singleton) as controlled,md5(pg_get_functiondef('public.voom_google_admission_hook(jsonb)'::regprocedure)) as hook_md5")[0]
    return {**state, **{k:conf[k] for k in ['external_google_enabled','hook_custom_access_token_uri','hook_custom_access_token_enabled']}}

def snapshots(excluded):
    # Opaque digests only, no existing customer information is saved.
    ids=','.join("'"+str(i)+"'::uuid" for i in excluded) or 'null::uuid'
    return sql(STAGE, f"""select
      (select md5(coalesce(string_agg(to_jsonb(u)::text,'|' order by id),'')) from auth.users u where id not in ({ids})) users,
      (select md5(coalesce(string_agg(to_jsonb(b)::text,'|' order by id),'')) from businesses b where owner_user_id not in ({ids})) businesses,
      (select md5(coalesce(string_agg((to_jsonb(l)-'admin_credits_used')::text,'|' order by id),'')) from voom_credit_ledger l where owner_user_id not in ({ids})) ledger,
      (select count(*) from cron.job where active) active_cron_jobs""")[0]

def rpc(name, body, expected=(200,)):
    status, data = request('https://'+STAGE+'.supabase.co/rest/v1/rpc/'+name, service, body, 'POST', expected)
    if isinstance(data, list):
        assert len(data)==1, 'Expected one RPC receipt'
        data=data[0]
    return status, data

def change(owner, key, plan=None, expected=None, credits=0):
    return rpc('admin_change_user_billing', {'p_request_key':key,'p_target_email':owner+'@example.invalid',
        'p_reason':'Isolated admin billing acceptance','p_operator_label':'Release acceptance',
        'p_new_plan':plan,'p_expected_plan':expected,'p_bonus_credits':credits})[1]

def main():
    global management, service
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check-only',action='store_true',help='Read-only preflight; never applies migration or creates fixtures')
    options=parser.parse_args()
    phase('checking local source')
    assert not RECORD.exists(), 'Existing acceptance record: inspect it before any retry'
    assert not subprocess.check_output(['git','status','--porcelain'], cwd=ROOT, text=True).strip(), 'Commit/review source changes first'
    source = subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    migration = (ROOT/'supabase/migrations/0093_admin_plan_credit_grants.sql').read_text()
    assert hashlib.sha256(migration.encode()).hexdigest()==SQL_SHA, 'Migration differs from native PASS'
    for filename in ['app/auth/callback/route.ts','app/auth/google/actions.ts','app/login/page.tsx']:
        assert (ROOT/filename).read_bytes()==subprocess.check_output(['git','show',GOOGLE_SOURCE+':'+filename],cwd=ROOT), 'Google source mismatch: '+filename
    key=subprocess.run(['security','find-generic-password','-s','Supabase CLI','-a','supabase','-w'],capture_output=True,text=True,timeout=20)
    assert key.returncode==0, 'Existing Supabase CLI Keychain login unavailable'
    management={'Authorization':'Bearer '+key.stdout.strip(),'Content-Type':'application/json'}
    for ref in [PROD,STAGE]:
        phase('reading '+('Production' if ref==PROD else 'staging')+' project identity')
        project=request('https://api.supabase.com/v1/projects/'+ref,management)[1]
        assert project['id']==ref and project['organization_id']=='xsowtzcyhcdpkybjgofb', 'Project identity mismatch'
    phase('reading live Google settings without changing them')
    before_google=google_state()
    assert before_google['external_google_enabled'] and before_google['oauth_open']
    assert before_google['hook_custom_access_token_enabled'] and before_google['hook_custom_access_token_uri']=='pg-functions://postgres/public/voom_google_admission_hook'
    assert before_google['controlled']['enabled'] is False, 'Controlled test window must remain disarmed'
    # Prerequisites must agree with Production before replacing billing functions in staging.
    definitions="""select p.oid::regprocedure::text signature,md5(pg_get_functiondef(p.oid)) definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('media_credit_balance','reserve_media_credits','starter_credit_state','voom_plan_allowance','refund_media_credits','settle_media_credits') order by 1"""
    phase('reading Production billing definitions')
    production_definitions=sql(PROD,definitions)
    phase('reading staging billing definitions')
    assert production_definitions==sql(STAGE,definitions), 'Billing prerequisites differ between Production and staging'
    phase('checking staging migration numbers and paused jobs')
    preflight=sql(STAGE,"select to_regclass('public.voom_admin_billing_changes')::text admin_table,exists(select 1 from supabase_migrations.schema_migrations where version='0087') has_0087,exists(select 1 from supabase_migrations.schema_migrations where version='0093') has_0093,(select count(*) from cron.job where active) active_jobs")[0]
    assert preflight['admin_table'] is None and preflight['has_0087'] and not preflight['has_0093'] and preflight['active_jobs']==0, 'Staging preflight refused; inspect before retrying'
    fixtures=[str(uuid.uuid4()) for _ in range(4)]
    phase('reading staging preservation fingerprints')
    existing=snapshots(fixtures)
    # Read existing safe staging keys without showing or persisting them in the repository.
    phase('reading existing staging Vercel settings')
    with tempfile.TemporaryDirectory(prefix='voom-admin-env-') as directory:
        folder=Path(directory);(folder/'.vercel').mkdir()
        (folder/'.vercel/project.json').write_text(json.dumps({'projectId':STAGE_PROJECT,'orgId':TEAM}))
        envfile=folder/'stage.env'
        result=subprocess.run(['node',CLI,'env','pull',str(envfile),'--environment','preview','--yes','--scope',TEAM],cwd=folder,capture_output=True,text=True,timeout=90)
        assert result.returncode==0, 'Could not read existing staging environment; no hosted write made'
        envfile.chmod(0o600)
        env={}
        for line in envfile.read_text().splitlines():
            if '=' in line and not line.startswith('#'):
                name,value=line.split('=',1)
                env[name]=json.loads(value) if value.startswith('"') else value.strip("'")
        assert env['NEXT_PUBLIC_SUPABASE_URL'].rstrip('/')=='https://'+STAGE+'.supabase.co'
        assert env['NEXT_PUBLIC_SITE_URL'].startswith('https://voom-approval-staging') and env['NEXT_PUBLIC_SITE_URL'].endswith('.vercel.app')
        service={'Authorization':'Bearer '+env['SUPABASE_SECRET_KEY'],'apikey':env['SUPABASE_SECRET_KEY'],'Content-Type':'application/json','Prefer':'return=representation'}
        anonymous={'apikey':env['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'],'Content-Type':'application/json'}
    if options.check_only:
        print('READ_ONLY_PREFLIGHT_PASS — no migration, fixture, plan or credit writes made.',flush=True)
        return
    phase('installing reviewed migration in isolated staging only')
    report={'status':'STAGING_ACCEPTANCE_STARTED','source_sha':source,'migration_sha256':SQL_SHA,'project':STAGE,'fixtures':fixtures,'production_writes':0,'google_before':before_google,'existing_before':existing,'checks':[]}
    def save():RECORD.write_text(json.dumps(report,indent=2)+'\n')
    def passed(label):report['checks'].append(label);save();print('PASS '+label,flush=True)
    save()
    # Migration and ledger marker commit in the same transaction, with bounded locks.
    guarded=migration.replace('begin;',"begin; set local lock_timeout='5s'; set local statement_timeout='45s';",1)
    delimiter='$voom_admin_migration_0093$'
    assert delimiter not in migration
    guarded=guarded.rsplit('commit;',1)[0]+"insert into supabase_migrations.schema_migrations(version,name,statements) values('0093','admin_plan_credit_grants',array["+delimiter+migration+delimiter+"]::text[]); notify pgrst,'reload schema'; commit;"
    sql(STAGE,guarded,False)
    assert snapshots(fixtures)==existing, 'Installation changed pre-existing rows'
    passed('0093 staging installation preserves existing accounts and balances')
    fixture_values=','.join("('"+owner+"'::uuid,'"+owner+"@example.invalid','2000-01-01'::timestamptz)" for owner in fixtures)
    sql(STAGE,"begin; insert into auth.users(id,email,created_at) values "+fixture_values+"; insert into businesses(owner_user_id,plan,automation_level,brand_name) select id,'free','manual','[ADMIN-QA] Synthetic acceptance only' from auth.users where id in ("+','.join("'"+o+"'::uuid" for o in fixtures)+"); commit;",False)
    # Wait only for PostgREST schema reload; never retry a mutating request.
    url='https://'+STAGE+'.supabase.co/rest/v1/voom_admin_billing_changes?select=request_key&limit=0'
    for attempt in range(12):
        status,_=request(url,service,expected=(200,404))
        if status==200:break
        time.sleep(1)
    assert status==200, 'PostgREST did not reload; inspect record before retrying'
    a,b,c,ui=fixtures
    key='admin-qa-'+str(uuid.uuid4())
    first=change(a,key,'max','free',0);assert first['plan_after']=='max' and first['credit_balance_after']['allowance']==500
    assert first['credit_balance_after']['bonusRemaining']==0
    passed('real service-role PostgREST plan-only request')
    retry=change(a,key,'max','free',0);assert retry==first
    passed('identical service-role retry returns original immutable receipt')
    gift=change(b,'admin-qa-'+str(uuid.uuid4()),credits=50);assert gift['plan_after']=='free' and gift['credit_balance_after']['bonusRemaining']==50
    reservation=rpc('reserve_media_credits',{'p_owner_user_id':b,'p_generation_id':'admin-qa-'+str(uuid.uuid4()),'p_media_type':'video','p_credits':40,'p_source':'user_request'})[1]
    assert reservation['ok'] and reservation['bonusFunded'] and reservation['bonusRemaining']==10
    passed('Free gift funds explicit reservation without calling a generation provider')
    state=sql(STAGE,"select plan,automation_level,allow_automatic_paid_media,public.media_credit_balance(owner_user_id) credits from businesses where owner_user_id='"+c+"'")[0]
    assert state['plan']=='free' and state['credits']['bonusRemaining']==0 and state['automation_level']=='manual' and not state['allow_automatic_paid_media']
    passed('untouched synthetic account remains isolated')
    for path in ['voom_admin_user_accounts?select=user_id&limit=1','voom_admin_billing_changes?select=request_key&limit=1']:
        status,_=request('https://'+STAGE+'.supabase.co/rest/v1/'+path,anonymous,expected=(401,403))
        assert status in (401,403)
    passed('anonymous PostgREST cannot read admin lookup or receipts')
    receipt_path='https://'+STAGE+'.supabase.co/rest/v1/voom_admin_billing_changes?request_key=eq.'+key
    status,_=request(receipt_path,service,{'bonus_credits':999},'PATCH',expected=(401,403))
    assert status in (401,403)
    passed('service-role cannot rewrite immutable receipt')
    assert snapshots(fixtures)==existing, 'Pre-existing staging data changed; inspect before proceeding'
    assert google_state()==before_google, 'Production Google configuration changed concurrently; inspect before proceeding'
    report.update(status='STAGING_POSTGREST_ACCEPTANCE_PASS_UI_PENDING',google_after=google_state(),existing_after=snapshots(fixtures),table_editor_fixture={'email':ui+'@example.invalid','request_key':'admin-ui-'+str(uuid.uuid4()),'bonus_credits':5,'new_plan':None,'expected_plan':None,'reason':'Isolated Table Editor acceptance','operator_label':'Release acceptance'},production_release=False)
    save();print('STAGING_POSTGREST_ACCEPTANCE_PASS_UI_PENDING',flush=True)
    print('No Production changes. Native Table Editor acceptance remains pending.',flush=True)
    print('Evidence: '+str(RECORD),flush=True)

if __name__=='__main__':
    try:main()
    except Exception as error:
        print('STOPPED: '+type(error).__name__+': '+str(error),flush=True)
        print('Do not rerun after any hosted write; inspect the saved record first.',flush=True)
        raise SystemExit(1)
