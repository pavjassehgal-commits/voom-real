// Local real components + real cross-tab transport; synthetic APIs, no hosted access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { Script } from 'node:vm';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const bundle = buildClientBundle(`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {ModalProvider} from './lib/voom/modal';
 import {VoomProvider} from './lib/voom/store';
 import {PostEditorModal} from './components/voom/modals/PostEditorModal';
 import {PublishingQueue} from './components/voom/PublishingQueue';
 import {watchAccountBoundary,signOutAcrossTabs} from './lib/voom/account-boundary';
 watchAccountBoundary({onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}};}},'synthetic-A',()=>{},href=>location.assign(href));
 const signOut=()=>signOutAcrossTabs(async()=>{
  const response=await fetch('/api/sign-out',{method:'POST'});if(!response.ok)throw Error('Sign out refused');
 },'synthetic-A',href=>location.assign(href)).catch(()=>{document.querySelector('#failure').textContent='Sign out refused';});
 createRoot(document.querySelector('#root')).render(<VoomProvider initialBusiness={{timezone:'Asia/Dubai'}}><ModalProvider>
  <PostEditorModal postId="synthetic-draft"/><PublishingQueue/>
  <button id="sign-out" onClick={signOut}>Synthetic sign out</button><p id="failure"/>
 </ModalProvider></VoomProvider>);
