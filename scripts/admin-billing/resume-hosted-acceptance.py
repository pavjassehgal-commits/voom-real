#!/usr/bin/env python3
"""Resume only the verified pre-API staging checkpoint; never reinstall or create users."""
import hashlib
import importlib.util
import json
import re
import subprocess
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('admin_acceptance',HERE/'hosted-acceptance.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
INSTALL_CHECK='0093 staging installation preserves existing accounts and balances'


def validate_checkpoint(report):
    assert report['project']==r.STAGE and report['migration_sha256']==r.SQL_SHA, 'Checkpoint target or migration mismatch'
    assert report['status']=='STAGING_ACCEPTANCE_STARTED' and report['checks']==[INSTALL_CHECK], 'Not the pre-API checkpoint; reconcile existing operations before any retry'
    assert report.get('production_writes')==0 and not report.get('api_request_keys'), 'Unexpected prior API activity; inspect before proceeding'
    fixtures=report['fixtures']
    import uuid
    assert len(fixtures)==4 and len(set(fixtures))==4
    for owner in fixtures:assert str(uuid.UUID(owner))==owner
    return fixtures


def expected_sources(migration):
    found=re.findall(r'create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(.*?\bas\s+\$\$(.*?)\$\$;',migration,re.I|re.S)
    expected={name:hashlib.md5(body.encode()).hexdigest() for name,body in found}
    assert len(found)==len(expected)==7, 'Unexpected reviewed migration function inventory'
    return expected


def verify_installed(report,migration):
    expected=expected_sources(migration)
    names=','.join("'"+name+"'" for name in sorted(expected))
    rows=r.sql(r.STAGE,"select p.proname name,md5(p.prosrc) source_md5,p.prorettype::regtype::text result_type,p.prosecdef security_definer,p.proconfig config,has_function_privilege('anon',p.oid,'EXECUTE') anon_execute,has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_execute,has_function_privilege('service_role',p.oid,'EXECUTE') service_execute from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ("+names+") order by p.proname")
    assert len(rows)==7 and {row['name'] for row in rows}==set(expected), 'Installed function inventory mismatch'
    trigger_names={'apply_admin_billing_change','finish_admin_billing_change','protect_admin_billing_receipt'}
    for row in rows:
        name=row['name']
        assert row['source_md5']==expected[name], 'Installed SQL body differs from native-tested migration: '+name
        assert row['anon_execute'] is False and row['authenticated_execute'] is False, 'Unexpected customer function access'
        assert row['service_execute']==(name not in trigger_names), 'Unexpected service function access'
        assert row['security_definer']==(name not in {'protect_admin_billing_receipt','admin_change_user_billing'}), 'Unexpected function security mode'
        assert any(value.replace(' ','')=='search_path=pg_catalog,public' for value in row['config'] or []), 'Unexpected function search path'
        if name in trigger_names:assert row['result_type']=='trigger'
    unchanged=[row for row in r.sql(r.STAGE,r.BILLING_DEFINITIONS_SQL) if row['name'] not in {'media_credit_balance','reserve_media_credits'}]
    before=[row for row in report['billing_definitions'] if row['name'] not in {'media_credit_balance','reserve_media_credits'}]
    assert unchanged==before, 'An unrelated prerequisite function or ACL changed'
    relation=r.sql(r.STAGE,"select c.relrowsecurity rls,has_table_privilege('anon',c.oid,'SELECT') anon_select,has_table_privilege('authenticated',c.oid,'SELECT') customer_select,(select count(*) from pg_attribute where attrelid='public.voom_credit_ledger'::regclass and attname='admin_credits_used' and not attisdropped) funding_columns from pg_class c where c.oid='public.voom_admin_billing_changes'::regclass")[0]
    assert relation=={'rls':True,'anon_select':False,'customer_select':False,'funding_columns':1}, 'Unexpected installed admin boundary'
    return rows


def read_existing_project_headers():
    # These are already-existing default keys of the verified isolated project.
    # No key creation, rotation, environment write, logging or persistence occurs.
    r.phase('reading existing isolated Supabase API credentials')
    items=r.request('https://api.supabase.com/v1/projects/'+r.STAGE+'/api-keys?reveal=true',r.management)[1]
    assert isinstance(items,list), 'Unexpected API key inventory shape'
    secret=[item for item in items if item.get('name')=='default' and item.get('type')=='secret']
    public=[item for item in items if item.get('name')=='default' and item.get('type')=='publishable']
    assert len(secret)==1 and len(public)==1, 'Existing default staging credentials are missing or ambiguous; no keys will be created'
    return r.api_headers(secret[0]['api_key'],secret=True),r.api_headers(public[0]['api_key'])


def main():
    assert r.RECORD.exists(), 'No saved staging checkpoint'
    report=json.loads(r.RECORD.read_text())
    fixtures=validate_checkpoint(report)
    assert not subprocess.check_output(['git','status','--porcelain'],cwd=r.ROOT,text=True).strip(), 'Commit/review local source before resuming'
    migration=(r.ROOT/'supabase/migrations/0093_admin_plan_credit_grants.sql').read_text()
    assert hashlib.sha256(migration.encode()).hexdigest()==r.SQL_SHA
    r.phase('reading existing Supabase login')
    key=subprocess.run(['security','find-generic-password','-s','Supabase CLI','-a','supabase','-w'],capture_output=True,text=True,timeout=20)
    assert key.returncode==0, 'Existing Supabase CLI login unavailable'
    r.management={'Authorization':'Bearer '+key.stdout.strip(),'Content-Type':'application/json'}
    for ref in [r.PROD,r.STAGE]:
        project=r.request('https://api.supabase.com/v1/projects/'+ref,r.management)[1]
        assert project['id']==ref and project['organization_id']=='xsowtzcyhcdpkybjgofb'
    r.phase('verifying installed staging migration without reinstalling it')
    definitions=verify_installed(report,migration)
    r.phase('verifying original test accounts are still untouched')
    ids=','.join("'"+owner+"'::uuid" for owner in fixtures)
    users=r.sql(r.STAGE,'select id,email from auth.users where id in ('+ids+') order by id')
    assert len(users)==4 and {row['email'] for row in users}=={owner+'@example.invalid' for owner in fixtures}
    businesses=r.sql(r.STAGE,"select owner_user_id,plan,automation_level,allow_automatic_paid_media,brand_name from businesses where owner_user_id in ("+ids+")")
    assert len(businesses)==4 and {row['owner_user_id'] for row in businesses}==set(fixtures)
    for row in businesses:
        assert row['plan']=='free' and row['automation_level']=='manual' and not row['allow_automatic_paid_media']
        assert row['brand_name']=='[ADMIN-QA] Synthetic acceptance only'
    activity=r.sql(r.STAGE,"select (select count(*) from voom_admin_billing_changes) requests,(select count(*) from voom_credit_ledger where owner_user_id in ("+ids+")) fixture_ledger_rows")[0]
    assert activity=={'requests':0,'fixture_ledger_rows':0}, 'Existing plan/grant/reservation activity found; do not retry blindly'
    assert r.snapshots(fixtures)==report['existing_before'], 'Pre-existing staging data or paused jobs changed'
    assert r.google_state()==report['google_before'], 'Production Google state changed; inspect before proceeding'
    r.service,anonymous=read_existing_project_headers()
    report['api_credential_source']='Existing default isolated-project keys; no creation, rotation or Vercel configuration change'
    # No writes are made until API authentication succeeds inside the shared checks.
    report['resume_source_sha']=subprocess.check_output(['git','rev-parse','HEAD'],cwd=r.ROOT,text=True).strip()
    report['resume_precheck']={'installed_function_sources_verified':len(definitions),'original_fixture_count':4,'prior_api_requests':0,'migration_reapplied':False,'users_created':0}
    r.complete_api_acceptance(report,anonymous)

if __name__=='__main__':
    try:main()
    except Exception as error:
        print('STOPPED: '+type(error).__name__+': '+str(error),flush=True)
        print('Do not rerun the original installer or delete the saved checkpoint.',flush=True)
        raise SystemExit(1)
