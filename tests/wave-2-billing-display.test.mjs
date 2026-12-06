import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {readFile} from 'node:fs/promises';
import {importApp,renderToStaticMarkup} from './helpers/rendered-surface.mjs';

const {BillingModes}=await importApp('components/voom/settings/BillingModes.tsx');
const {PLAN_CONFIGS}=await importApp('lib/billing/plans.ts');
const render=(plan,summary)=>renderToStaticMarkup(createElement(BillingModes,{plan,summary}));
const modes=html=>html.match(/Modes: ([^<]+)/)?.[1];

test('eligible Free displays Assisted with the finite image gift and all other Free limits',()=>{
  const html=render('free',{plan:'free',starterEligible:true});
  assert.equal(modes(html),'Manual, Assisted');
  assert.match(html,/drafts for your approval/);
  assert.match(html,/one-time starter credits cover up to three images in total, requested by you/);
  assert.match(html,/No monthly credits, AI video, automatic paid media or Autopilot/);
});

test('legacy Free and missing, unavailable or mismatched eligibility keep Manual only',()=>{
  for(const summary of [null,{plan:'free'}, {plan:'free',starterEligible:false},
    {plan:'pro',starterEligible:true},{plan:'free',starterEligible:'true'}]){
    const html=render('free',summary);
    assert.equal(modes(html),'Manual');
    assert.doesNotMatch(html,/Assisted|one-time/);
  }
});

test('using up the image gift does not remove the eligible account’s Assisted description',()=>{
  assert.equal(modes(render('free',{plan:'free',starterEligible:true,starterRemaining:0})),'Manual, Assisted');
});

test('paid mode descriptions are unchanged regardless of starter receipt',()=>{
  for(const [plan,expected] of [['pro','Manual, Assisted'],['max','Manual, Assisted, Autopilot']]){
    for(const summary of [null,{plan,starterEligible:false},{plan,starterEligible:true}]){
      const html=render(plan,summary);
      assert.equal(modes(html),expected);
      assert.doesNotMatch(html,/No monthly credits|three images|one-time/);
    }
  }
  assert.deepEqual(PLAN_CONFIGS.free.allowedModes,['manual']);
  assert.equal(PLAN_CONFIGS.free.monthlyCredits,0);
  assert.equal(PLAN_CONFIGS.free.allowsAutopilot,false);
});

test('actual Billing panel passes its existing summary into the tested display',async()=>{
  const page=await readFile(new URL('../app/app/(shell)/settings/page.tsx',import.meta.url),'utf8');
  assert.match(page,/<BillingModes plan=\{plan\} summary=\{creditSummary\} \/>/);
});


test('admin gifts display explicit media without granting modes or contradicting starter limits',()=>{
 for(const eligible of [false,true]){
  const html=render('free',{plan:'free',starterEligible:eligible,adminCreditEligible:true});
  assert.equal(modes(html),eligible?'Manual, Assisted':'Manual');
  assert.match(html,/Admin-gifted credits can separately fund images and videos/);
  assert.doesNotMatch(html,/No monthly credits, AI video/);
 }
});
