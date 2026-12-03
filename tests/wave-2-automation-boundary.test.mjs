/** Client/server boundary regression; no database writes or external services. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {importApp} from './helpers/rendered-surface.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const pureFile='lib/voom/effective-automation-mode.ts';
const safetyFile='lib/voom/automation-safety.ts';
const pure=await importApp(pureFile),safety=await importApp(safetyFile);

async function runtimeImports(file){
  const source=await readFile(path.join(root,file),'utf8');
  // Inspect emitted imports: type-only and erased imports must not create false edges.
  const emitted=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const ast=ts.createSourceFile(file,emitted,ts.ScriptTarget.Latest,true);
  const imports=[];
  function visit(node){
    if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))imports.push(node.moduleSpecifier.text);
    if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&ts.isStringLiteral(node.arguments[0]))imports.push(node.arguments[0].text);
    ts.forEachChild(node,visit);
  }
  visit(ast);return {source,imports};
}
async function graph(entry){
  const visited=new Set();
  async function walk(file){
    if(visited.has(file))return;visited.add(file);
    const {imports}=await runtimeImports(file);
    for(const specifier of imports){
      assert.notEqual(specifier,'server-only',`server-only reached via ${file}`);
      assert.ok(!specifier.startsWith('node:'),`server built-in reached via ${file}`);
      const base=specifier.startsWith('@/')?specifier.slice(2):specifier.startsWith('.')?path.join(path.dirname(file),specifier):null;
      if(!base)continue;
      let resolved;
      for(const candidate of [base,base+'.ts',base+'.tsx',path.join(base,'index.ts')]){
        try{await readFile(path.join(root,candidate));resolved=candidate;break}catch{/* Try the next module suffix. */}
      }
      assert.ok(resolved,`unresolved local import ${specifier} in ${file}`);
      if(resolved.startsWith('lib/billing/'))assert.equal(resolved,'lib/billing/plans.ts','only pure public plan definitions may enter this helper graph');
      await walk(resolved);
    }
  }
  await walk(entry);return [...visited].sort();
}

test('browser helper has only pure runtime dependencies; server module remains sealed (positive control)',async()=>{
  assert.deepEqual(await graph(pureFile),[pureFile,'lib/billing/plans.ts','lib/voom/automation.ts'].sort());
  await assert.rejects(()=>graph(safetyFile),/server-only reached/);
  assert.equal(safety.effectiveAutomationMode,pure.effectiveAutomationMode,'server compatibility re-export is the same function');
});

test('Settings and every Client Component avoid the server automation module',async()=>{
  const settings=await runtimeImports('app/app/(shell)/settings/page.tsx');
  assert.match(settings.source,/^["']use client["']/);
  assert.ok(settings.imports.includes('@/lib/voom/effective-automation-mode'));
  async function scan(directory){
    for(const entry of await readdir(path.join(root,directory),{withFileTypes:true})){
      const file=path.join(directory,entry.name);
      if(entry.isDirectory())await scan(file);
      else if(/\.tsx?$/.test(file)){
        const {source,imports}=await runtimeImports(file);
        if(!/^\s*["']use client["'];?/m.test(source))continue;
        for(const specifier of imports){
          const resolved=specifier.startsWith('@/')?specifier.slice(2):specifier.startsWith('.')?path.join(path.dirname(file),specifier):specifier;
          assert.ok(![safetyFile,safetyFile.slice(0,-3),'lib/billing/starter','lib/billing/starter.ts'].includes(resolved),`${file} must not import ${specifier}`);
        }
      }
    }
  }
  await scan('app');await scan('components');await scan('lib');
});

test('effective modes preserve canonical values, starter Free Assisted, downgrade caps and fail-closed defaults',()=>{
  for(const [stored,plan,eligible,expected] of [
    ['manual','free',false,'manual'],['assisted','free',false,'manual'],['assisted','free',true,'assisted'],
    ['autopilot','free',true,'assisted'],['autopilot','free',false,'manual'],['autopilot','pro',false,'assisted'],
    ['assisted','pro',false,'assisted'],['manual','max',true,'manual'],['autopilot','max',false,'autopilot'],
    ['MARA drafts, I approve','free',true,'manual'],[null,'max',true,'manual'],['unknown','max',true,'manual'],
    ['autopilot',null,false,'manual'],
  ])assert.equal(pure.effectiveAutomationMode(stored,plan,eligible),expected,JSON.stringify([stored,plan,eligible]));
});

test('server still reads owner receipt, enforces pause/mode/plan and fails closed independently of browser display',async()=>{
  const owner='77777777-7777-4777-8777-777777777777',calls=[];
  let unavailable=false,row={plan:'free',automation_level:'assisted',automation_paused_at:null};
  const db={
    from(table){assert.equal(table,'businesses');const q={select(){return q},eq(key,value){assert.equal(key,'owner_user_id');assert.equal(value,owner);return q},async maybeSingle(){return {data:row,error:null}}};return q},
    async rpc(name,args){calls.push({name,args});return unavailable?{data:null,error:new Error('unavailable')}:{data:{eligible:true,remaining:15,used:0},error:null}},
  };
  assert.equal(pure.effectiveAutomationMode('assisted','free',true),'assisted');
  await safety.assertAutonomousWorkAllowed(db,owner,'assisted',true);
  assert.deepEqual(calls,[{name:'starter_credit_state',args:{p_owner_user_id:owner}}]);
  await assert.rejects(()=>safety.assertAutonomousWorkAllowed(db,owner,'assisted'),/automation_subscription_restricted/);
  unavailable=true;await assert.rejects(()=>safety.assertAutonomousWorkAllowed(db,owner,'assisted',true),/could not be verified/);
  row={...row,automation_paused_at:'2026-12-03'};await assert.rejects(()=>safety.assertAutonomousWorkAllowed(db,owner,'assisted',true),/automation_paused/);
  row={plan:'pro',automation_level:'assisted',automation_paused_at:null};
  await safety.assertAutonomousWorkAllowed(db,owner,'assisted',true);
  await assert.rejects(()=>safety.assertAutonomousWorkAllowed(db,owner,'autopilot'),/automation_mode_changed/);
});

test('staging-applied 0087 remains byte-identical',async()=>{
  const sql=await readFile(path.join(root,'supabase/migrations/0087_new_account_starter_images.sql'));
  assert.equal(createHash('sha256').update(sql).digest('hex'),'a6c10fe697b2e003902c9a70f599ffaa91b6029c9c0923e2cd0f1e0831b44cee');
});
