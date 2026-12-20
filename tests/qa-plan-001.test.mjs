import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {planReconciliationBundle,planReconciliationDocument} from './helpers/plan-one-off-reconciliation.mjs';
import {documentFrom,importApp,react,renderToStaticMarkup,measureRenderedPages,withClientBundle,RenderedSurfaceUnavailable} from './helpers/rendered-surface.mjs';

function keyedPlanChildren() {
  const source=ts.createSourceFile('PlanWorkspace.tsx',readFileSync(new URL('../components/voom/operating/PlanWorkspace.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const fn=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='PlanWorkspace');
  const returned=fn.body.statements.find(ts.isReturnStatement).expression;
  const root=ts.isParenthesizedExpression(returned)?returned.expression:returned;
  const bindings={ownerId:'qa-plan-owner',noteWeek:'2026-12-07'};
  const value=node=>{
    if(ts.isIdentifier(node))return bindings[node.text];
    if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))return node.text;
    if(ts.isTemplateExpression(node))return node.head.text+node.templateSpans.map(span=>value(span.expression)+span.literal.text).join('');
    throw Error('Update fixture for new key expression: '+node.getText(source));
  };
  return root.children.filter(ts.isJsxSelfClosingElement).flatMap(node=>{
    const attr=node.attributes.properties.find(attr=>ts.isJsxAttribute(attr)&&attr.name.text==='key');
    return attr?[{component:node.tagName.getText(source),key:value(attr.initializer.expression)}]:[];
  });
}

test('Plan direct keyed siblings have distinct identities for the same owner',()=>{
  const children=keyedPlanChildren();
  assert.equal(children.filter(child=>child.component==='OneOffPlanPosts').length,1);
  assert.equal(children.filter(child=>child.component==='WeeklyReview').length,1);
  assert.equal(new Set(children.map(child=>child.key)).size,children.length,JSON.stringify(children));
});

test('full Plan SSR starts with exactly one one-off section and one loading status',async()=>{
  const {PlanWorkspace}=await importApp('components/voom/operating/PlanWorkspace.tsx');
  const {ModalProvider}=await importApp('lib/voom/modal.tsx');
  const snapshot={timeZone:'Asia/Dubai',today:'2026-12-12',cadence:'3x_week',cadenceLabel:'3x per week',mode:'manual',selectedChannels:[],planId:null,planGoal:null,planValidFrom:null,planValidUntil:null,planDraftIds:[],items:[]};
  const html=renderToStaticMarkup(react.createElement(ModalProvider,null,react.createElement(PlanWorkspace,{ownerId:'qa-plan-owner',initial:snapshot})));
  assert.equal((html.match(/aria-labelledby="one-off-posts"/g)??[]).length,1);
  assert.equal((html.match(/Updating individual posts…/g)??[]).length,1);
});

test('full Plan reconciliation fixture compiles, blocks live network and never invokes a write',()=>{
  assert.doesNotThrow(()=>new vm.Script(planReconciliationBundle()));
  const doc=planReconciliationDocument();
  assert.match(doc,/Fixture forbids writes/);
  assert.doesNotMatch(doc,/https:\/\/(?:.*supabase|.*staging\.vercel)/);
});

test('full Plan browser keeps exactly one resolved Draft · Unscheduled section through parent rerenders and read retries',{timeout:60000},async t=>{
  let results;
  try{results=await measureRenderedPages([{name:'full Plan parent reconciliation',width:1280,height:956,html:withClientBundle(await documentFrom('<h1 id="qa-plan-result">RUNNING</h1><pre id="qa-plan-report"></pre><div id="root"></div>'),planReconciliationBundle()),evaluate:`(async()=>{for(let i=0;i<120;i++){const result=document.getElementById('qa-plan-result').textContent;if(result!=='RUNNING')return {result,report:document.getElementById('qa-plan-report').textContent};await new Promise(resolve=>setTimeout(resolve,30))}throw Error('Regression fixture did not finish')})()`}]);}
  catch(error){if(error instanceof RenderedSurfaceUnavailable)return t.skip('Headless unavailable; run the same checked-in full Plan fixture in existing Chrome. '+error.message);throw error}
  const result=results[0];assert.equal(result.evaluateError,null);assert.equal(result.evaluate.result,'PASS',result.evaluate.report);
  const report=JSON.parse(result.evaluate.report);assert.equal(report.pass,true);assert.equal(report.duplicateKeyWarnings.length,0);
  for(const check of report.checks){assert.equal(check.sectionCount,1,check.phase);assert.equal(check.loadingCount,0,check.phase);assert.equal(check.weeklyContainsDraft,false,check.phase);assert.equal(check.pass,true,check.phase);}
});
