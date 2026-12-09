// Wave 2.3 slice 2 — "go back to a version", one editor entry point for every
// channel, LinkedIn in the shared editor and the Plan's "Change picture".
// Every network call and database is fake; no provider, credit, storage
// deletion or publishing side effect is possible from these tests.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { importApp } from './helpers/rendered-surface.mjs';
import { editor } from './helpers/editor-harness.mjs';

const rules = await importApp('lib/voom/editor/channel-rules.ts');
const versions = await importApp('lib/post/versions.ts');
const nextActions = await importApp('lib/voom/workflow/next-actions.ts');
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const G_OLD = '22222222-2222-4222-8222-222222222222';
const G_NEW = '33333333-3333-4333-8333-333333333333';
const gen = (id, path, at, extra = {}) => ({ id, storage_path: path, mime_type: 'image/png', byte_size: 1234, status: 'completed', media_type: 'image', created_at: at, completed_at: at, ...extra });

// ---------------------------------------------------------------- restore (server, fake db)
function restoreDb({ draft = { id: 'd1', kind: 'instagram_post', status: 'draft', content_version: 5 }, queue = null, generations, asset = { storage_path: `${OWNER}/new.png`, mime_type: 'image/png', status: 'uploaded', origin: 'mara', updated_at: null }, fail = null, writeError = null } = {}) {
  const all = generations ?? [gen(G_OLD, `${OWNER}/old.png`, '2026-12-01T00:00:00Z'), gen(G_NEW, `${OWNER}/new.png`, '2026-12-02T00:00:00Z')];
  const log = [];
  const writes = [];
  const deletes = [];
  const scoped = (q) => q.filters.find(([c]) => c === 'owner_user_id')?.[1] === OWNER;
  const pick = (q) => {
    const byId = q.filters.find(([c]) => c === 'id')?.[1];
    if (q.table === 'mara_drafts') return draft;
    if (q.table === 'instagram_publish_queue') return queue;
    if (q.table === 'post_draft_assets') return asset;
    if (q.table === 'mara_media_generations') return all.find((g) => g.id === byId) ?? null;
    throw new Error(`unexpected table ${q.table}`);
  };
  const from = (table) => {
    const q = { table, filters: [], columns: '' };
    const api = {
      select(columns) { q.columns = columns; return api; },
      eq(column, value) { q.filters.push([column, value]); return api; },
      order() { return api; },
      limit(n) { q.limit = n; return api; },
      delete() { deletes.push(table); return api; },
      async upsert(row, options) { writes.push({ table, row, options }); return { error: writeError }; },
      async maybeSingle() {
        log.push(q);
        if (fail === table) return { data: null, error: { message: 'boom' } };
        return { data: scoped(q) ? pick(q) : null, error: null };
      },
      then(resolve) {
        log.push(q);
        if (fail === table) return resolve({ data: null, error: { message: 'boom' } });
        return resolve({ data: scoped(q) && table === 'mara_media_generations' ? all : [], error: null });
      },
    };
    return api;
  };
  const removed = [];
  return {
    log, writes, deletes, removed, from, rpc: async () => { throw new Error('no rpc expected'); },
    storage: { from: () => ({
      async createSignedUrls(paths) { return { data: paths.map((path) => ({ path, signedUrl: `https://signed.example/${path}`, error: null })), error: null }; },
      async remove(paths) { removed.push(...paths); return { data: null, error: null }; },
    }) },
  };
}
const syncTo = (contentVersion, calls = []) => async (...args) => { calls.push(args); return { id: 'd1', contentVersion, status: 'draft' }; };
const restore = (db, extra = {}, sync = syncTo(6)) => versions.restorePictureVersion(db, OWNER, 'd1', { versionId: G_OLD, expectedContentVersion: 5, ...extra }, { sync });

