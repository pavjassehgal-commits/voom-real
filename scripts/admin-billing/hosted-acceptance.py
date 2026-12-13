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
    # Explicitly identify this native server-side acceptance client.
    request_headers={'User-Agent':'voom-admin-acceptance-server/1.0',**headers}
    req = urllib.request.Request(url, headers=request_headers, method=method,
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


# Catalog-only discovery is safe even when the optional CLI history table is absent.
HISTORY_DISCOVERY_SQL = """select n.nspname schema_name,c.relname relation_name
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','supabase_migrations') and c.relkind in ('r','p','v')
 and c.relname ilike '%migration%' order by 1,2"""
BILLING_DEFINITIONS_SQL = """select p.proname name,p.oid::regprocedure::text signature,
md5(pg_get_functiondef(p.oid)) definition,p.prorettype::regtype::text result_type,p.pronargs argument_count,
has_function_privilege('anon',p.oid,'EXECUTE') anon_execute,
has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_execute,
has_function_privilege('service_role',p.oid,'EXECUTE') service_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('media_credit_balance','reserve_media_credits','starter_credit_state',
 'voom_plan_allowance','refund_media_credits','settle_media_credits',
 'initialize_auth_starter_images','default_starter_approval_mode','protect_business_automation_mode') order by 2"""
REQUIRED_BILLING_FUNCTIONS = {
 'media_credit_balance','reserve_media_credits','starter_credit_state','voom_plan_allowance',
 'refund_media_credits','settle_media_credits','initialize_auth_starter_images',
 'default_starter_approval_mode','protect_business_automation_mode'}
BILLING_SCHEMA_SQL = """select jsonb_build_object(
 'columns',(select jsonb_agg(jsonb_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
 'not_null',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid)) order by a.attnum)
 from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
 where a.attrelid='public.voom_credit_ledger'::regclass and a.attnum>0 and not a.attisdropped),
 'constraints',(select jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid),'validated',convalidated) order by conname)
 from pg_constraint where conrelid='public.voom_credit_ledger'::regclass),
 'triggers',(select jsonb_agg(jsonb_build_object('name',t.tgname,'table',t.tgrelid::regclass::text,
 'enabled',t.tgenabled,'type',t.tgtype,'function',t.tgfoid::regprocedure::text,
 'arguments',t.tgnargs,'has_arguments',octet_length(t.tgargs)>1) order by t.tgname)
 from pg_trigger t where not t.tgisinternal and
 ((t.tgrelid='auth.users'::regclass and t.tgname='initialize_new_auth_starter_images') or
 (t.tgrelid='public.businesses'::regclass and t.tgname='default_starter_approval_mode')))
) as fingerprint"""
ADMIN_PREFLIGHT_SQL = """select
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname in ('voom_admin_billing_changes','voom_admin_user_accounts')) as admin_relations,
 (select count(*) from pg_type t join pg_namespace n on n.oid=t.typnamespace
 where n.nspname='public' and t.typname='voom_admin_plan') as admin_types,
 (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('admin_credit_state','admin_change_user_billing',
 'apply_admin_billing_change','finish_admin_billing_change','protect_admin_billing_receipt')) as admin_functions,
 (select count(*) from pg_attribute where attrelid='public.voom_credit_ledger'::regclass
 and attname='admin_credits_used' and not attisdropped) as admin_columns,
 (select count(*) from cron.job where active) as active_jobs"""

def migration_history(ref):
    discovered=sql(ref,HISTORY_DISCOVERY_SQL)
    standard={'schema_name':'supabase_migrations','relation_name':'schema_migrations'}
    if standard not in discovered:
        assert not discovered, 'Alternative migration history found; inspect its schema before release'
        return {'mode':'schema_fingerprints_only','discovered':discovered,'versions':None}
    columns=sql(ref,"select column_name,data_type from information_schema.columns where table_schema='supabase_migrations' and table_name='schema_migrations' order by ordinal_position")
    types={row['column_name']:row['data_type'] for row in columns}
    assert types.get('version')=='text' and types.get('name')=='text' and types.get('statements')=='ARRAY', 'Unrecognized migration history shape'
    versions=[row['version'] for row in sql(ref,"select version from supabase_migrations.schema_migrations where version >= '0087' order by version")]
    assert '0087' in versions and '0093' not in versions, 'Migration history does not permit 0093 installation'
    return {'mode':'existing_supabase_history','discovered':discovered,'versions':versions}

def reviewed_definition_differences(production,staging):
    assert len(production)==len(staging), 'Billing function source or permissions differ between Production and staging'
    assert len({row['signature'] for row in production})==len(production), 'Duplicate Production function signature'
    assert len({row['signature'] for row in staging})==len(staging), 'Duplicate staging function signature'
    reviewed=[]
    for live,test in zip(production,staging):
        if live==test:
            continue
        # Observed read-only in both hosted catalogs on 13 Dec. This is a trigger
        # function, not an ordinary callable RPC. Production intentionally has the
        # narrower service-role ACL. No ACL or function definition is changed.
        allowed=(live.get('name')=='protect_business_automation_mode'
            and live.get('result_type')=='trigger' and live.get('argument_count')==0
            and live.get('definition')=='7acd0ea7ca4589cc81ed795f66a0a834'
            and live.get('anon_execute') is False and live.get('authenticated_execute') is False
            and live.get('service_execute') is False and test.get('service_execute') is True
            and live==dict(test,service_execute=False))
        assert allowed, 'Billing function source or permissions differ between Production and staging: '+str(live.get('signature','unknown'))
        reviewed.append({'signature':live['signature'],'field':'service_execute','production':False,'staging':True,
            'definition':live['definition'],'result_type':'trigger','action':'Preserve both ACLs unchanged'})
    return reviewed

def validate_billing_prerequisites(production_definitions,staging_definitions,production_schema,staging_schema):
    assert {row['name'] for row in production_definitions}==REQUIRED_BILLING_FUNCTIONS, 'Required Production billing functions missing'
    reviewed=reviewed_definition_differences(production_definitions,staging_definitions)
    assert production_schema==staging_schema, 'Billing columns, constraints or starter triggers differ between Production and staging'
    columns=production_schema.get('columns') or []
    starter=next((row for row in columns if row['name']=='starter_credits_used'),None)
    assert starter and starter['type']=='integer' and starter['not_null'] and starter['default'] is not None, '0087 starter funding column missing or invalid'
    constraints=production_schema.get('constraints') or []
    assert any('starter_credits_used' in row['definition'] and row['validated'] for row in constraints), '0087 validated starter funding constraint missing'
    triggers={row['name']:row for row in production_schema.get('triggers') or []}
    assert set(triggers)=={'initialize_new_auth_starter_images','default_starter_approval_mode'}, '0087 starter triggers missing'
    for name,expected_type,arguments in [('initialize_new_auth_starter_images',5,1),('default_starter_approval_mode',7,0)]:
        row=triggers[name]
        assert row['enabled']=='O' and row['type']==expected_type and row['arguments']==arguments, '0087 starter trigger disabled or malformed'
        assert row['has_arguments']==bool(arguments), '0087 starter cutoff argument missing'
    return reviewed

def guarded_migration(migration,history):
    guarded=migration.replace('begin;',"begin; set local lock_timeout='5s'; set local statement_timeout='45s';",1)
    delimiter='$voom_admin_migration_0093$'
    assert delimiter not in migration
    if history['mode']=='existing_supabase_history':
        receipt="insert into supabase_migrations.schema_migrations(version,name,statements) values('0093','admin_plan_credit_grants',array["+delimiter+migration+delimiter+"]::text[]); "
    else:
        assert history['mode']=='schema_fingerprints_only' and not history['discovered']
        # Never create a CLI history table or claim older migrations were applied.
        receipt=''
        guard="do $history$ begin if to_regclass('supabase_migrations.schema_migrations') is not null then raise exception 'migration_history_changed_repeat_preflight'; end if; end $history$; "
        guarded=guarded.replace("set local statement_timeout='45s';","set local statement_timeout='45s'; "+guard,1)
    return guarded.rsplit('commit;',1)[0]+receipt+"notify pgrst,'reload schema'; commit;"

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

def api_headers(key,secret=False):
    key=key.strip()
    assert key and not any(c.isspace() for c in key), 'Invalid staging API key format (value hidden)'
    headers={'apikey':key,'Content-Type':'application/json'}
    if key.startswith('eyJ') and key.count('.')==2:
        headers['Authorization']='Bearer '+key
    else:
        expected='sb_secret_' if secret else 'sb_publishable_'
        assert key.startswith(expected), 'Unexpected staging API key type (value hidden)'
    if secret:headers['Prefer']='return=representation'
    return headers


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

def read_staging_headers():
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
        assert (env['NEXT_PUBLIC_SITE_URL'].rstrip('/')=='https://voom-postonce-staging.vercel.app' or
            (env['NEXT_PUBLIC_SITE_URL'].startswith('https://voom-approval-staging') and env['NEXT_PUBLIC_SITE_URL'].endswith('.vercel.app'))), 'Staging site URL mismatch'
        service=api_headers(env['SUPABASE_SECRET_KEY'],secret=True)
        anonymous=api_headers(env['NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'])
    return service,anonymous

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
    # History and installed-schema verification are separate: manually installed staging
    # may legitimately have no CLI ledger. Never manufacture historical version entries.
    phase('discovering staging migration history')
    history=migration_history(STAGE)
    phase('reading Production billing definitions and schema')
    production_definitions=sql(PROD,BILLING_DEFINITIONS_SQL)
    production_schema=sql(PROD,BILLING_SCHEMA_SQL)[0]['fingerprint']
    phase('verifying staging billing definitions, permissions and starter schema')
    staging_definitions=sql(STAGE,BILLING_DEFINITIONS_SQL)
    staging_schema=sql(STAGE,BILLING_SCHEMA_SQL)[0]['fingerprint']
    reviewed_differences=validate_billing_prerequisites(production_definitions,staging_definitions,production_schema,staging_schema)
    if reviewed_differences:
        print('PASS reviewed trigger-only ACL difference; stricter Production permission preserved unchanged',flush=True)
    phase('checking 0093 objects are absent and staging jobs are paused')
    preflight=sql(STAGE,ADMIN_PREFLIGHT_SQL)[0]
    assert all(preflight[key]==0 for key in ['admin_relations','admin_types','admin_functions','admin_columns','active_jobs']), 'Staging preflight refused; inspect before retrying'
    fixtures=[str(uuid.uuid4()) for _ in range(4)]
    phase('reading staging preservation fingerprints')
    existing=snapshots(fixtures)
    service,anonymous=read_staging_headers()
    if options.check_only:
        print('READ_ONLY_PREFLIGHT_PASS — no migration, fixture, plan or credit writes made.',flush=True)
        return
    phase('installing reviewed migration in isolated staging only')
    report={'status':'STAGING_ACCEPTANCE_STARTED','source_sha':source,'migration_sha256':SQL_SHA,'project':STAGE,'fixtures':fixtures,'production_writes':0,'google_before':before_google,'existing_before':existing,'migration_history':history,'billing_definitions':staging_definitions,'reviewed_definition_differences':reviewed_differences,'billing_schema':staging_schema,'checks':[]}
    def save():RECORD.write_text(json.dumps(report,indent=2)+'\n')
    def passed(label):report['checks'].append(label);save();print('PASS '+label,flush=True)
    save()
    # Record only 0093 in an already-existing recognized ledger, when present.
    # An environment without a ledger retains that state; the operation report records
    # this run and its exact SQL checksum, without inventing migration history.
    sql(STAGE,guarded_migration(migration,history),False)
    assert snapshots(fixtures)==existing, 'Installation changed pre-existing rows'
    passed('0093 staging installation preserves existing accounts and balances')
    fixture_values=','.join("('"+owner+"'::uuid,'"+owner+"@example.invalid','2000-01-01'::timestamptz)" for owner in fixtures)
    sql(STAGE,"begin; insert into auth.users(id,email,created_at) values "+fixture_values+"; insert into businesses(owner_user_id,plan,automation_level,brand_name) select id,'free','manual','[ADMIN-QA] Synthetic acceptance only' from auth.users where id in ("+','.join("'"+o+"'::uuid" for o in fixtures)+"); commit;",False)
    complete_api_acceptance(report,anonymous)

def complete_api_acceptance(report,anonymous):
    fixtures=report['fixtures'];existing=report['existing_before'];before_google=report['google_before']
    def save():RECORD.write_text(json.dumps(report,indent=2)+'\n')
    def passed(label):report['checks'].append(label);save();print('PASS '+label,flush=True)
    phase('checking service API authentication and schema')
    # Wait only for PostgREST schema reload; never retry a mutating request.
    url='https://'+STAGE+'.supabase.co/rest/v1/voom_admin_billing_changes?select=request_key&limit=0'
    for attempt in range(12):
        status,_=request(url,service,expected=(200,404))
        if status==200:break
        time.sleep(1)
    assert status==200, 'PostgREST did not reload; inspect record before retrying'
    # Prove the low-privilege key is valid before relying on its permission denials.
    phase('checking low-privilege API key authentication')
    anonymous_status,_=request('https://'+STAGE+'.supabase.co/auth/v1/settings',anonymous)
    assert anonymous_status==200, 'Anonymous API authentication failed'
    a,b,c,ui=fixtures
    keys=report.setdefault('api_request_keys',{'plan':'admin-qa-'+str(uuid.uuid4()),'gift':'admin-qa-'+str(uuid.uuid4()),'reservation':'admin-qa-'+str(uuid.uuid4())})
    report['status']='API_ACCEPTANCE_STARTED';save()
    key=keys['plan']
    first=change(a,key,'max','free',0);assert first['plan_after']=='max' and first['credit_balance_after']['allowance']==500
    assert first['credit_balance_after']['bonusRemaining']==0
    passed('real service-role PostgREST plan-only request')
    retry=change(a,key,'max','free',0);assert retry==first
    passed('identical service-role retry returns original immutable receipt')
    gift=change(b,keys['gift'],credits=50);assert gift['plan_after']=='free' and gift['credit_balance_after']['bonusRemaining']==50
    reservation=rpc('reserve_media_credits',{'p_owner_user_id':b,'p_generation_id':keys['reservation'],'p_media_type':'video','p_credits':40,'p_source':'user_request'})[1]
    assert reservation['ok'] and reservation['bonusFunded'] and reservation['bonusRemaining']==10
    passed('Free gift funds explicit reservation without calling a generation provider')
    state=sql(STAGE,"select plan,automation_level,allow_automatic_paid_media from businesses where owner_user_id='"+c+"'")[0]
    credits=rpc('media_credit_balance',{'p_owner_user_id':c})[1]
    assert state['plan']=='free' and credits['bonusRemaining']==0 and state['automation_level']=='manual' and not state['allow_automatic_paid_media']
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
