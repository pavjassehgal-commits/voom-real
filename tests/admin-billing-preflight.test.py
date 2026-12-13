"""Offline regressions for the hosted release preflight; never contact a service."""
import importlib.util
import sys
import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('admin_preflight', ROOT/'scripts/admin-billing/hosted-acceptance.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
MIGRATION = (ROOT/'supabase/migrations/0093_admin_plan_credit_grants.sql').read_text()

class PreflightTests(unittest.TestCase):
    def test_absent_history_never_queries_the_absent_relation(self):
        with patch.object(runner,'sql',return_value=[]) as query:
            history=runner.migration_history(runner.STAGE)
        self.assertEqual(query.call_count,1)
        self.assertEqual(history['mode'],'schema_fingerprints_only')
        script=runner.guarded_migration(MIGRATION,history)
        self.assertNotIn('insert into supabase_migrations.schema_migrations',script)
        self.assertNotIn('create schema supabase_migrations',script)
        self.assertIn('migration_history_changed_repeat_preflight',script)
        self.assertIn("notify pgrst,'reload schema'; commit;",script)

    def history(self,versions,columns=None):
        return patch.object(runner,'sql',side_effect=[
            [{'schema_name':'supabase_migrations','relation_name':'schema_migrations'}],
            columns if columns is not None else [
                {'column_name':'version','data_type':'text'},
                {'column_name':'name','data_type':'text'},
                {'column_name':'statements','data_type':'ARRAY'}],
            [{'version':version} for version in versions]])

    def test_existing_history_records_only_the_new_reviewed_migration(self):
        with self.history(['0087','0091','0092']):history=runner.migration_history(runner.STAGE)
        script=runner.guarded_migration(MIGRATION,history)
        self.assertIn("values('0093','admin_plan_credit_grants'",script)
        self.assertNotIn("values('0087'",script)
        self.assertNotIn('create schema supabase_migrations',script)

    def test_recorded_0093_refuses_reinstallation(self):
        with self.history(['0087','0093']), self.assertRaisesRegex(AssertionError,'does not permit'):
            runner.migration_history(runner.STAGE)

    def test_existing_history_missing_0087_requires_inspection(self):
        with self.history(['0091']), self.assertRaisesRegex(AssertionError,'does not permit'):
            runner.migration_history(runner.STAGE)

    def test_unrecognized_history_shape_is_not_written(self):
        with self.history(['0087'],[{'column_name':'version','data_type':'integer'}]), self.assertRaisesRegex(AssertionError,'shape'):
            runner.migration_history(runner.STAGE)

    def test_alternative_history_is_not_silently_ignored(self):
        with patch.object(runner,'sql',return_value=[{'schema_name':'public','relation_name':'migration_log'}]), self.assertRaisesRegex(AssertionError,'Alternative'):
            runner.migration_history(runner.STAGE)

    def test_empty_matching_function_lists_do_not_pass(self):
        with self.assertRaisesRegex(AssertionError,'functions missing'):
            runner.validate_billing_prerequisites([],[],{}, {})

    def test_matching_names_with_different_permissions_do_not_pass(self):
        production=[{'name':name,'signature':name+'()','service_execute':True} for name in sorted(runner.REQUIRED_BILLING_FUNCTIONS)]
        staging=[dict(row) for row in production];staging[0]['service_execute']=False
        with self.assertRaisesRegex(AssertionError,'permissions differ'):
            runner.validate_billing_prerequisites(production,staging,{}, {})

    def trigger_pair(self):
        live={'name':'protect_business_automation_mode','signature':'protect_business_automation_mode()',
            'definition':'7acd0ea7ca4589cc81ed795f66a0a834','result_type':'trigger','argument_count':0,
            'anon_execute':False,'authenticated_execute':False,'service_execute':False}
        return live,dict(live,service_execute=True)

    def test_only_exact_reviewed_trigger_acl_difference_is_accepted_without_mutation(self):
        live,staging=self.trigger_pair()
        before=(dict(live),dict(staging))
        differences=runner.reviewed_definition_differences([live],[staging])
        self.assertEqual(len(differences),1)
        self.assertEqual(differences[0]['action'],'Preserve both ACLs unchanged')
        self.assertEqual((live,staging),before)

    def test_different_trigger_source_is_rejected(self):
        live,staging=self.trigger_pair();staging['definition']='unreviewed'
        with self.assertRaisesRegex(AssertionError,'permissions differ'):
            runner.reviewed_definition_differences([live],[staging])

    def test_ordinary_callable_function_does_not_receive_trigger_exception(self):
        live,staging=self.trigger_pair();live['result_type']=staging['result_type']='jsonb'
        with self.assertRaisesRegex(AssertionError,'permissions differ'):
            runner.reviewed_definition_differences([live],[staging])

    def test_customer_access_does_not_receive_trigger_exception(self):
        for key in ['anon_execute','authenticated_execute']:
            live,staging=self.trigger_pair();live[key]=staging[key]=True
            with self.assertRaisesRegex(AssertionError,'permissions differ'):
                runner.reviewed_definition_differences([live],[staging])

    def test_reverse_permission_difference_is_rejected(self):
        live,staging=self.trigger_pair()
        with self.assertRaisesRegex(AssertionError,'permissions differ'):
            runner.reviewed_definition_differences([staging],[live])

    def test_modern_secret_is_sent_only_as_api_key(self):
        headers=runner.api_headers('sb_secret_synthetic_only',secret=True)
        self.assertEqual(headers['apikey'],'sb_secret_synthetic_only')
        self.assertNotIn('Authorization',headers)

    def test_publishable_key_is_not_sent_as_bearer(self):
        self.assertNotIn('Authorization',runner.api_headers('sb_publishable_synthetic_only'))

    def test_legacy_jwt_header_path_is_preserved(self):
        key='eyJsynthetic.payload.signature'
        self.assertEqual(runner.api_headers(key,secret=True)['Authorization'],'Bearer '+key)

    def test_invalid_key_format_is_refused_without_exposing_it(self):
        for key in ['sb_secret_fake\nInjected: header','wrong-key']:
            with self.assertRaisesRegex(AssertionError,'value hidden') as error:
                runner.api_headers(key,secret=True)
            self.assertNotIn(key,str(error.exception))

    def test_native_http_client_identifies_itself_as_server_side(self):
        from unittest.mock import MagicMock
        response=MagicMock();response.__enter__.return_value=response
        response.status=200;response.read.return_value=b'{}'
        with patch.object(runner.urllib.request,'urlopen',return_value=response) as opened:
            runner.request('https://example.invalid',{})
        request=opened.call_args.args[0]
        self.assertEqual(request.get_header('User-agent'),'voom-admin-acceptance-server/1.0')

    def test_production_mutation_is_refused_before_network_request(self):
        with patch.object(runner,'request') as request, self.assertRaisesRegex(AssertionError,'Production writes'):
            runner.sql(runner.PROD,'select 1',False)
        request.assert_not_called()

class ResumeSafetyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec=importlib.util.spec_from_file_location('admin_resume',ROOT/'scripts/admin-billing/resume-hosted-acceptance.py')
        cls.resume=importlib.util.module_from_spec(spec);spec.loader.exec_module(cls.resume)

    def checkpoint(self):
        return {'project':runner.STAGE,'migration_sha256':runner.SQL_SHA,
            'status':'STAGING_ACCEPTANCE_STARTED','checks':[self.resume.INSTALL_CHECK],
            'production_writes':0,'fixtures':['00000000-0000-0000-0000-00000000000'+str(i) for i in range(1,5)]}

    def test_resume_accepts_only_saved_pre_api_checkpoint(self):
        report=self.checkpoint()
        self.assertEqual(self.resume.validate_checkpoint(report),report['fixtures'])

    def test_resume_refuses_prior_api_activity(self):
        for field,value in [('status','API_ACCEPTANCE_STARTED'),('api_request_keys',{'plan':'already-started'})]:
            report=self.checkpoint();report[field]=value
            with self.assertRaises(AssertionError):self.resume.validate_checkpoint(report)

    def test_resume_refuses_wrong_project_and_duplicate_fixtures(self):
        report=self.checkpoint();report['project']=runner.PROD
        with self.assertRaises(AssertionError):self.resume.validate_checkpoint(report)
        report=self.checkpoint();report['fixtures'][1]=report['fixtures'][0]
        with self.assertRaises(AssertionError):self.resume.validate_checkpoint(report)

    def test_resume_inventory_is_exactly_the_reviewed_seven_functions(self):
        self.assertEqual(len(self.resume.expected_sources(MIGRATION)),7)
        with self.assertRaises(AssertionError):self.resume.expected_sources('begin; commit;')

    def test_api_authentication_failure_cannot_start_a_grant(self):
        report=self.checkpoint();report.update(existing_before={},google_before={})
        with patch.object(runner,'service',{},create=True),patch.object(runner,'request',side_effect=RuntimeError('API auth refused')),patch.object(runner,'change') as change:
            with self.assertRaisesRegex(RuntimeError,'API auth refused'):
                runner.complete_api_acceptance(report,{})
        change.assert_not_called();self.assertNotIn('api_request_keys',report)

    def test_request_keys_are_saved_before_a_mutating_api_call(self):
        report=self.checkpoint();report.update(existing_before={},google_before={})
        with tempfile.TemporaryDirectory(prefix='voom-admin-resume-test-') as directory:
            record=Path(directory)/'progress.json'
            def uncertain_call(owner,key,*args):
                saved=json.loads(record.read_text())
                self.assertEqual(saved['status'],'API_ACCEPTANCE_STARTED')
                self.assertEqual(saved['api_request_keys']['plan'],key)
                raise RuntimeError('Simulated uncertain response')
            with patch.object(runner,'RECORD',record),patch.object(runner,'service',{},create=True),patch.object(runner,'request',return_value=(200,{})),patch.object(runner,'change',side_effect=uncertain_call):
                with self.assertRaisesRegex(RuntimeError,'uncertain response'):
                    runner.complete_api_acceptance(report,{})
            with self.assertRaises(AssertionError):self.resume.validate_checkpoint(json.loads(record.read_text()))

if __name__=='__main__':unittest.main()
