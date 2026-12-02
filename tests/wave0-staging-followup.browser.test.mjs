// Local real components + real cross-tab transport; synthetic APIs, no hosted access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { Script } from 'node:vm';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const bundle = buildClientBundle(`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {ModalProvider} from './lib/voom/modal';
 import {PostEditorModal} from './components/voom/modals/PostEditorModal';
 import {PublishingQueue} from './components/voom/PublishingQueue';
 import {watchAccountBoundary,signOutAcrossTabs} from './lib/voom/account-boundary';
 watchAccountBoundary({onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}};}},'synthetic-A',()=>{},href=>location.assign(href));
 const signOut=()=>signOutAcrossTabs(async()=>{
  const response=await fetch('/api/sign-out',{method:'POST'});if(!response.ok)throw Error('Sign out refused');
 },'synthetic-A',href=>location.assign(href)).catch(()=>{document.querySelector('#failure').textContent='Sign out refused';});
 createRoot(document.querySelector('#root')).render(<ModalProvider>
  <PostEditorModal postId="synthetic-draft"/><PublishingQueue/>
  <button id="sign-out" onClick={signOut}>Synthetic sign out</button><p id="failure"/>
 </ModalProvider>);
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

test('Wave 0 staging follow-up: real browser, isolated APIs and strict network/CSP guards', {skip: process.env.VOOM_RUN_FOLLOWUP_BROWSER !== '1'}, async t => {
  let cancelled=false, allowCancel=true, allowSignOut=true;
  const violations=[], external=[], unexpected=[], errors=[];
  const directory=await mkdtemp(path.join(tmpdir(),'voom-followup-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));await mkdir(path.join(directory,'home'));
  const server=createServer(async(req,res)=>{
    const reply=(body,status=200,type='application/json')=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
    if(req.url==='/bundle.js')return reply(bundle,200,'text/javascript');
    if(req.url==='/favicon.ico')return reply('',204);
    if(req.url==='/login')return reply('<p>Signed out</p>',200,'text/html');
    if(req.url==='/'){
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'");
      return reply('<div id="root"></div><script src="/bundle.js"></script>',200,'text/html');
    }
    if(req.url==='/api/sign-out'&&req.method==='POST')return reply('{}',allowSignOut?200:401);
    if(req.url==='/api/posts/synthetic-draft'&&req.method==='PATCH'){
      let body='';for await(const chunk of req)body+=chunk;
      if(body!==JSON.stringify({action:'cancel'})){unexpected.push({url:req.url,method:req.method,body});return reply('{}',400);}
      if(!allowCancel)return reply('{"error":"Synthetic refusal"}',409);
      cancelled=true;return reply(JSON.stringify({post:{...post,internalState:'draft'}}));
    }
    if(req.url==='/api/posts/synthetic-draft'&&req.method==='GET')return reply(JSON.stringify({post}));
    if(req.url==='/api/instagram/publishing-queue'&&req.method==='GET')return reply(JSON.stringify({connected:true,items:[{
      id:'queue',draftId:post.id,title:'Synthetic queued post',type:'Post',account:'Synthetic',scheduledAt:'2035-03-15T10:00:00Z',
      status:cancelled?'cancelled':'scheduled',statusLabel:cancelled?'Cancelled':'Scheduled',tone:'grey',autoPublish:!cancelled,attempts:0,
    }]}));
    unexpected.push({url:req.url,method:req.method});reply('{}',404);
  });
  // A denied local bind/launch is reported once, never retried or replaced with hosted infrastructure.
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,timeout:20000,
    userDataDir:path.join(directory,'profile'),env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:path.join(directory,'home'),TMPDIR:directory},
    args:['--no-sandbox','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  t.after(()=>browser.close());
  async function page(){
    const page=await browser.newPage();await page.setRequestInterception(true);
    page.on('request',req=>{if(req.url().startsWith(origin+'/')||req.url().startsWith('data:')||req.url().startsWith('blob:'))void req.continue();
      else{external.push(req.url());void req.abort('blockedbyclient');}});
    page.on('pageerror',error=>errors.push(error.message));
    await page.exposeFunction('recordCsp',detail=>violations.push(detail));
    await page.evaluateOnNewDocument(()=>document.addEventListener('securitypolicyviolation',e=>window.recordCsp({directive:e.effectiveDirective,blocked:e.blockedURI})));
    await page.goto(origin);await until(()=>page.$('#sign-out'));return page;
  }
  for(const allowed of [false,true])await t.test(`approval cancellation ${allowed?'refreshes queue without reload':'refusal preserves Scheduled'}`,async()=>{
    allowCancel=allowed;cancelled=false;const tab=await page();
    try{
      await until(()=>tab.evaluate(()=>!!document.querySelector('li')?.textContent.includes('Scheduled')));
      await tab.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='Cancel approval').click());
      await until(()=>tab.evaluate(allowed=>document.body.textContent.includes(allowed?'Approval cancelled.':'Synthetic refusal'),allowed));
      await until(()=>tab.evaluate(label=>!!document.querySelector('li')?.textContent.includes(label),allowed?'Cancelled':'Scheduled'));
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
  assert.deepEqual({violations,external,unexpected,errors},{violations:[],external:[],unexpected:[],errors:[]});
});