test('restore re-points the post at the chosen completed version and verifies a new content version', async () => {
  const db = restoreDb();
  const calls = [];
  const result = await restore(db, {}, syncTo(6, calls));
  assert.equal(result.ok, true);
  assert.equal(result.label, 'v1');
  assert.equal(result.approvalWithdrawn, false);
  assert.equal(result.post.contentVersion, 6);
  assert.equal(db.writes.length, 1);
  const [write] = db.writes;
  assert.equal(write.table, 'post_draft_assets');
  assert.equal(write.options.onConflict, 'owner_user_id,draft_id');
  assert.equal(write.row.owner_user_id, OWNER);
  assert.equal(write.row.draft_id, 'd1');
  assert.equal(write.row.storage_path, `${OWNER}/old.png`);
  assert.equal(write.row.origin, 'uploaded_asset', 'same 0021-legal origin MARA ingestion writes');
  assert.equal(write.row.status, 'uploaded');
  assert.deepEqual(calls.map((args) => args.slice(1)), [[OWNER, 'd1']], 'calendar/queue sync runs for this owner and draft');
  assert.deepEqual(db.removed, [], 'the previous picture object is never deleted');
  assert.deepEqual(db.deletes, []);
});

test('every restore read is owner-scoped and selects no prompt, provider or cost data', async () => {
  const db = restoreDb();
  await restore(db);
  assert.ok(db.log.length >= 4);
  for (const q of db.log) {
    assert.ok(q.filters.some(([c, v]) => c === 'owner_user_id' && v === OWNER), `${q.table} owner-scoped`);
    assert.doesNotMatch(q.columns, /prompt|provider|cost|idempotency/, q.table);
  }
});

test("restoring an approved post reports that approval was withdrawn (the 0059 trigger revokes it)", async () => {
  const result = await restore(restoreDb({ draft: { id: 'd1', kind: 'instagram_post', status: 'approved', content_version: 5 } }));
  assert.equal(result.ok, true);
  assert.equal(result.approvalWithdrawn, true);
});

test("another account's draft reads as not found and writes nothing", async () => {
  const db = restoreDb();
  const result = await versions.restorePictureVersion(db, OTHER, 'd1', { versionId: G_OLD, expectedContentVersion: 5 }, { sync: syncTo(6) });
  assert.deepEqual(result, { ok: false, reason: 'not_found' });
  assert.deepEqual(db.writes, []);
});

test('restore refuses stale versions, non-Instagram drafts and posts that are publishing or published', async () => {
  const cases = [
    [{}, { expectedContentVersion: 4 }, 'stale'],
    [{ draft: { id: 'd1', kind: 'reel', status: 'draft', content_version: 5 } }, {}, 'unsupported'],
    [{ draft: { id: 'd1', kind: 'tiktok_video', status: 'draft', content_version: 5 } }, {}, 'unsupported'],
    [{ queue: { status: 'publishing', container_id: null } }, {}, 'in_flight'],
    [{ queue: { status: 'published', container_id: null } }, {}, 'in_flight'],
    [{ queue: { status: 'scheduled', container_id: 'c-1' } }, {}, 'in_flight'],
  ];
  for (const [state, input, reason] of cases) {
    const db = restoreDb(state);
    assert.deepEqual(await restore(db, input), { ok: false, reason }, reason);
    assert.deepEqual(db.writes, [], `${reason} writes nothing`);
  }
});

test('an unclaimed scheduled job does not block a restore (the trigger withdraws it)', async () => {
  const result = await restore(restoreDb({ queue: { status: 'scheduled', container_id: null } }));
  assert.equal(result.ok, true);
});

test('only a completed image of this owner, on this draft, can be restored', async () => {
  const bad = [
    gen(G_OLD, `${OWNER}/old.png`, '2026-12-01T00:00:00Z', { status: 'processing' }),
    gen(G_OLD, `${OWNER}/old.mp4`, '2026-12-01T00:00:00Z', { media_type: 'video', mime_type: 'video/mp4' }),
    gen(G_OLD, `${OTHER}/old.png`, '2026-12-01T00:00:00Z'),
    gen(G_OLD, `${OWNER}/old.gif`, '2026-12-01T00:00:00Z', { mime_type: 'image/gif' }),
    gen(G_OLD, `${OWNER}/old.png`, '2026-12-01T00:00:00Z', { byte_size: 0 }),
    gen(G_OLD, null, '2026-12-01T00:00:00Z'),
  ];
  for (const row of bad) {
    const db = restoreDb({ generations: [row] });
    assert.deepEqual(await restore(db), { ok: false, reason: 'version_not_found' }, JSON.stringify(row));
    assert.deepEqual(db.writes, []);
  }
  const missing = restoreDb();
  assert.deepEqual(await restore(missing, { versionId: '44444444-4444-4444-8444-444444444444' }), { ok: false, reason: 'version_not_found' });
});

