// Real Calendar page and nested views, controlled hooks/network; no hosted I/O.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { importApp } from './helpers/rendered-surface.mjs';
const real = {};
for (const name of ['calendar-events', 'cx', 'workflow/presentation', 'workflow/state', 'schedule-guard', 'editor/channel-rules', 'editor/change-request']) {
  real['/voom/' + name] = await importApp('lib/voom/' + name + '.ts');
}
for (const name of ['voom/timezone', 'post/core', 'media/ingestion-error']) real['/' + name] = await importApp('lib/' + name + '.ts');
real['/voom/schedule-guard'] = { ...real['/voom/schedule-guard'], currentScheduleDate: () => '2035-03-10' };
const transpile = (file) => ts.transpileModule(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), {
  fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function mount(file, initialProps, fetch, sharedWindow) {
  const win = sharedWindow ?? Object.assign(new EventTarget(), { setTimeout, clearTimeout, changes: 0 });
  win.addEventListener('voom:data-changed', () => { win.changes++; });
  const context = vm.createContext({ window: win, document: { visibilityState: 'visible' }, process: { env: {} }, fetch, FormData, Date, Intl, console, Event, Promise, queueMicrotask, setTimeout, clearTimeout, URL });
  const cache = new Map();
  const slots = [], cleanups = [];
  let effects = [], cursor = 0, props = initialProps;
  const opened = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: fn(), deps }; return slots[i].value; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  const stubs = new Map();
  const stub = (name) => { if (!stubs.has(name)) stubs.set(name, function Stub() {}); return stubs.get(name); };
  const generic = new Proxy({}, { get: (_, name) => (name === '__esModule' ? false : stub(name)) });
  const requireImpl = (name) => {
    if (name === 'react') return hooks;
    if (name === 'next/link') return { __esModule: true, default: ({ children }) => children };
    if (name === 'next/navigation') return { useRouter: () => ({ push() {} }) };
    if (name === 'react/jsx-runtime') return jsx;
    if (name.endsWith('/data-changed')) return load('lib/voom/data-changed.ts');
    if (name.endsWith('/post/upload-client')) return load('lib/post/upload-client.ts');
    if (name === './asset.ts') return { POST_ASSET_MAX_BYTES: 20 * 1024 * 1024 };
    if (name.endsWith('/voom/modal')) return { useModal: () => ({ open: (node) => opened.push(node), close() {} }) };
    if (name.endsWith('/voom/store')) return { useVoomState: () => ({ timeZone: 'Asia/Dubai', ownerId: 'A' }), useVoom: () => ({ timeZone: 'Asia/Dubai' }), useIgConnectedOptional: () => null };
    // The real error note, so an announced error is really announced.
    if (name.endsWith('/interaction/ErrorNote')) return load('components/voom/interaction/ErrorNote.tsx');
    if (name.endsWith('/useReveal')) return { useReveal: () => ({ current: null }) };
    if (name.endsWith('/voom/interaction')) return new Proxy({}, { get: (_, key) => (key === 'useFlash' ? () => [null, () => {}] : key === 'useReveal' ? () => ({ current: null })
      : key === 'ErrorNote' ? load('components/voom/interaction/ErrorNote.tsx').ErrorNote : key === '__esModule' ? false : stub(key)) });
    for (const [suffix, module] of Object.entries(real)) if (name.endsWith(suffix)) return module;
    return generic;
  };
  function load(path) {
    if (cache.has(path)) return cache.get(path);
    const exports = {}; cache.set(path, exports);
    vm.runInContext(`(function(exports, require){${transpile(path)}\n})`, context)(exports, requireImpl);
    return exports;
  }
  const Component = Object.values(load(file)).find((value) => typeof value === 'function' && /^[A-Z]/.test(value.name));
  let tree;
  const render = () => {
    // Re-render until state set during render settles (React's own behaviour for render-phase updates).
    for (let pass = 0; pass < 5; pass++) {
      const before = JSON.stringify(slots.map((slot) => (typeof slot === 'object' && slot && 'fn' in slot ? 'fn' : slot)), (k, v) => (typeof v === 'function' ? 'fn' : v));
      cursor = 0; tree = Component(props);
      const after = JSON.stringify(slots.map((slot) => (typeof slot === 'object' && slot && 'fn' in slot ? 'fn' : slot)), (k, v) => (typeof v === 'function' ? 'fn' : v));
      if (before === after) break;
    }
    const run = effects; effects = []; run.forEach((fn) => fn());
    return tree;
  };
  const all = (...args) => {
    const node = args.length ? args[0] : tree;
    if (Array.isArray(node)) return node.flatMap((n) => all(n));
    if (!node || typeof node !== 'object' || !node.props) return [];
    // Walk children and any element-valued prop (e.g. PageHeader `actions`).
    const nested = Object.entries(node.props).filter(([key, value]) => key === 'children' || (value && typeof value === 'object' && ('props' in value || Array.isArray(value))));
    return [node, ...nested.flatMap(([, value]) => all(value))];
  };
  render();
  return {
    win, opened, render, all, helper: () => load('lib/voom/data-changed.ts'),
    setProps(next) { props = { ...props, ...next }; render(); },
    async settle(ms = 10) { await new Promise((r) => setTimeout(r, ms)); render(); },
    unmount() { cleanups.forEach((fn) => fn?.()); },
  };
}

