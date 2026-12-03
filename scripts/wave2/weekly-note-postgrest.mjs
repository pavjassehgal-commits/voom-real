/** Optional real HTTP checks, called only by the verified disposable-cluster runner. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHmac,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {createWriteStream} from 'node:fs';
import path from 'node:path';
export async function checkPostgrest({admin,fixture,cluster,database,socket,binary}){
  assert.ok(path.isAbsolute(binary));
  const port=await new Promise((resolve,reject)=>{
    const probe=createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port))});
  });
  const secret=randomBytes(48).toString('base64url'); // ephemeral local signing material; never printed/saved
  const token=role=>{
    const header=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url');
    const payload=Buffer.from(JSON.stringify({role,exp:Math.floor(Date.now()/1000)+120})).toString('base64url');
    return `${header}.${payload}.${createHmac('sha256',secret).update(header+'.'+payload).digest('base64url')}`;
  };
  const uri=`postgresql://voom_weekly_note@/${database}?host=${encodeURIComponent(socket)}&port=55436`;
  const log=createWriteStream(path.join(cluster,'postgrest.log'));
  const server=spawn(binary,[],{env:{PATH:'/usr/bin:/bin',PGRST_DB_URI:uri,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(port),PGRST_LOG_LEVEL:'error'},stdio:['ignore','pipe','pipe']});
  server.stdout.pipe(log,{end:false});server.stderr.pipe(log,{end:false});
  let startError;server.on('error',error=>{startError=error});
  const url=`http://127.0.0.1:${port}/rest/v1/rpc/save_plan_weekly_note`;
  // Standalone PostgREST serves /rpc directly; Supabase's /rest/v1 gateway is
  // absent here. Both paths are verified separately (SDK gateway tests + HTTP).
  const endpoint=url.replace('/rest/v1','');
  const send=async(args,role='service_role')=>{
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',...(role?{Authorization:`Bearer ${token(role)}`}:{})},body:JSON.stringify(args),signal:AbortSignal.timeout(10000)});
    return {status:response.status,body:await response.json()};
  };
  try{
    let ready=false;
    for(let i=0;i<100;i++){
      if(startError)throw startError;
      assert.equal(server.exitCode,null,'PostgREST exited during startup');
      try{const response=await fetch(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(500)});if(response.ok){ready=true;break}}catch{/* starting */}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.ok(ready,'PostgREST did not become ready');
    const f=await fixture();
    const args=(note,previous='')=>({p_owner_user_id:f.owner,p_plan_id:f.plan,p_week:f.week,p_note:note,p_previous_note:previous});
    assert.equal((await send(args('Anonymous'),null)).status,401);
    assert.equal((await send(args('Authenticated'),'authenticated')).status,403);
    for(const [note,previous] of [['Saved',''],['Edited','Saved'],['','Edited']]){
      const response=await send(args(note,previous));assert.equal(response.status,200);assert.equal(response.body.state,'saved');assert.equal(response.body.note,note);
    }
    const competing=await Promise.all([send(args('First')),send(args('Second'))]);
    assert.deepEqual(competing.map(r=>r.body.state).sort(),['conflict','saved']);
    const winner=competing.find(r=>r.body.state==='saved').body.note;
    assert.equal((await send(args('Stale','old'))).body.state,'conflict');
    assert.equal((await send({...args('Foreign'),p_owner_user_id:(await fixture()).owner})).body.state,'not_found');
    await admin.query("update marketing_plans set source_summary=source_summary||jsonb_build_object('keep','metadata','weeklyNotes',(select jsonb_object_agg(to_char($2::date-i*7,'YYYY-MM-DD'),repeat('x',800)) from generate_series(0,519) i)) where id=$1",[f.plan,f.week]);
    assert.equal((await send(args('Bounded','x'.repeat(800)))).body.state,'saved');
    const stored=(await admin.query('select source_summary from marketing_plans where id=$1',[f.plan])).rows[0].source_summary;
    assert.equal(Object.keys(stored.weeklyNotes).length,2);assert.equal(stored.keep,'metadata');
    await admin.query("create function public.weekly_note_http_fail() returns trigger language plpgsql as $$begin raise exception 'http_injected_failure';end$$;create trigger weekly_note_http_fail before update on marketing_plans for each row execute function weekly_note_http_fail()");
    try{assert.ok((await send(args('Rollback','Bounded'))).status>=400)}finally{await admin.query('drop trigger weekly_note_http_fail on marketing_plans;drop function public.weekly_note_http_fail()')}
    assert.deepEqual((await admin.query('select source_summary from marketing_plans where id=$1',[f.plan])).rows[0].source_summary,stored);
    assert.ok(winner);console.log('HTTP PASS: real PostgREST role denial, save/edit/clear, competing/stale saves, foreign Plan, large-history pruning and SQL rollback');
  }finally{
    if(server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);if(server.exitCode===null)server.kill('SIGKILL')}
    log.end();
  }
}