test('restoring the picture already in use is refused and writes nothing', async () => {
  const db = restoreDb();
  assert.deepEqual(await restore(db, { versionId: G_NEW }), { ok: false, reason: 'already_current' });
  assert.deepEqual(db.writes, []);
});

test('restore fails closed on read or write errors and when no newer version is produced', async () => {
  for (const table of ['mara_drafts', 'instagram_publish_queue', 'mara_media_generations', 'post_draft_assets']) {
    const db = restoreDb({ fail: table });
    await assert.rejects(restore(db), /picture_versions_unavailable/, table);
    assert.deepEqual(db.writes, [], `${table} failure writes nothing`);
  }
  await assert.rejects(restore(restoreDb({ writeError: { message: 'denied' } })), /picture_restore_failed/);
  await assert.rejects(restore(restoreDb(), {}, syncTo(5)), /picture_restore_unverified/, 'no version bump is not a verified restore');
  await assert.rejects(restore(restoreDb(), {}, async () => null), /picture_restore_unverified/);
});

test('restore route validates input, maps every refusal and never calls providers or credits', () => {
  const route = read('app/api/posts/[id]/route.ts');
  const branch = route.slice(route.indexOf('if (action === "restore_version")'), route.indexOf('if (action !== "save")'));
  assert.ok(branch.length > 100, 'restore branch exists before the save branch');
  assert.match(branch, /UUID_RE\.test\(versionId\)/);
  assert.match(branch, /Number\.isSafeInteger\(expected\)/);
  assert.match(branch, /status: 400/);
  assert.match(branch, /restorePictureVersion\(admin, user\.id, id, \{ versionId, expectedContentVersion: expected \}\)/);
  for (const reason of ['not_found', 'unsupported', 'stale', 'in_flight', 'version_not_found', 'already_current']) assert.match(branch, new RegExp(`${reason}: \\[`), reason);
  assert.match(branch, /status: 503/);
  assert.match(branch, /approval was withdrawn/);
  assert.doesNotMatch(branch.replace(/"[^"]*"|`[^`]*`/g, ''), /credit|reserve_|graph\.facebook|\.rpc\(|publish\(/i);
  assert.doesNotMatch(read('lib/post/versions.ts'), /\.remove\(|reserve_|consume|graph\.facebook/);
});

// ---------------------------------------------------------------- editor: preview vs restore
const ZONE = 'Asia/Dubai';
const igPost = (extra = {}) => ({ id: 'post-1', contentVersion: 5, timeZone: ZONE, kind: 'instagram_post', typeLabel: 'Post', concept: 'Saved title', caption: 'Saved caption', cta: 'Saved CTA', hashtags: ['saved'], format: '1:1', origin: 'mara', originLabel: 'MARA', status: 'draft', internalState: 'draft', internalStateLabel: 'Draft', scheduledAt: null, visual: { displayName: 'v.png', mimeType: 'image/png', byteSize: 9, format: '1:1', previewUrl: 'https://signed.example/current' }, visualReady: true, mediaBrief: 'Saved brief', ...extra });
const strip = [
  { id: G_OLD, label: 'v1', source: 'mara', current: false, previewUrl: 'https://signed.example/old', createdAt: '', mimeType: 'image/png' },
  { id: G_NEW, label: 'v2', source: 'mara', current: true, previewUrl: 'https://signed.example/current', createdAt: '', mimeType: 'image/png' },
];
function igEditor(handler) {
  const requests = [];
  const ui = editor('components/voom/modals/PostEditorModal.tsx', { postId: 'post-1' }, async (url, init = {}) => {
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    requests.push({ url, method: init.method ?? 'GET', body });
    if (url.endsWith('/versions')) return response({ versions: strip });
    return handler(url, init, body);
  }, ZONE);
  return { ui, requests };
}
const stripNode = (ui) => { ui.render(); return ui.all().find((n) => Array.isArray(n.props?.versions)); };

test('the strip receives restore wiring; previewing still writes nothing', async () => {
  const { ui, requests } = igEditor(() => response({ post: igPost({ status: 'approved' }) }));
  await ui.settle(); await ui.settle(); await ui.settle();
  const node = stripNode(ui);
  assert.equal(typeof node.props.onRestore, 'function');
  assert.equal(node.props.approved, true, 'strip warns that approval will be withdrawn');
  assert.equal(node.props.restoreDisabled, false);
  node.props.onView(G_OLD); ui.render();
  assert.equal(requests.filter((r) => r.method !== 'GET').length, 0, 'preview is not restore');
  ui.unmount();
});

test('restore sends the exact version seen, keeps typed text and reports the withdrawal', async () => {
  const { ui, requests } = igEditor((url, init) => (init.method === 'PATCH'
    ? response({ post: igPost({ contentVersion: 6, visual: { ...igPost().visual, previewUrl: 'https://signed.example/old' } }), message: "v1 is now this post's picture. Its approval was withdrawn, so review and approve it again before it can publish." })
    : response({ post: igPost({ status: 'approved' }) })));
  await ui.settle(); await ui.settle(); await ui.settle();
  ui.change('Caption', 'Typed caption');
  await stripNode(ui).props.onRestore(G_OLD); await ui.settle();
  const writes = requests.filter((r) => r.method === 'PATCH');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body, { action: 'restore_version', versionId: G_OLD, contentVersion: 5 });
  assert.equal(writes[0].url, '/api/posts/post-1');
  assert.equal(ui.field('Caption').props.value, 'Typed caption', 'typed caption survives a picture switch');
  assert.match(ui.text(), /approval was withdrawn/);
  assert.equal(requests.filter((r) => r.method === 'PATCH' && r.body?.action !== 'restore_version').length, 0, 'no implicit save or approval');
  ui.unmount();
});

test('a refused restore shows the reason and re-reads the saved post without approving anything', async () => {
  let reads = 0;
  const { ui, requests } = igEditor((url, init) => {
    if (init.method === 'PATCH') return response({ error: 'This post changed since you opened it. Nothing was changed; refresh and try again.' }, 409);
    reads++; return response({ post: igPost() });
  });
  await ui.settle(); await ui.settle(); await ui.settle();
  const before = reads;
  ui.change('Caption', 'Typed caption');
  await stripNode(ui).props.onRestore(G_OLD); await ui.settle(); await ui.settle();
  assert.match(ui.text(), /changed since you opened it/);
  assert.ok(reads > before, 'saved authority re-read');
  assert.equal(ui.field('Caption').props.value, 'Typed caption', 'reload keeps typed text');
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 1);
  ui.unmount();
});

