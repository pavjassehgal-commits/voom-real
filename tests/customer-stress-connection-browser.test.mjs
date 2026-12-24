/**
 * A customer's connection drops part-way through a request. The REAL Plan and
 * automation controls, in a real browser: no button may wait forever, no raw
 * browser error may be shown, nothing may claim success, and a second try works.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { CONNECTION_LOST, failureText } from "../lib/voom/failure-text.ts";
import { buildClientBundle } from "./helpers/client-bundle.mjs";
import { planMobileDocument, planMobileStart } from "./helpers/plan-mobile-fixture.mjs";
import { documentFrom, measureRenderedPages, withClientBundle } from "./helpers/rendered-surface.mjs";

test("raw browser errors become plain words; Voom's own refusals are kept", () => {
  for (const raw of [new TypeError("Failed to fetch"), new TypeError("Load failed"), new SyntaxError("Unexpected token '<', \"<html>\"... is not valid JSON"),
    new DOMException("The operation was aborted."), new Error("An unexpected response was received from the server.")]) assert.equal(failureText(raw, "x"), CONNECTION_LOST, raw.message);
  assert.equal(failureText(new Error("This post changed in another tab."), "x"), "This post changed in another tab.");
  assert.equal(failureText("nothing useful", "Please retry."), "Please retry.");
});

const modeBundle = buildClientBundle(`
  import { createRoot } from "react-dom/client";
  import { AutomationMode } from "@/components/voom/operating/AutomationMode";
  createRoot(document.getElementById("root")).render(<AutomationMode initial="manual" plan="max" />);
`);

test("changing how MARA works survives a dropped connection and a gateway page", { timeout: 90000 }, async () => {
  const html = withClientBundle(await documentFrom('<div id="root"></div>'), modeBundle);
  const start = `window.__saves=0;window.__answer='offline';
    window.fetch=async()=>{window.__saves++;await new Promise(r=>setTimeout(r,60));
      if(window.__answer==='offline')throw new TypeError('Failed to fetch');
      if(window.__answer==='gateway')return new Response('<html>502</html>',{status:502});
      return new Response(JSON.stringify({mode:'assisted'}),{status:200})};`;
  const evaluate = `(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const until=async(p,l)=>{for(let i=0;i<200;i++){if(p())return;await sleep(20)}throw new Error('Timed out: '+l+' '+document.body.innerText.slice(0,400))};
    const pick=()=>[...document.querySelectorAll('button,input[type=radio]')].find(b=>/assisted/i.test((b.getAttribute('aria-label')||'')+b.textContent+(b.value||'')+(b.closest('label')?.textContent||'')));
    const said=()=>document.querySelector('[role=alert]')?.textContent??'';
    const out={};await until(pick,'control');
    for(let i=0;i<3;i++){pick().click();await sleep(15)}await until(()=>/connection dropped/i.test(said()),'offline message');
    out.offline=[window.__saves,said(),pick().disabled];
    window.__answer='gateway';pick().click();await until(()=>window.__saves===2&&!pick().disabled,'gateway');await sleep(80);out.gateway=[said(),pick().disabled];
    window.__answer='ok';pick().click();await until(()=>window.__saves===3&&!said()&&!pick().disabled,'retry');out.retried=pick().disabled;
    out.overflow=document.documentElement.scrollWidth>innerWidth;return out;})()`;
  const pages = await measureRenderedPages([320, 390, 1280].map((width) => ({ name: `mode-${width}`, html, width, height: 844, mobile: width < 700, onDocumentStart: start, evaluate })));
  for (const { name, evaluate: out, evaluateError } of pages) {
    assert.equal(evaluateError, null, `${name}: ${evaluateError}`);
    assert.equal(out.offline[0], 1, `${name}: three quick presses make one request`);
    assert.ok(out.offline[1].includes(CONNECTION_LOST), name); assert.equal(out.offline[2], false, `${name}: the control is usable again`);
    assert.ok(out.gateway[0].includes(CONNECTION_LOST), name); assert.equal(out.gateway[1], false, name);
    assert.equal(out.retried, false, name); assert.equal(out.overflow, false, name);
  }
});

test("approving: a lost answer never claims success, and a confirmed approval survives a failed redraw", { timeout: 120000 }, async () => {
  const stub = `const act=async()=>{window.__acts=(window.__acts||0)+1;await new Promise(r=>setTimeout(r,80));
      if(window.__drop)throw new TypeError('Failed to fetch');window.__planDown=true;return {ok:true,message:'Approved. It will post at the planned time.'}};
    export const approvePlanItem=act,cancelPlanItemSchedule=act,choosePlanItemProduction=act,postPlanItemNow=act,producePlanItemMedia=act,reschedulePlanItem=act;`;
  const html = await planMobileDocument({ "@/lib/voom/workflow/actions-server": stub });
  const start = `${planMobileStart()}
    window.__drop=true;const inner=window.fetch;window.fetch=async(input,init)=>{const url=String(typeof input==='string'?input:input.url);
      if(window.__planDown&&/\\/api\\/plan$/.test(url))throw new TypeError('Failed to fetch');return inner(input,init)};`;
  const evaluate = `(async()=>{const item=window.__snapshot.items.find(i=>i.status==='needs_approval'||i.status==='waiting_approval')??window.__snapshot.items.find(i=>i.hasMedia&&!i.approvalGranted&&i.status!=='published');
    const dialog=await __openPost((item.concept||item.caption).slice(0,12));
    const find=()=>[...document.querySelectorAll('[role="dialog"] button')].find(b=>/^approve/i.test(b.textContent.trim()));
    const text=()=>__dialog().innerText;const out={};
    await __wait(find,'no approve button '+text().slice(0,500));for(let i=0;i<3;i++){find()?.click();await new Promise(r=>setTimeout(r,15))}
    await __wait(()=>/connection dropped/i.test(text()),'no offline message '+text().slice(0,500));
    out.lost=[window.__acts,/It will post at/.test(text()),find().disabled];
    window.__drop=false;find().click();await __wait(()=>/It will post at the planned time/.test(text()),'no confirmation '+text().slice(0,500));
    await new Promise(r=>setTimeout(r,300));out.confirmed=[window.__acts,/connection dropped/i.test(text()),/It will post at/.test(text())];return out;})()`;
  const pages = await measureRenderedPages([{ name: "phone", html, width: 390, height: 844, mobile: true, onDocumentStart: start, evaluate },
    { name: "small", html, width: 320, height: 640, mobile: true, onDocumentStart: start, evaluate }]);
  for (const { name, evaluate: out, evaluateError } of pages) {
    assert.equal(evaluateError, null, `${name}: ${evaluateError}`);
    assert.deepEqual(out.lost, [1, false, false], `${name}: one request, no false success, usable again`);
    assert.deepEqual(out.confirmed, [2, false, true], `${name}: the approval message stays`);
  }
});
