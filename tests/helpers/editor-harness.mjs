import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { importApp } from './rendered-surface.mjs';

const schedule = await importApp('lib/voom/editor-schedule.ts');
const timezone = await importApp('lib/voom/timezone.ts');
const postAsset = await importApp('lib/post/asset.ts');
const postCore = await importApp('lib/post/core.ts');
const creditCosts = await importApp('lib/billing/credits.ts');
const tiktokSettings = await importApp('lib/tiktok/post-settings.ts');
const tiktokPublishing = await importApp('lib/tiktok/publishing.ts');
const scheduleGuard = await importApp('lib/voom/schedule-guard.ts');
const editorRules = await importApp('lib/voom/editor/channel-rules.ts');
const changeRequest = await importApp('lib/voom/editor/change-request.ts');
const stateView = await importApp('lib/voom/editor/state-view.ts');

// Run the real component and event handlers with controlled hooks and I/O.
// This deliberately does not claim DOM/browser coverage. Hook state, effect
// dependencies and cleanup persist across renders; every network call is fake.
const planReader = await importApp('lib/voom/plan-attention-read.ts');
const cadence = await importApp('lib/voom/cadence.ts');
const attention = await importApp('lib/voom/attention.ts');
const presentation = await importApp('lib/voom/workflow/presentation.ts');
const automation = await importApp('lib/voom/automation.ts');
const cx = await importApp('lib/voom/cx.ts');
const weeklyNote = await importApp('lib/voom/workflow/weekly-note.ts');
const campaignTypes = await importApp('lib/campaign/types.ts');
const failureText = await importApp('lib/voom/failure-text.ts');
export function editor(file, props, fetch, timeZone = 'Asia/Dubai') {
  const slots = [], effects = [], cleanups = [];
  let cursor = 0, closes = 0, backs = 0;
  const opened = [];
  const events = new EventTarget();
  const same = (a,b) => a && b && a.length === b.length && a.every((v,i) => Object.is(v,b[i]));
  const hooks = {
    useRef(initial) { const i=cursor++; if (!(i in slots)) slots[i]={current:initial}; return slots[i]; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps,deps)) slots[i] = {fn,deps};
      return slots[i].fn;
    },
    useMemo(fn,deps) {
      const i=cursor++;
      if (!slots[i] || !same(slots[i].deps,deps)) slots[i]={value:fn(),deps};
      return slots[i].value;
    },
    useEffect(fn,deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i],deps)) {
        slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); });
      }
    },
  };
  const components = new Map();
  function stub(name) {
    if (!components.has(name)) components.set(name, function Component() {});
    return components.get(name);
  }
  const generic = new Proxy({}, {get: (_,name) => stub(name)});
  const page = {setTimeout,clearTimeout,dispatchEvent:event=>events.dispatchEvent(event),addEventListener:(...args)=>events.addEventListener(...args),removeEventListener:(...args)=>events.removeEventListener(...args),history:{back(){backs++;}},location:{search:""}};
  const compile = (path) => ts.transpileModule(readFileSync(new URL('../../' + path, import.meta.url),'utf8'), {
    fileName: path, compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const exports = {}, unsavedExports = {};
  const source = compile(file);
  vm.runInNewContext(source, {
    exports, require(name) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return jsx;
      // The real "discard unsaved changes?" question, on this harness's hooks.
      if (name.endsWith('/UnsavedChanges')) {
        vm.runInNewContext(compile('components/voom/modals/UnsavedChanges.tsx'), { exports: unsavedExports, window: page,
          require: (id) => (id === 'react' ? hooks : id === 'react/jsx-runtime' ? jsx : generic) });
        return unsavedExports;
      }
      if (name.endsWith('/modal')) return {useModal:()=>({close:()=>closes++,open:node=>opened.push(node)})};
      if (name.endsWith('/store')) return {useVoomState:()=>({timeZone,ownerId:"A"}),useIgConnectedOptional:()=>null};
      if (name.endsWith('/plan-attention-read')) return planReader;
      if (name.endsWith('/cadence')) return cadence;
      if (name.endsWith('/attention')) return attention;
      if (name.endsWith('/workflow/presentation')) return presentation;
      if (name.endsWith('/automation')) return automation;
      if (name.endsWith('/cx')) return cx;
      if (name.endsWith('/workflow/weekly-note')) return weeklyNote;
      if (name.endsWith('/failure-text')) return failureText;
      if (name.endsWith('/campaign/types')) return campaignTypes;
      // Confirmed-state flashes are visual only; the controls stay named stubs.
      if (name.endsWith('/voom/interaction')) return new Proxy({}, {get:(_,key)=>key==='useFlash'?()=>[null,()=>{}]:stub(key)});
      if (name.endsWith('/editor-schedule')) return schedule;
      if (name.endsWith('/timezone')) return timezone;
      if (name.endsWith('/post/asset')) return postAsset;
      if (name.endsWith('/post/core')) return postCore;
      if (name.endsWith('/billing/credits')) return creditCosts;
      if (name.endsWith('/post-settings')) return tiktokSettings;
      if (name.endsWith('/publishing')) return tiktokPublishing;
      if (name.endsWith('/editor/channel-rules')) return editorRules;
      if (name.endsWith('/editor/change-request')) return changeRequest;
      if (name.endsWith('/editor/state-view')) return stateView;
      if (name.endsWith('/schedule-guard')) return {...scheduleGuard,isPastInstant:()=>false};
      return generic;
    }, fetch, Date, Intl, console, AbortController, Event, FormData, File, URL, URLSearchParams, setTimeout, clearTimeout, crypto:{randomUUID:()=>"11111111-1111-4111-8111-111111111111"},
    process:{env:{}}, window: page,
  });
  const Component = exports[file.split("/").at(-1).replace(/\.tsx$/, "")] ?? Object.values(exports).find(value => typeof value === "function");
  let tree;
  function render() { cursor=0; tree=Component(props); while(effects.length) effects.shift()(); return tree; }
  function all(node) {
    if (!arguments.length) node=tree;
    if (Array.isArray(node)) return node.flatMap(n=>all(n));
    if (!node || typeof node !== 'object' || !node.props) return [];
    return [node,...all(node.props.children)];
  }
  function text(node) {
    if (!arguments.length) node=tree;
    if (Array.isArray(node)) return node.map(n=>text(n)).join('');
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    return typeof node === 'object' ? text(node.props?.children) : String(node);
  }
  // Hold and slide controls confirm through onConfirm; the gesture itself has
  // its own browser tests (premium-interactions-browser.test.mjs).
  const CONTROLS = ['Btn','HoldButton','SlideToConfirm'].map(name=>stub(name));
  function button(label) { render(); return all().find(n=>CONTROLS.includes(n.type) && text(n).trim()===label); }
  function field(label) {
    render(); const wrapper=all().find(n=>n.type===stub('Field') && n.props.label===label);
    assert.ok(wrapper,'field '+label); return all(wrapper).find(n=>n.type===stub('Input') || n.type===stub('Textarea') || n.type==='select');
  }
  render();
  return {render,all,text,button,field,opened,
    updateProps(next) { props=next; render(); },
    event(name) { events.dispatchEvent(new Event(name)); render(); },
    change(label,value) {field(label).props.onChange({target:{value}}); render();},
    async click(label) { const b=button(label); assert.ok(b,'button '+label); if(!b.props.disabled) await (b.props.onConfirm??b.props.onClick)(); await new Promise(r=>setTimeout(r,10)); render(); },
    async settle() { await new Promise(r=>setTimeout(r,10)); render(); },
    close() { render(); all().find(n=>n.type===stub('ModalHead')).props.onClose(); },
    unmount() {cleanups.forEach(fn=>fn?.());},
    get closes(){return closes;}, get backs(){return backs;},
  };
}