`);
test('focused browser fixture bundle parses', () => { new Script(bundle); });

const post = { id:'synthetic-draft',kind:'instagram_post',typeLabel:'Post',concept:'Synthetic post',caption:'Approved caption',
  cta:'',hashtags:[],format:'1:1',origin:'own_asset',scheduledAt:null,internalState:'approved',contentVersion:1,visual:null };

// Predicate polling avoids Puppeteer's eval-based waitForFunction under strict CSP.
async function until(check) {
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){if(await check())return;await new Promise(r=>setTimeout(r,25));}
  assert.fail('Browser condition did not settle');
}

const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
for(const editorOnly of [false,true])test(`Wave 0 staging follow-up (${editorOnly?'editor':'queue and sign-out'}): real browser, isolated APIs and strict network/CSP guards`, {skip: !existsSync(CHROME) && 'Google Chrome is not installed'}, async t => {
  let cancelled=false, allowCancel=true, allowSignOut=true,currentPost={...post,status:'approved',internalStateLabel:'Approved',mediaBrief:''};
  let mediaReceived,releaseMedia,mediaAllowed=true;const mutations=[];
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1cAAAAASUVORK5CYII=','base64');
  const violations=[], external=[], unexpected=[], errors=[];
  const directory=await mkdtemp(path.join(tmpdir(),'voom-followup-'));
  // One ordered cleanup: a failed step here must never leave Chrome or the server running.
  let server,browser;
  t.after(async()=>{
    try{await browser?.close();}finally{
      if(server?.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
      await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    }
  });
  await mkdir(path.join(directory,'home'));
  server=createServer(async(req,res)=>{
    const reply=(body,status=200,type='application/json')=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
    if(req.url==='/image.png')return reply(png,200,'image/png');
    if(req.url==='/bundle.js')return reply(bundle,200,'text/javascript');
    if(req.url==='/favicon.ico')return reply('',204);
    if(req.url==='/login')return reply('<p>Signed out</p>',200,'text/html');
    if(req.url==='/'){
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'");
      return reply('<div id="root"></div><script src="/bundle.js"></script>',200,'text/html');
    }
    if(req.url==='/api/sign-out'&&req.method==='POST')return reply('{}',allowSignOut?200:401);
    if(req.url==='/api/posts/synthetic-draft/asset'&&['POST','DELETE'].includes(req.method)){
      let body='';for await(const chunk of req)body+=chunk;
      mutations.push({method:req.method,body});
      await new Promise(resolve=>{releaseMedia=resolve;mediaReceived?.();});
      if(!mediaAllowed)return reply('{"error":"Synthetic upload failure"}',409);
      currentPost={...currentPost,contentVersion:currentPost.contentVersion+1,
        visual:req.method==='DELETE'?null:{displayName:'synthetic.png',mimeType:'image/png',byteSize:png.length,format:'1:1',previewUrl:'/image.png'},visualReady:req.method!=='DELETE'};
      return reply(JSON.stringify({post:currentPost}));
    }
    if(req.url==='/api/posts/synthetic-draft'&&req.method==='PATCH'){
      let body='';for await(const chunk of req)body+=chunk;
      const input=JSON.parse(body);mutations.push(input);
      if(editorOnly&&input.action==='save'){
        currentPost={...currentPost,concept:input.concept,caption:input.caption,cta:input.cta,hashtags:input.hashtags,
          mediaBrief:input.brief,scheduledAt:input.scheduledAt,contentVersion:currentPost.contentVersion+1};
        return reply(JSON.stringify({post:currentPost}));
      }
      if(editorOnly&&input.action==='approve')return reply('{"error":"Synthetic stale approval refusal"}',409);
      if(body!==JSON.stringify({action:'cancel'})){unexpected.push({url:req.url,method:req.method,body});return reply('{}',400);}
      if(!allowCancel)return reply('{"error":"Synthetic refusal"}',409);
      cancelled=true;currentPost={...currentPost,status:'rejected',internalState:'draft',internalStateLabel:'Draft'};return reply(JSON.stringify({post:currentPost}));
    }
    if(req.url==='/api/posts/synthetic-draft'&&req.method==='GET')return reply(JSON.stringify({post:currentPost}));
    if(req.url==='/api/posts/synthetic-draft/versions'&&req.method==='GET')return reply('{"versions":[]}');
    if(req.url==='/api/integrations/instagram/status'&&req.method==='GET')return reply('{"connected":true}');
    if(req.url==='/api/instagram/publishing-queue'&&req.method==='GET')return reply(JSON.stringify({connected:true,items:[{
      id:'queue',draftId:post.id,title:'Synthetic queued post',type:'Post',account:'Synthetic',scheduledAt:'2035-03-15T10:00:00Z',
      status:cancelled?'cancelled':'scheduled',statusLabel:cancelled?'Cancelled':'Scheduled',tone:'grey',autoPublish:!cancelled,attempts:0,
    }]}));
    unexpected.push({url:req.url,method:req.method});reply('{}',404);
  });
  // A denied local bind/launch is reported once, never retried or replaced with hosted infrastructure.
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin=`http://127.0.0.1:${server.address().port}`;
  browser=await puppeteer.launch({executablePath:CHROME,headless:true,timeout:20000,
    userDataDir:path.join(directory,'profile'),env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:path.join(directory,'home'),TMPDIR:directory},
    args:['--no-sandbox','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  async function page(){
    const page=await browser.newPage();await page.setRequestInterception(true);
    page.on('request',req=>{if(req.url().startsWith(origin+'/')||req.url().startsWith('data:')||req.url().startsWith('blob:'))void req.continue();
      else{external.push(req.url());void req.abort('blockedbyclient');}});
    page.on('pageerror',error=>errors.push(error.message));
    await page.exposeFunction('recordCsp',detail=>violations.push(detail));
    await page.evaluateOnNewDocument(()=>document.addEventListener('securitypolicyviolation',e=>window.recordCsp({directive:e.effectiveDirective,blocked:e.blockedURI})));
    await page.goto(origin);await until(()=>page.$('#sign-out'));return page;
  }
  if(!editorOnly){
  for(const allowed of [false,true])await t.test(`approval cancellation ${allowed?'refreshes queue without reload':'refusal preserves Scheduled'}`,async()=>{
    allowCancel=allowed;cancelled=false;const tab=await page();
    try{
      await until(()=>tab.evaluate(()=>!![...document.querySelectorAll('li')].find(li=>li.textContent.includes('Synthetic queued post'))?.textContent.includes('Scheduled')));
      await tab.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='Cancel approval').click());
      await until(()=>tab.evaluate(allowed=>document.body.textContent.includes(allowed?'Approval cancelled.':'Synthetic refusal'),allowed));
      await until(()=>tab.evaluate(label=>!![...document.querySelectorAll('li')].find(li=>li.textContent.includes('Synthetic queued post'))?.textContent.includes(label),allowed?'Cancelled':'Scheduled'));
      assert.equal(cancelled,allowed);
    }finally{await tab.close();}
  });
  await t.test('sign-out failure keeps editors; successful sign-out clears the other tab without focus',async()=>{
    cancelled=false;const editor=await page(), sender=await page();
    try{
      await sender.bringToFront();assert.equal(await editor.evaluate(()=>document.hasFocus()),false);
      allowSignOut=false;await sender.click('#sign-out');await until(()=>sender.evaluate(()=>document.querySelector('#failure')?.textContent==='Sign out refused'));
      assert.equal(editor.url(),origin+'/');assert.ok(await editor.$('textarea'));
      allowSignOut=true;await sender.click('#sign-out');
      await until(async()=>editor.url()===origin+'/login'&&sender.url()===origin+'/login');
      assert.equal(await editor.$('textarea'),null);
    }finally{await editor.close();await sender.close();}
  });
  } else {
    const imagePath=path.join(directory,'synthetic.png');await writeFile(imagePath,png);
    async function field(tab,label,value){
      const handle=await tab.evaluateHandle(label=>{
        const block=[...document.querySelectorAll('label')].find(n=>n.textContent.startsWith(label));
        return block?.querySelector('input,textarea');
      },label);
      assert.ok(handle.asElement(),label);
      if(value!==undefined){
        await handle.asElement().click();
        // Real keyboard input for text; native date/time setters must dispatch input for React.
        if(['Schedule date','Time'].includes(label))await handle.asElement().evaluate((el,value)=>{
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
        else {
          await handle.asElement().evaluate(el=>el.select());
          await handle.asElement().type(value);
        }
      }
      const result=await handle.asElement().evaluate(el=>el.value);await handle.dispose();return result;
    }
    async function clickText(tab,text){await tab.evaluate(text=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);if(!b)throw Error('Missing '+text);b.click();},text);}
    for(const action of ['upload','remove'])for(const succeeds of [true,false])await t.test(`editor ${action} success=${succeeds} retains live edits and explicit version review`,async()=>{
      mutations.length=0;cancelled=false;mediaAllowed=succeeds;
      currentPost={...post,status:'draft',internalState:'draft',internalStateLabel:'Draft',mediaBrief:'Saved brief',visualReady:true,
        visual:{displayName:'synthetic.png',mimeType:'image/png',format:'1:1',previewUrl:'/image.png',byteSize:png.length}};
      const tab=await page();
      try{
        await until(()=>tab.evaluate(()=>!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Remove visual')));
        await field(tab,'Title / concept','Unsaved title');await field(tab,'Caption','Unsaved caption');
        await field(tab,'Schedule date','2035-12-20');await field(tab,'Time','14:30');
        const received=new Promise(resolve=>{mediaReceived=resolve;});
        if(action==='upload')await (await tab.$('input[type=file]')).uploadFile(imagePath);
        else{
          await clickText(tab,'Remove visual');
          const hold=(await tab.evaluateHandle(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Yes, remove it')))).asElement();
          assert.ok(hold,'removal asks for confirmation');await hold.scrollIntoView();const box=await hold.boundingBox();
          await tab.mouse.move(box.x+box.width/2,box.y+box.height/2);
          await tab.mouse.down();await new Promise(r=>setTimeout(r,60));await tab.mouse.up();
          await until(()=>tab.evaluate(()=>document.body.textContent.includes('Let go early. Nothing changed')));
          assert.equal(mutations.length,0,'a short press removes nothing');
          await tab.mouse.down();await received;await tab.mouse.up();
        }
        await received;await field(tab,'Title / concept','Title during media');await field(tab,'Caption','Caption during media');
        await field(tab,'Schedule date','2035-12-21');await field(tab,'Time','15:45');
        releaseMedia();await until(()=>tab.evaluate(succeeds=>document.body.textContent.includes(succeeds?'Visual removed.':'Synthetic upload failure')||document.body.textContent.includes(succeeds?'Stored privately in Voom.':'Synthetic upload failure'),succeeds));
        assert.equal(await field(tab,'Title / concept'),'Title during media');assert.equal(await field(tab,'Caption'),'Caption during media');
        assert.equal(await field(tab,'Schedule date'),'2035-12-21');assert.equal(await field(tab,'Time'),'15:45');
        assert.equal(mutations.length,1,'media changes never save or approve text');
        if(action==='upload')assert.ok(!mutations[0].body.includes('Unsaved caption')&&!mutations[0].body.includes('Title during media'));
        // Unsaved edits are never offered a plain approval of the older saved version.
        assert.equal(await tab.evaluate(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Approve')),false);
        assert.equal(await tab.evaluate(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save and approve')),true);
        await clickText(tab,'Save Draft');await until(()=>tab.evaluate(()=>document.body.textContent.includes('Saved as a draft.')));
        assert.equal(mutations.at(-1).scheduledAt,'2035-12-21T11:45:00.000Z');
        await clickText(tab,'Approve');await until(()=>tab.evaluate(()=>document.body.textContent.includes('Synthetic stale approval refusal')));
        assert.deepEqual(mutations.at(-1),{action:'approve',contentVersion:currentPost.contentVersion});
        // Editing again: one press saves exactly what is on screen, then approves that saved version.
        await field(tab,'Caption','Reviewed caption');const before=mutations.length,savedVersion=currentPost.contentVersion;
        await clickText(tab,'Save and approve');await until(()=>mutations.length===before+2);
        assert.equal(mutations.at(-2).action,'save');assert.equal(mutations.at(-2).caption,'Reviewed caption');assert.equal(mutations.at(-2).contentVersion,savedVersion);
        assert.deepEqual(mutations.at(-1),{action:'approve',contentVersion:savedVersion+1});
        await until(()=>tab.evaluate(()=>document.body.textContent.includes('Synthetic stale approval refusal')));assert.equal(currentPost.status,'draft');
      }finally{releaseMedia?.();await tab.close();}
    });
    await t.test('cancelled record stays truthful after cancellation, save and reopen',async()=>{
      currentPost={...post,status:'approved',internalState:'approved',internalStateLabel:'Approved',mediaBrief:''};allowCancel=true;
      const tab=await page();
      try{
        await until(()=>tab.evaluate(()=>!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Cancel approval')));
        await clickText(tab,'Cancel approval');
        for(const reopened of [false,true]){
          if(reopened){await tab.reload();await until(()=>tab.evaluate(()=>document.body.textContent.includes('cannot be approved again')));}
          await until(()=>tab.evaluate(()=>document.body.textContent.includes('Approval cancelled')));
          assert.equal(await tab.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Approve')?.disabled),true);
          assert.equal(await tab.evaluate(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Cancel approval')),false);
          await clickText(tab,'Save changes');await until(()=>tab.evaluate(()=>document.body.textContent.includes('Approval remains cancelled.')));
          assert.equal(currentPost.status,'rejected');
        }
      }finally{await tab.close();}
    });
  }
  assert.deepEqual({violations,external,unexpected,errors},{violations:[],external:[],unexpected:[],errors:[]});
});