const PAGE = 'app/app/(shell)/calendar/page.tsx';
const MARCH = { from: '2035-03-01', until: '2035-04-01' };
const APRIL = { from: '2035-04-01', until: '2035-05-01' };
const WEEK = { from: '2035-03-12', until: '2035-03-19' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function payload(window, label = 'March item', date = '2035-03-15') {
  return { window, snapshot: { today: '2035-03-10', timeZone: 'Asia/Dubai', planDraftIds: [], items: [{
    draftId: label, concept: label, channel: 'instagram', contentTypeLabel: 'Instagram Post', status: 'needs_approval',
    statusLabel: 'Needs approval', localDate: date, localTime: '2:00 PM', dayLabel: 'Friday', publishAt: date + 'T10:00:00Z',
  }] } };
}
const html = (ui) => renderToStaticMarkup(ui.render());
const click = (ui, label) => {
  const button = ui.all().find((n) => n.type === 'button' && (n.props['aria-label'] === label || n.props.children === label));
  assert.ok(button, label);button.props.onClick();ui.render();
};
const deferred = () => { let resolve, reject;const promise = new Promise((a,b) => { resolve=a;reject=b; });return { promise, resolve, reject }; };
async function fixture(t) {
  const calls = [], pending = [];
  const ui = mount(PAGE, {}, (url, opts) => { calls.push({ url, opts });const d = deferred();pending.push(d);return d.promise; });
  t.after(() => ui.unmount());await ui.settle();
  // The server owns today's date, so the first read never guesses a month.
  assert.equal(calls[0].url, '/api/voom/workflow?view=calendar');
  pending[0].resolve(json(payload(MARCH)));await ui.settle();assert.match(html(ui), /March item/);
  return { ui, calls, pending };
}
const unavailable = (ui) => {
  const output = html(ui);
  assert.doesNotMatch(output, /March item|April item|[0-9]+ items? ·|No content planned|Nothing else this week/);
  return output;
};
for (const period of ['month','week']) test(`failed ${period} hides old entries and counts; retry is bounded and restores data`, async (t) => {
  const { ui, calls, pending } = await fixture(t);
  if (period === 'week') { click(ui, 'Week');await ui.settle();pending[1].resolve(json(payload({ from:'2035-03-05',until:'2035-03-12' })));await ui.settle(); }
  click(ui, period === 'month' ? 'Next month' : 'Next week');
  assert.match(unavailable(ui), /Loading your real schedule/);await ui.settle();
  const attempt = pending.at(-1), index = pending.length - 1;
  assert.match(unavailable(ui), /Loading this period/);
  attempt.resolve(json({ error:'Service unavailable' }, 503));await ui.settle();
  assert.match(unavailable(ui), /role="alert"/);assert.match(html(ui), /Retry/);assert.doesNotMatch(html(ui), /Loading this period/);
  click(ui,'Retry');await ui.settle();assert.match(unavailable(ui), /Loading this period/);
  assert.equal(calls[index].url, calls.at(-1).url);
  pending.at(-1).resolve(json(payload(period === 'month' ? APRIL : WEEK, 'April item', period === 'month' ? '2035-04-15' : '2035-03-15')));
  await ui.settle();assert.match(html(ui), /April item/);assert.doesNotMatch(html(ui), /role="alert"|March item/);
  if(period === 'month') assert.match(html(ui), /1 item ·/);
  assert.ok(calls.every(({opts}) => opts.cache === 'no-store' && !opts.method));
  assert.ok(calls.slice(1).every(({url}) => /&from=\d{4}-\d{2}-\d{2}&until=\d{4}-\d{2}-\d{2}$/.test(url)), 'every later read names its period');
});
for (const late of ['success','error','network failure']) test(`late ${late} cannot replace a newer selected month's data`, async (t) => {
  const { ui, pending } = await fixture(t);click(ui,'Next month');await ui.settle();const april = pending.at(-1);
  click(ui,'Next month');await ui.settle();pending.at(-1).resolve(json(payload({from:'2035-05-01',until:'2035-06-01'},'May item','2035-05-15')));
  await ui.settle();assert.match(html(ui), /May item/);
  if(late === 'network failure') april.reject(Error('offline'));
  else april.resolve(late === 'error' ? json({},503) : json(payload(APRIL,'April item','2035-04-15')));
  await ui.settle();assert.match(html(ui), /May item/);assert.doesNotMatch(html(ui), /April item|role="alert"/);
});
test('returning to a loaded period invalidates its intervening request', async (t) => {
  const { ui, pending } = await fixture(t);click(ui,'Next month');await ui.settle();const april = pending.at(-1);
  click(ui,'Previous month');await ui.settle();pending.at(-1).resolve(json(payload(MARCH)));await ui.settle();
  april.resolve(json(payload(APRIL,'April item','2035-04-15')));await ui.settle();assert.match(html(ui), /March item/);assert.doesNotMatch(html(ui), /April item|role="alert"/);
});
for (const response of ['network failure','invalid JSON','wrong window','missing window']) test(`${response} fails safely and retry recovers`, async (t) => {
  const {ui,pending}=await fixture(t);click(ui,'Next month');await ui.settle();
  if(response==='network failure')pending.at(-1).reject(Error('offline'));
  else if(response==='invalid JSON')pending.at(-1).resolve(new Response('<html>Oops</html>',{status:502}));
  else {const body=payload(MARCH);if(response==='missing window')delete body.window;pending.at(-1).resolve(json(body));}
  await ui.settle();assert.match(unavailable(ui),/role="alert"/);assert.doesNotMatch(html(ui), /Oops|offline/);
  click(ui,'Retry');await ui.settle();pending.at(-1).resolve(json(payload(APRIL,'April item','2035-04-15')));await ui.settle();assert.match(html(ui),/April item/);
});
test('same-period refresh failure hides entries and zero-count claims until retry', async (t) => {
  const {ui,pending}=await fixture(t);ui.win.dispatchEvent(new Event('voom:data-changed'));ui.render();assert.match(unavailable(ui), /Loading this period/);
  pending.at(-1).resolve(json({},503));await ui.settle();assert.match(unavailable(ui),/role="alert"/);
  click(ui,'Retry');await ui.settle();const body=payload(MARCH);body.snapshot.items=[];pending.at(-1).resolve(json(body));await ui.settle();assert.match(html(ui),/0 items ·/);
});

test('late week data cannot replace the newer selected week', async (t) => {
  const {ui,pending}=await fixture(t);click(ui,'Week');await ui.settle();const older=pending.at(-1);
  click(ui,'Next week');await ui.settle();pending.at(-1).resolve(json(payload(WEEK,'Newer week item','2035-03-15')));await ui.settle();
  older.resolve(json(payload({from:'2035-03-05',until:'2035-03-12'},'Older week item','2035-03-10')));await ui.settle();
  assert.match(html(ui),/Newer week item/);assert.doesNotMatch(html(ui),/Older week item|role="alert"/);
});
test('a late response is ignored before the newer period request has started', async (t) => {
  const {ui,pending}=await fixture(t);click(ui,'Next month');await ui.settle();const april=pending.at(-1);
  click(ui,'Next month');april.resolve(json(payload(APRIL,'April item','2035-04-15')));
  await Promise.resolve();await Promise.resolve();assert.match(unavailable(ui),/Loading your real schedule/);
  await ui.settle();pending.at(-1).resolve(json(payload({from:'2035-05-01',until:'2035-06-01'},'May item','2035-05-15')));await ui.settle();assert.match(html(ui),/May item/);
});
test('initial load failure has an explicit retry without an empty-calendar claim', async (t) => {
  const pending=[];const ui=mount(PAGE,{},()=>{const d=deferred();pending.push(d);return d.promise;});t.after(()=>ui.unmount());
  await ui.settle();pending[0].resolve(json({},503));await ui.settle();assert.match(unavailable(ui),/role="alert"/);
  click(ui,'Retry');await ui.settle();pending.at(-1).resolve(json(payload(MARCH)));await ui.settle();assert.match(html(ui),/March item/);
});

test('a failed first load stops saying it is loading, and moving to another month still works', async (t) => {
  const pending=[];const ui=mount(PAGE,{},()=>{const d=deferred();pending.push(d);return d.promise;});t.after(()=>ui.unmount());
  await ui.settle();assert.match(html(ui),/Loading this period/);assert.doesNotMatch(html(ui),/role="alert"/);
  pending[0].reject(Error('offline'));await ui.settle();
  assert.match(unavailable(ui),/role="alert"/);assert.doesNotMatch(html(ui),/Loading|offline/);
  click(ui,'Next month');await ui.settle();assert.doesNotMatch(html(ui),/role="alert"/);
  pending.at(-1).resolve(json(payload(APRIL,'April item','2035-04-15')));await ui.settle();assert.match(html(ui),/April item/);
});

for (const succeeds of [true, false]) test(`approval cancellation refreshes Calendar and queue only on success=${succeeds}`, async (t) => {
  const calls = [];
  let cancelled = false;
  const fetcher = async (url, opts) => {
    calls.push({url, opts});
    if (url.startsWith('/api/voom/workflow')) return json(payload(MARCH));
    if (url === '/api/instagram/publishing-queue') return json({ connected: true, items: [{
      id:'queue', draftId:'draft', title:'Synthetic queued post', type:'Post', account:'Synthetic',
      scheduledAt:'2035-03-15T10:00:00Z', status:cancelled?'cancelled':'scheduled',
      statusLabel:cancelled?'Cancelled':'Scheduled', tone:'grey', autoPublish:!cancelled, attempts:0,
    }] });
    assert.equal(url, '/api/posts/draft');
    if (opts?.method) {
      assert.equal(opts.method,'PATCH');assert.deepEqual(JSON.parse(opts.body),{action:'cancel'});
      if (!succeeds) return json({error:'Synthetic refusal'},409);
      cancelled = true;
    }
    return json({post:{id:'draft',kind:'instagram_post',typeLabel:'Post',concept:'Synthetic post',
      caption:'Approved caption',cta:'',hashtags:[],format:'1:1',origin:'own_asset',
      scheduledAt:null,internalState:cancelled?'draft':'approved',contentVersion:1,visual:null}});
  };
  const calendar = mount(PAGE, {}, fetcher);
  const queue = mount('components/voom/PublishingQueue.tsx', {}, fetcher, calendar.win);
  const editor = mount('components/voom/modals/PostEditorModal.tsx', {postId:'draft',onChanged:()=>{}}, fetcher, calendar.win);
  t.after(()=>{calendar.unmount();queue.unmount();editor.unmount();});
  await calendar.settle();await queue.settle();await editor.settle();
  assert.ok(queue.all().some(n=>typeof n.type==='function' && n.props.children==='Scheduled'));
  const beforeQueue=calls.filter(c=>c.url==='/api/instagram/publishing-queue').length;
  const beforeCalendar=calls.filter(c=>c.url.startsWith('/api/voom/workflow')).length;
  const cancel=editor.all().find(n=>n.props.children==='Cancel approval');assert.ok(cancel);
  cancel.props.onClick();await editor.settle();await queue.settle();await calendar.settle();
  assert.equal(calls.filter(c=>c.url==='/api/instagram/publishing-queue').length,beforeQueue+Number(succeeds));
  assert.equal(calls.filter(c=>c.url.startsWith('/api/voom/workflow')).length,beforeCalendar+Number(succeeds));
  if(succeeds) assert.ok(queue.all().some(n=>n.props.children==='Cancelled'));
  else assert.ok(queue.all().some(n=>typeof n.type==='function' && n.props.children==='Scheduled'));
});


const EDITOR = 'components/voom/modals/PostEditorModal.tsx';
const editorPost = () => ({id:'draft',contentVersion:7,status:'draft',internalState:'draft',internalStateLabel:'Draft',
  kind:'instagram_post',typeLabel:'Post',origin:'own_asset',originLabel:'My own asset',concept:'Saved title',caption:'Saved caption',
  cta:'Saved CTA',hashtags:['saved'],mediaBrief:'Saved brief',format:'1:1',scheduledAt:null,visualReady:true,
  visual:{displayName:'synthetic.png',mimeType:'image/png',byteSize:5,format:'1:1',previewUrl:null}});
const fieldNode = (ui,label) => {
  const field=ui.all().find(n=>n.props.label===label);assert.ok(field,label);
  const input=ui.all(field).find(n=>typeof n.props.onChange==='function');assert.ok(input,label);return input;
};
function typeField(ui,label,value){fieldNode(ui,label).props.onChange({target:{value}});ui.render();}
const editorButton = (ui,label) => {
  const text=n=>Array.isArray(n)?n.map(text).join(''):typeof n==='string'?n:n?.props?text(n.props.children):'';
  const button=ui.all().find(n=>(n.props.onClick||n.props.onConfirm)&&text(n.props.children).trim()===label);assert.ok(button,label);return button;
};
async function editorFixture(t,post=editorPost()){
  const calls=[],pending=[],versionReads=[];
  const ui=mount(EDITOR,{postId:'draft'},async(url,opts)=>{
    // Wave 2.3 version strip: a read-only GET, tracked apart from the mutation/request counts below.
    if(url==='/api/posts/draft/versions'){assert.equal(opts?.method,undefined,'version strip never mutates');versionReads.push(url);return json({versions:[]});}
    calls.push({url,opts});
    if(!opts?.method)return json({post});
    const d=deferred();pending.push(d);return d.promise;
  });
  t.after(()=>ui.unmount());await ui.settle();return {ui,calls,pending};
}
function uploadImage(ui){
  const input=ui.all().find(n=>n.type==='input'&&n.props.type==='file');assert.ok(input);
  input.props.onChange({target:{files:[new File(['synthetic'],'synthetic.png',{type:'image/png'})],value:'synthetic'}});ui.render();
}
for(const action of ['upload','remove'])for(const outcome of ['success','refusal','network failure'])
 test(`Instagram ${action} ${outcome} preserves unsaved fields including typing during the request`,async t=>{
  const {ui,calls,pending}=await editorFixture(t);
  const values={'Title / concept':'Typed title',Caption:'Typed caption','Call to action':'Typed CTA',Hashtags:'typed fresh',
    'What should MARA create?':'Typed brief','Schedule date':'2035-12-20',Time:'14:30'};
  for(const [label,value]of Object.entries(values))typeField(ui,label,value);
  if(action==='upload')uploadImage(ui);
  else{editorButton(ui,'Remove visual').props.onClick();ui.render();editorButton(ui,'Yes, remove it').props.onConfirm();ui.render();}
  assert.equal(calls.at(-1).url,'/api/posts/draft/asset');
  assert.equal(calls.at(-1).opts.method,action==='upload'?'POST':'DELETE');
  if(action==='upload')assert.deepEqual([...calls.at(-1).opts.body.keys()],['file','origin'],'unsaved text is not silently uploaded');
  for(const label of Object.keys(values)){
    values[label]=label==='Schedule date'?'2035-12-21':label==='Time'?'15:45':values[label]+' during media request';
    typeField(ui,label,values[label]);
  }
  const next={...editorPost(),contentVersion:8,visual:action==='remove'?null:editorPost().visual,visualReady:action!=='remove'};
  if(outcome==='network failure')pending[0].reject(Error('Synthetic offline'));
  else pending[0].resolve(outcome==='refusal'?json({error:'Synthetic refusal'},409):json({post:next}));
  await ui.settle();
  for(const[label,value]of Object.entries(values))assert.equal(fieldNode(ui,label).props.value,value,label);
  // Wave 2.3 "Approve saves first": a dirty editor says so on the primary action
  // (exercised in wave2-3-unified-editor.test.mjs); nothing was sent implicitly.
  assert.ok(editorButton(ui,'Save and approve'),'dirty editor names the save');
  assert.ok(!ui.all().some(n=>n.props.onClick&&n.props.children==='Approve'),'plain Approve is never shown over unsaved text');
  if(outcome!=='success'){
    uploadImage(ui);pending.at(-1).resolve(json({post:{...editorPost(),contentVersion:8}}));await ui.settle();
    for(const[label,value]of Object.entries(values))assert.equal(fieldNode(ui,label).props.value,value,'retry: '+label);
  }
  // Explicit Save persists the retained text and business-timezone schedule; then review gates approval.
  editorButton(ui,'Save Draft').props.onClick();await ui.settle();
  const save=JSON.parse(calls.at(-1).opts.body);
  assert.equal(save.caption,values.Caption);assert.equal(save.concept,values['Title / concept']);assert.equal(save.scheduledAt,'2035-12-21T11:45:00.000Z');
  const saved={...next,concept:save.concept,caption:save.caption,cta:save.cta,hashtags:save.hashtags,mediaBrief:save.brief,scheduledAt:save.scheduledAt,contentVersion:9};
  pending.at(-1).resolve(json({post:saved}));await ui.settle();editorButton(ui,'Approve').props.onClick();await ui.settle();
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),{action:'approve',contentVersion:9});
  pending.at(-1).resolve(json({error:'Draft changed',post:{...saved,contentVersion:10}},409));await ui.settle();
  assert.equal(calls.filter(c=>c.opts?.method==='PATCH'&&JSON.parse(c.opts.body).action==='approve').length,1,'stale approval is never retried implicitly');
 });