test('the strip itself separates "previewing" from "use this version" and says no credits are used', () => {
  const source = read('components/voom/editor/VersionStrip.tsx');
  assert.match(source, /Previewing/);
  assert.match(source, /nothing has changed/);
  assert.match(source, /Use \$\{/);
  assert.match(source, /withdraws the current approval/);
  assert.match(source, /No credits are used/);
});

// ---------------------------------------------------------------- one editor for every entry point
test('editorSurfaceFrom resolves kind first, then the editor flag, then the channel; unknown is null', () => {
  const cases = [
    [{ kind: 'instagram_post' }, 'post'], [{ kind: 'story', channel: 'tiktok' }, 'post'],
    [{ kind: 'tiktok_video' }, 'social'], [{ kind: 'youtube_short' }, 'social'], [{ kind: 'linkedin_text' }, 'linkedin'],
    [{ editor: 'social' }, 'social'], [{ editor: 'post', channel: 'linkedin' }, 'post'],
    [{ channel: 'Instagram' }, 'post'], [{ channel: ' YouTube Short ' }, 'social'], [{ channel: 'tiktok' }, 'social'], [{ channel: 'linkedin' }, 'linkedin'],
    [{}, null], [{ channel: 'email' }, null], [{ channel: 'constructor' }, null], [{ channel: '__proto__' }, null],
    [{ editor: 'admin' }, null], [{ kind: 'unknown', channel: 7 }, null],
  ];
  for (const [input, expected] of cases) assert.equal(rules.editorSurfaceFrom(input), expected, JSON.stringify(input));
});

test('UnifiedEditor opens exactly one surface and never guesses for unknown drafts', () => {
  const mount = (props) => editor('components/voom/editor/UnifiedEditor.tsx', { draftId: 'd1', ...props }, async () => response({}));
  // One mount so stub component identities are shared across surfaces.
  const shared = mount({});
  const tree = (props) => { shared.updateProps({ draftId: 'd1', ...props }); return shared.render(); };
  const post = tree({ kind: 'instagram_post' });
  assert.equal(post.props.postId, 'd1');
  const tiktok = tree({ channel: 'tiktok' });
  const youtube = tree({ kind: 'youtube_video' });
  const linkedin = tree({ channel: 'linkedin' });
  assert.equal(tiktok.type, youtube.type, 'TikTok and YouTube share the social surface');
  assert.notEqual(linkedin.type, tiktok.type, 'LinkedIn has its own consent surface');
  assert.notEqual(linkedin.type, post.type);
  assert.equal(linkedin.props.draftId, 'd1');
  const onChanged = () => {};
  assert.equal(tree({ editor: 'social', onChanged }).props.onChanged, onChanged);
  const unknown = mount({ channel: 'email' });
  assert.equal(unknown.render().type.name, 'UnsupportedEditor');
  unknown.render();
  const inner = unknown.render().type();
  assert.match(JSON.stringify(inner.props), /Can't edit this here/);
});

test('every editor entry point goes through UnifiedEditor', () => {
  const files = [
    'components/voom/content/ContentDetailActions.tsx', 'components/voom/content/ContentLibrary.tsx',
    'components/voom/create/MakeOnePost.tsx', 'app/app/(shell)/calendar/page.tsx', 'components/voom/create/CreatePreview.tsx',
    'components/voom/create/CreateSchedule.tsx', 'components/voom/modals/CreateContentModal.tsx',
    'components/voom/operating/ApprovalsBoard.tsx', 'components/voom/operating/PlanItemCard.tsx',
  ];
  for (const file of files) {
    const source = read(file);
    assert.match(source, /<UnifiedEditor /, file);
    assert.doesNotMatch(source, /<(PostEditorModal|SocialEditorModal)\b/, `${file} no longer picks an editor itself`);
  }
  // Approvals previously opened LinkedIn drafts in the Instagram editor.
  assert.match(read('components/voom/operating/ApprovalsBoard.tsx'), /<UnifiedEditor[^>]*channel=\{draft\.channel\}/);
});

// ---------------------------------------------------------------- LinkedIn in the shared editor
const liDraft = (extra = {}) => ({ id: 'li-1', title: 'Note', content: 'Saved LinkedIn text', status: 'draft', content_version: 4, proposed_publish_at: null, ...extra });
const liConnection = (extra = {}) => ({ configured: true, connected: true, id: 'conn-1', memberSub: 'member-1', displayName: 'Owner Profile', status: 'connected', ...extra });
function liEditor({ draft = liDraft(), queue = [], connection = liConnection(), patch = () => response({ message: 'OK' }) } = {}) {
  const requests = [];
  let current = draft;
  const ui = editor('components/voom/editor/LinkedInEditorModal.tsx', { draftId: 'li-1' }, async (url, init = {}) => {
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    requests.push({ url, method: init.method ?? 'GET', body });
    if (url.endsWith('/status')) return response({ connection });
    if (url.includes('/drafts?draft=')) return response({ drafts: [current], queue });
    if (init.method === 'PATCH') { const result = patch(body); if (result.next) current = result.next; return result.res ?? result; }
    return response({}, 404);
  }, ZONE);
  return { ui, requests };
}
const consent = (ui) => { ui.render(); return ui.all().find((n) => n.type === 'input' && n.props.type === 'checkbox'); };
const approveButton = (ui) => ui.button('Approve and post now') ?? ui.button('Approve and schedule');

test('LinkedIn: loads only this draft, owner-scoped by the LinkedIn routes', async () => {
  const { ui, requests } = liEditor();
  await ui.settle(); await ui.settle();
  assert.deepEqual(requests.map((r) => r.url), ['/api/integrations/linkedin/status', '/api/integrations/linkedin/drafts?draft=li-1']);
  assert.equal(ui.field('Post text').props.value, 'Saved LinkedIn text');
  assert.equal(ui.field('Post text').props.maxLength, 3000);
  assert.equal(ui.field('When').props.value, '', 'no future recommendation → empty time');
  ui.unmount();
});

test('LinkedIn: approval needs the exact saved text and the consent tick', async () => {
  const { ui, requests } = liEditor();
  await ui.settle(); await ui.settle();
  assert.equal(approveButton(ui).props.disabled, true, 'not confirmed yet');
  consent(ui).props.onChange({ target: { checked: true } });
  assert.equal(approveButton(ui).props.disabled, false);
  ui.change('Post text', 'Edited text');
  assert.equal(consent(ui).props.checked, false, 'editing clears consent');
  assert.equal(consent(ui).props.disabled, true, 'unsaved text cannot be confirmed');
  assert.equal(approveButton(ui).props.disabled, true);
  assert.match(ui.text(), /Save your text first/);
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 0);
  ui.unmount();
});

test('LinkedIn: Save writes the trimmed text against the version opened, never approves', async () => {
  const { ui, requests } = liEditor({ patch: (body) => ({ res: response({ message: 'Saved.' }), next: liDraft({ content: body.text, content_version: 5 }) }) });
  await ui.settle(); await ui.settle();
  ui.change('Post text', '  Edited text  ');
  await ui.click('Save draft'); await ui.settle();
  const writes = requests.filter((r) => r.method === 'PATCH');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/api/integrations/linkedin/drafts/li-1');
  assert.deepEqual(writes[0].body, { action: 'save', version: 4, text: 'Edited text', scheduledAt: null });
  ui.change('Post text', 'Edited text');
  assert.equal(consent(ui).props.disabled, false, 'saved text can now be confirmed');
  assert.equal(consent(ui).props.checked, false, 'consent is never pre-ticked');
  ui.unmount();
});

test('LinkedIn: Approve sends version, consent and the connected identity', async () => {
  const { ui, requests } = liEditor({ patch: () => ({ res: response({ message: 'Approved in Voom.' }), next: liDraft({ status: 'approved' }) }) });
  await ui.settle(); await ui.settle();
  consent(ui).props.onChange({ target: { checked: true } });
  await ui.click('Approve and post now'); await ui.settle();
  const [write] = requests.filter((r) => r.method === 'PATCH');
  assert.deepEqual(write.body, { action: 'approve', version: 4, confirmed: true, connectionId: 'conn-1', memberSub: 'member-1', scheduledAt: null });
  assert.match(ui.text(), /Approved in Voom/);
  ui.unmount();
});

test('LinkedIn: claimed, submitting, published and uncertain posts are locked; disconnected cannot approve', async () => {
  for (const status of ['claimed', 'submitting', 'published', 'uncertain']) {
    const { ui } = liEditor({ queue: [{ draft_id: 'li-1', status, scheduled_at: '2035-01-01T00:00:00Z', provider_ref: null, failure_code: null }] });
    await ui.settle(); await ui.settle();
    assert.equal(ui.field('Post text').props.disabled, true, status);
    assert.equal(ui.button('Save draft').props.disabled, true, status);
    assert.equal(approveButton(ui).props.disabled, true, status);
    assert.equal(ui.button('Reject'), undefined, `${status}: no reject`);
    assert.match(ui.text(), /will not resend/);
    ui.unmount();
  }
  const { ui } = liEditor({ connection: liConnection({ connected: false }) });
  await ui.settle(); await ui.settle();
  assert.equal(consent(ui).props.disabled, true);
  assert.equal(approveButton(ui).props.disabled, true);
  assert.match(ui.text(), /Connect or reconnect LinkedIn/);
  ui.unmount();
});

test('LinkedIn: a refused approval is shown and nothing else is sent', async () => {
  const { ui, requests } = liEditor({ patch: () => ({ res: response({ error: 'This draft changed. Refresh before approving.' }, 409) }) });
  await ui.settle(); await ui.settle();
  consent(ui).props.onChange({ target: { checked: true } });
  await ui.click('Approve and post now'); await ui.settle();
  assert.match(ui.text(), /This draft changed/);
  assert.equal(requests.filter((r) => r.method === 'PATCH').length, 1);
  ui.unmount();
});

test('LinkedIn: Close closes without writing', async () => {
  const { ui, requests } = liEditor();
  await ui.settle(); await ui.settle();
  ui.close();
  assert.equal(ui.closes, 1);
  assert.equal(requests.filter((r) => r.method !== 'GET').length, 0);
  ui.unmount();
});

// ---------------------------------------------------------------- Plan "Change picture"
const facts = (extra = {}) => ({ contentType: 'post', stage: 'needs_approval', failedStage: null, mode: 'assisted', publishAt: '2035-01-01T08:00:00Z', dayLabel: 'Mon', localTime: '12:00 PM', hasMedia: true, connectionReady: true, mediaFromMara: true, ...extra });

test('Plan stage 2 offers "Change picture" for picture posts with media only', () => {
  const ids = (extra) => nextActions.planItemActions(facts(extra)).actions.map((a) => a.id);
  assert.ok(ids({}).includes('change_picture'));
  assert.ok(ids({ stage: 'ready_for_review' }).includes('change_picture'));
  assert.ok(!ids({ contentType: 'reel' }).includes('change_picture'));
  assert.ok(!ids({ contentType: 'story' }).includes('change_picture'));
  assert.ok(!ids({ hasMedia: false }).includes('change_picture'));
  assert.ok(!ids({ stage: 'scheduled' }).includes('change_picture'));
  const action = nextActions.planItemActions(facts()).actions.find((a) => a.id === 'change_picture');
  assert.equal(action.tone, 'outline', 'never the primary action');
  assert.match(action.hint, /changes nothing/);
});

test('"Change picture" opens the shared Instagram editor and refreshes the plan; it spends nothing itself', () => {
  const source = read('components/voom/operating/PlanItemCard.tsx');
  const branch = source.slice(source.indexOf('action.id === "change_picture"'), source.indexOf('action.id === "change_time"'));
  assert.match(branch, /openModal\(\s*<UnifiedEditor draftId=\{item\.draftId\} kind="instagram_post" onChanged=\{\(\) => void refreshSnapshot\(\)\} \/>/);
  assert.doesNotMatch(branch, /fetch\(|regenerate|credit/i);
});

test('the Creative Director change box stays switched off and Track B files are untouched by this slice', () => {
  const modal = read('components/voom/modals/PostEditorModal.tsx');
  assert.match(modal, /UNAVAILABLE_CHANGE_PORT/);
  for (const file of ['components/voom/editor/UnifiedEditor.tsx', 'components/voom/editor/LinkedInEditorModal.tsx', 'lib/post/versions.ts', 'components/voom/operating/PlanItemCard.tsx']) {
    assert.doesNotMatch(read(file), /lib\/creative|creative-lab|api\/creative/, file);
  }
});

// ---------------------------------------------------------------- LinkedIn: a text save keeps the time (staging F1)
const FUTURE = '2035-01-06T08:00:00+00:00';
const PAST = '2020-01-06T08:00:00+00:00';
const saveBody = (requests) => requests.filter((r) => r.method === 'PATCH').map((r) => r.body);

test('LinkedIn: a text-only save keeps the recommended future time exactly', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: FUTURE }), patch: (body) => ({ res: response({ message: 'Saved.' }), next: liDraft({ content: body.text, content_version: 5, proposed_publish_at: body.scheduledAt }) }) });
  await ui.settle(); await ui.settle();
  assert.equal(ui.field('When').props.value, '2035-01-06T12:00', 'future time prefilled in business time');
  ui.change('Post text', 'Edited text');
  await ui.click('Save draft'); await ui.settle();
  assert.deepEqual(saveBody(requests), [{ action: 'save', version: 4, text: 'Edited text', scheduledAt: FUTURE }]);
  assert.equal(ui.field('When').props.value, '2035-01-06T12:00', 'time still shown after save');
  ui.unmount();
});