for(const initial of [false,true])test(`cancelled Instagram post is labelled truthfully and cannot be approved; reopened=${initial}`,async t=>{
 const rejected={...editorPost(),status:'rejected',internalState:'draft',internalStateLabel:'Draft'};
 const {ui,calls,pending}=await editorFixture(t,initial?rejected:{...editorPost(),status:'approved',internalState:'approved'});
 if(!initial){editorButton(ui,'Cancel approval').props.onClick();pending[0].resolve(json({post:rejected}));await ui.settle();}
 assert.ok(ui.all().some(n=>n.props.children==='Approval cancelled'));
 assert.equal(editorButton(ui,'Approve').props.disabled,true);
 assert.ok(ui.all().some(n=>typeof n.props.children==='string'&&n.props.children.includes('cannot be approved again')));
 const before=calls.length;editorButton(ui,'Approve').props.onClick();await ui.settle();assert.equal(calls.length,before);
 editorButton(ui,'Save changes').props.onClick();await ui.settle();pending.at(-1).resolve(json({post:rejected,message:'Saved as a draft. Approve it when ready.'}));await ui.settle();
 assert.ok(ui.all().some(n=>n.props.role==='status'&&JSON.stringify(n.props.children).includes('Approval remains cancelled.')));
 assert.equal(editorButton(ui,'Approve').props.disabled,true,'editing cannot restore rejected approval');
});


test('media upload takes current saved version authority; it never approves automatically',async t=>{
 const {ui,calls,pending}=await editorFixture(t);uploadImage(ui);pending[0].resolve(json({post:{...editorPost(),contentVersion:8}}));await ui.settle();
 assert.equal(calls.length,2);editorButton(ui,'Approve').props.onClick();await ui.settle();
 assert.deepEqual(JSON.parse(calls.at(-1).opts.body),{action:'approve',contentVersion:8});
 pending.at(-1).resolve(json({error:'Version changed'},409));await ui.settle();assert.equal(calls.length,3);
});