test('LinkedIn: a text-only save keeps a past time that was not prefilled', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: PAST }) });
  await ui.settle(); await ui.settle();
  assert.equal(ui.field('When').props.value, '', 'past recommendation is not offered as a time');
  ui.change('Post text', 'Edited text');
  await ui.click('Save draft');
  assert.equal(saveBody(requests)[0].scheduledAt, PAST, 'never silently cleared by a text save');
  ui.unmount();
});

test('LinkedIn: clearing "When" on purpose clears the time, and is saveable on its own', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: FUTURE }) });
  await ui.settle(); await ui.settle();
  assert.equal(ui.button('Save draft').props.disabled, true, 'nothing to save yet');
  ui.change('When', '');
  assert.equal(ui.button('Save draft').props.disabled, false, 'a time-only change can be saved');
  await ui.click('Save draft');
  assert.deepEqual(saveBody(requests), [{ action: 'save', version: 4, text: 'Saved LinkedIn text', scheduledAt: null }]);
  ui.unmount();
});

test('LinkedIn: changing "When" saves the new business-time instant', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: FUTURE }) });
  await ui.settle(); await ui.settle();
  ui.change('When', '2035-01-07T09:30');
  await ui.click('Save draft');
  assert.equal(saveBody(requests)[0].scheduledAt, '2035-01-07T05:30:00.000Z', 'Asia/Dubai 09:30 = 05:30Z');
  ui.unmount();
});

test('LinkedIn: re-entering the same time is not a change; an invalid time cannot be saved', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: FUTURE }) });
  await ui.settle(); await ui.settle();
  ui.change('When', '2035-01-06T12:00');
  assert.equal(ui.button('Save draft').props.disabled, true);
  ui.change('When', '2035-02-30T10:00');
  assert.equal(ui.button('Save draft').props.disabled, true);
  ui.change('Post text', 'Edited text');
  assert.equal(ui.button('Save draft').props.disabled, true, 'invalid time blocks the save rather than guessing');
  assert.match(ui.text(), /Choose a valid/);
  assert.equal(saveBody(requests).length, 0);
  ui.unmount();
});

test('LinkedIn: a refused (stale) save leaves the stored time untouched and sends nothing else', async () => {
  const { ui, requests } = liEditor({ draft: liDraft({ proposed_publish_at: FUTURE }), patch: () => ({ res: response({ error: 'This draft changed. Refresh it and review the latest text before approving.' }, 409) }) });
  await ui.settle(); await ui.settle();
  ui.change('Post text', 'Edited text');
  await ui.click('Save draft'); await ui.settle();
  const writes = saveBody(requests);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].version, 4, 'version-checked against the loaded draft');
  assert.equal(writes[0].scheduledAt, FUTURE);
  assert.match(ui.text(), /This draft changed/);
  ui.unmount();
});

test('LinkedIn save body still matches the strict route schema', () => {
  const http = read('lib/linkedin/http.ts');
  assert.match(http, /action: z\.enum\(\["save","reject"\]\), version: z\.number\(\)\.int\(\)\.positive\(\)\.safe\(\),\s*text: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(3000\), scheduledAt: z\.string\(\)\.datetime\(\{offset:true\}\)\.nullable\(\) \}\)\.strict\(\)/);
});
