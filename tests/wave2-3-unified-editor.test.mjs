// Wave 2.3 — unified editor: channel rules, unsaved-state preservation,
// "Approve saves first", the version strip and the Creative Director change
// box boundary (Meeting point 2). Every network call is fake; no provider,
// credit, database or publishing side effect is possible from these tests.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { importApp } from './helpers/rendered-surface.mjs';
import { editor } from './helpers/editor-harness.mjs';

const rules = await importApp('lib/voom/editor/channel-rules.ts');
const change = await importApp('lib/voom/editor/change-request.ts');
const versionsCore = await importApp('lib/voom/editor/versions-core.ts');
const versionsServer = await importApp('lib/post/versions.ts');
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const KEY = '11111111-1111-4111-8111-111111111111';

// ---------------------------------------------------------------- channel rules
test('every supported kind has one editor contract; unknown kinds fail closed', () => {
  for (const kind of ['instagram_post', 'reel', 'story', 'tiktok_video', 'youtube_short', 'youtube_video', 'linkedin_text']) {
    const r = rules.editorRulesFor(kind);
    assert.equal(r.kind, kind);
    assert.ok(['post', 'social', 'linkedin'].includes(rules.editorSurfaceFor(kind)));
  }
  for (const bad of ['', 'email', null, undefined, '__proto__', 'toString']) {
    assert.equal(rules.editorRulesFor(bad), null);
    assert.equal(rules.editorSurfaceFor(bad), null);
  }
});

test('channel restrictions are preserved, not flattened', () => {
  assert.equal(rules.editorRulesFor('story').captionMax, 0, 'Instagram Stories carry no caption');
  assert.equal(rules.editorRulesFor('tiktok_video').approval, 'tiktok_post_sheet', 'TikTok keeps per-post confirmation');
  assert.equal(rules.editorRulesFor('tiktok_video').schedulesInEditor, false);
  assert.equal(rules.editorRulesFor('linkedin_text').approval, 'linkedin_consent', 'LinkedIn keeps its exact-saved-text consent');
  assert.equal(rules.editorRulesFor('instagram_post').approval, 'approve_saved_version');
  assert.equal(rules.editorRulesFor('youtube_video').approval, 'save_with_decision');
  // Only image posts have picture versions in this slice.
  assert.deepEqual(['instagram_post', 'reel', 'story', 'tiktok_video', 'youtube_short', 'youtube_video', 'linkedin_text'].filter((k) => rules.editorRulesFor(k).pictureVersions), ['instagram_post']);
});

test('primary action names the save whenever edits are unsaved', () => {
  assert.equal(rules.primaryApproveLabel({ dirty: false }), 'Approve');
  assert.equal(rules.primaryApproveLabel({ dirty: true }), 'Save and approve');
  assert.equal(rules.primaryApproveLabel({ dirty: true, busy: true }), 'Saving and approving…');
});

// ---------------------------------------------------------------- change box contract
const base = { draftId: 'post-1', savedContentVersion: 4, dirty: false, baseVersionId: 'gen-2', instruction: ' Make   the background darker ', layers: [], idempotencyKey: KEY };

test('change request is built only from the saved version and is normalised', () => {
  const built = change.buildChangeRequest(base);
  assert.equal(built.ok, true);
  assert.deepEqual(built.request, { draftId: 'post-1', contentVersion: 4, baseVersionId: 'gen-2', instruction: 'Make the background darker', layers: [], idempotencyKey: KEY });
});

test('change request refuses unsaved edits, unknown versions, empty, oversize and unknown layers', () => {
  assert.match(change.buildChangeRequest({ ...base, dirty: true }).error, /Save your caption and schedule first/);
  for (const v of [undefined, null, 0, -1, 1.5, '4']) assert.equal(change.buildChangeRequest({ ...base, savedContentVersion: v }).ok, false);
  assert.equal(change.buildChangeRequest({ ...base, instruction: '   ' }).ok, false);
  assert.equal(change.buildChangeRequest({ ...base, instruction: 'x'.repeat(change.CHANGE_INSTRUCTION_MAX + 1) }).ok, false);
  assert.equal(change.buildChangeRequest({ ...base, instruction: '', layers: ['delete_everything'] }).ok, false);
  assert.equal(change.buildChangeRequest({ ...base, idempotencyKey: 'short' }).ok, false);
  const layered = change.buildChangeRequest({ ...base, instruction: '', layers: ['hide_brand_name', 'hide_brand_name', 'move_text_top'] });
  assert.deepEqual(layered.request.layers, ['hide_brand_name', 'move_text_top']);
});

test('layer-only changes are free; picture changes show the server price, never a browser guess', () => {
  assert.equal(change.changeCostLabel({ instruction: '', layers: ['hide_offer_text'], pictureChangeCredits: 2 }), 'Free');
  assert.equal(change.changeCostLabel({ instruction: 'darker', layers: [], pictureChangeCredits: 2 }), '2 credits');
  assert.equal(change.changeCostLabel({ instruction: 'darker', layers: [], pictureChangeCredits: null }), 'Credits shown before charging');
});

test('the default port is unavailable and changes nothing', async () => {
  assert.equal(change.UNAVAILABLE_CHANGE_PORT.available, false);
  assert.ok(Object.isFrozen(change.UNAVAILABLE_CHANGE_PORT));
  const result = await change.UNAVAILABLE_CHANGE_PORT.submit({});
  assert.deepEqual([result.ok, result.code], [false, 'unavailable']);
  assert.match(result.message, /Nothing was changed or charged/);
});

test('Track A boundary does not touch Creative Director files or the media engine', () => {
  for (const file of ['lib/voom/editor/change-request.ts', 'components/voom/editor/ChangeBox.tsx', 'components/voom/modals/PostEditorModal.tsx']) {
    const source = read(file);
    assert.doesNotMatch(source, /from ["']@\/lib\/creative|app\/api\/creative|creative-lab/, file);
  }
  assert.doesNotMatch(read('components/voom/editor/ChangeBox.tsx'), /fetch\(/, 'the box only calls the injected port');
});

// ---------------------------------------------------------------- change box component
function changeBox(port, extra = {}) {
  return editor('components/voom/editor/ChangeBox.tsx', { port, draftId: 'post-1', savedContentVersion: 4, dirty: false, baseVersionId: 'gen-2', onResult: (r) => results.push(r), ...extra }, async () => { throw Error('no network'); });
}
const results = [];

test('change box is not rendered while the engine is switched off', () => {
  const ui = changeBox(change.UNAVAILABLE_CHANGE_PORT);
  assert.equal(ui.render(), null);
  ui.unmount();
});

test('change box sends this post + this sentence for the saved version only', async () => {
  const sent = []; results.length = 0;
  const port = { available: true, pictureChangeCredits: 2, async submit(request) { sent.push(request); return { ok: true, versionId: 'gen-3', contentVersion: 5, message: 'New version ready.' }; } };
  const ui = changeBox(port);
  ui.change('What should change in the picture?', 'Make the background darker');
  await ui.click('Change it · 2 credits');
  assert.deepEqual(sent, [{ draftId: 'post-1', contentVersion: 4, baseVersionId: 'gen-2', instruction: 'Make the background darker', layers: [], idempotencyKey: KEY }]);
  assert.equal(results.at(-1).ok, true);
  ui.unmount();
});

test('change box refuses while the editor has unsaved edits; nothing reaches the engine', async () => {
  let calls = 0;
  const port = { available: true, pictureChangeCredits: 2, async submit() { calls++; return { ok: true }; } };
  const ui = changeBox(port, { dirty: true });
  ui.change('What should change in the picture?', 'Darker');
  await ui.click('Change it · 2 credits');
  assert.equal(calls, 0);
  assert.match(ui.text(), /Save your caption and schedule first/);
  ui.unmount();
});

test('an engine failure is reported, not thrown, and charges nothing on the client', async () => {
  results.length = 0;
  const port = { available: true, pictureChangeCredits: 2, async submit() { throw Error('engine down'); } };
  const ui = changeBox(port);
  ui.change('What should change in the picture?', 'Darker');
  await ui.click('Change it · 2 credits');
  assert.deepEqual([results.at(-1).ok, results.at(-1).code], [false, 'failed']);
  ui.unmount();
});

// ---------------------------------------------------------------- version strip (pure)
const gen = (id, path, at, extra = {}) => ({ id, storage_path: path, mime_type: 'image/png', status: 'completed', media_type: 'image', created_at: at, completed_at: at, ...extra });
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('versions are ordered oldest→newest, labelled from full history, current marked', () => {
  const list = versionsCore.buildPictureVersions(
    [gen('g3', `${OWNER}/c.png`, '2026-12-03T00:00:00Z'), gen('g1', `${OWNER}/a.png`, '2026-12-01T00:00:00Z'), gen('g2', `${OWNER}/b.png`, '2026-12-02T00:00:00Z')],
    { storage_path: `${OWNER}/b.png`, mime_type: 'image/png', status: 'uploaded', origin: 'mara', updated_at: '2026-12-02T00:00:00Z' },
  );
  assert.deepEqual(list.map((v) => [v.id, v.label, v.current]), [['g1', 'v1', false], ['g2', 'v2', true], ['g3', 'v3', false]]);
});

test('non-image, unfinished, duplicate and unsupported records are not versions', () => {
  const list = versionsCore.buildPictureVersions([
    gen('a', `${OWNER}/a.png`, '2026-12-01T00:00:00Z'),
    gen('dup', `${OWNER}/a.png`, '2026-12-01T01:00:00Z'),
    gen('vid', `${OWNER}/v.mp4`, '2026-12-02T00:00:00Z', { media_type: 'video', mime_type: 'video/mp4' }),
    gen('failed', `${OWNER}/f.png`, '2026-12-03T00:00:00Z', { status: 'failed' }),
    gen('nopath', null, '2026-12-04T00:00:00Z'),
    gen('svg', `${OWNER}/s.svg`, '2026-12-05T00:00:00Z', { mime_type: 'image/svg+xml' }),
  ], null);
  assert.deepEqual(list.map((v) => v.id), ['a']);
  assert.equal(list[0].current, false, 'no current asset means nothing is in use');
});

test("the owner's current upload appears once, as in use", () => {
  const list = versionsCore.buildPictureVersions([gen('g1', `${OWNER}/a.png`, '2026-12-01T00:00:00Z')],
    { storage_path: `${OWNER}/upload.jpg`, mime_type: 'image/jpeg', status: 'uploaded', origin: 'own_asset', updated_at: '2026-12-04T00:00:00Z' });
  assert.deepEqual(list.map((v) => [v.id, v.label, v.source, v.current]), [['g1', 'v1', 'mara', false], ['current-upload', 'v2', 'upload', true]]);
  const pending = versionsCore.buildPictureVersions([], { storage_path: `${OWNER}/u.jpg`, mime_type: 'image/jpeg', status: 'pending', origin: 'own_asset', updated_at: null });
  assert.deepEqual(pending, [], 'an unfinished upload is not a version');
});

test('history is bounded and always keeps the version in use', () => {
  const many = Array.from({ length: 20 }, (_, i) => gen(`g${i + 1}`, `${OWNER}/${i + 1}.png`, `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`));
  const list = versionsCore.buildPictureVersions(many, { storage_path: `${OWNER}/1.png`, mime_type: 'image/png', status: 'uploaded', origin: 'mara', updated_at: null });
  assert.equal(list.length, versionsCore.MAX_PICTURE_VERSIONS);
  assert.deepEqual([list[0].label, list[0].current], ['v1', true]);
  assert.equal(list.at(-1).label, 'v20', 'labels keep their real history numbers');
});

test('the public shape never carries storage paths', () => {
  const [version] = versionsCore.buildPictureVersions([gen('g1', `${OWNER}/a.png`, '2026-12-01T00:00:00Z')], null);
  const shown = versionsCore.publicPictureVersion(version, 'https://signed.example/x');
  assert.deepEqual(Object.keys(shown).sort(), ['createdAt', 'current', 'id', 'label', 'mimeType', 'previewUrl', 'source']);
  assert.doesNotMatch(JSON.stringify(shown), /a\.png|storage/);
});

// ---------------------------------------------------------------- version reader (server, fake db)
function fakeAdmin({ draft = { id: 'd1', kind: 'instagram_post' }, generations = [], asset = null, fail = null } = {}) {
  const log = [];
  const builder = (table) => {
    const q = { table, filters: [], columns: '' };
    const api = {
      select(columns) { q.columns = columns; return api; },
      eq(column, value) { q.filters.push([column, value]); return api; },
      order() { return api; },
      limit(n) { q.limit = n; return api; },
      async maybeSingle() {
        log.push(q);
        if (fail === table) return { data: null, error: { message: 'boom' } };
        const owner = q.filters.find(([c]) => c === 'owner_user_id')?.[1];
        if (owner !== OWNER) return { data: null, error: null };
        return { data: table === 'mara_drafts' ? draft : asset, error: null };
      },
      then(resolve) {
        log.push(q);
        if (fail === table) return resolve({ data: null, error: { message: 'boom' } });
        const owner = q.filters.find(([c]) => c === 'owner_user_id')?.[1];
        return resolve({ data: owner === OWNER ? generations : [], error: null });
      },
    };
    return api;
  };
  const signedPaths = [];
  return {
    log, signedPaths,
    from: builder,
    storage: { from: (bucket) => ({ async createSignedUrls(paths, ttl) { assert.equal(bucket, 'mara-media'); assert.ok(ttl <= 600); signedPaths.push(...paths); return { data: paths.map((path) => ({ path, signedUrl: `https://signed.example/${encodeURIComponent(path)}`, error: null })), error: null }; } }) },
  };
}

test('version reader is owner-scoped on every query and selects no prompt, provider or cost data', async () => {
  const admin = fakeAdmin({ generations: [gen('g1', `${OWNER}/a.png`, '2026-12-01T00:00:00Z'), gen('g2', `${OWNER}/b.png`, '2026-12-02T00:00:00Z')],
    asset: { storage_path: `${OWNER}/b.png`, mime_type: 'image/png', status: 'uploaded', origin: 'mara', updated_at: null } });
  const result = await versionsServer.listPictureVersions(admin, OWNER, 'd1');
  assert.deepEqual(result.versions.map((v) => [v.label, v.current]), [['v1', false], ['v2', true]]);
  for (const q of admin.log) {
    assert.ok(q.filters.some(([c, v]) => c === 'owner_user_id' && v === OWNER), `${q.table} is owner-scoped`);
    assert.doesNotMatch(q.columns, /prompt|provider|cost|idempotency/, q.table);
  }
  assert.ok(admin.log.find((q) => q.table === 'mara_media_generations').limit <= 48, 'bounded read');
  assert.doesNotMatch(JSON.stringify(result), /storage_path|storagePath/);
});

test("another account's draft id reads as not found and signs nothing", async () => {
  const admin = fakeAdmin({ generations: [gen('g1', `${OWNER}/a.png`, '2026-12-01T00:00:00Z')] });
  assert.equal(await versionsServer.listPictureVersions(admin, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'd1'), null);
  assert.deepEqual(admin.signedPaths, []);
});

test('TikTok/YouTube drafts have no picture versions in this slice', async () => {
  const admin = fakeAdmin({ draft: { id: 'd1', kind: 'tiktok_video' } });
  assert.equal(await versionsServer.listPictureVersions(admin, OWNER, 'd1'), null);
});

test("only the owner's own objects are ever signed", async () => {
  const admin = fakeAdmin({ generations: [gen('mine', `${OWNER}/a.png`, '2026-12-01T00:00:00Z'), gen('foreign', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc/x.png', '2026-12-02T00:00:00Z')] });
  const result = await versionsServer.listPictureVersions(admin, OWNER, 'd1');
  assert.deepEqual(admin.signedPaths, [`${OWNER}/a.png`]);
  assert.deepEqual(result.versions.map((v) => v.id), ['mine']);
});

test('a failed read fails closed with a typed error', async () => {
  for (const table of ['mara_drafts', 'mara_media_generations', 'post_draft_assets']) {
    await assert.rejects(versionsServer.listPictureVersions(fakeAdmin({ fail: table }), OWNER, 'd1'), /picture_versions_unavailable/, table);
  }
});

test('versions route authenticates, validates the id and never mutates', () => {
  const route = read('app/api/posts/[id]/versions/route.ts');
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /status: 401/);
  assert.match(route, /UUID_RE\.test\(id\)/);
  assert.match(route, /listPictureVersions\(createAdminClient\(\), user\.id, id\)/);
  assert.doesNotMatch(route, /export async function (POST|PATCH|PUT|DELETE)/);
  assert.match(read('lib/post/versions.ts'), /^import "server-only";/);
});

// ---------------------------------------------------------------- Instagram editor (rendered handlers)
const ZONE = 'Asia/Dubai';
const igPost = (extra = {}) => ({ id: 'post-1', contentVersion: 3, timeZone: ZONE, kind: 'instagram_post', typeLabel: 'Post', concept: 'Saved title', caption: 'Saved caption', cta: 'Saved CTA', hashtags: ['saved'], format: '1:1', origin: 'own_asset', originLabel: 'Own', status: 'draft', internalState: 'draft', internalStateLabel: 'Draft', scheduledAt: null, visual: { displayName: 'v.png', mimeType: 'image/png', byteSize: 9, format: '1:1', previewUrl: 'https://signed.example/current' }, visualReady: true, mediaBrief: 'Saved brief', ...extra });

function igEditor(handler) {
  const requests = [];
  const ui = editor('components/voom/modals/PostEditorModal.tsx', { postId: 'post-1' }, async (url, init = {}) => {
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    requests.push({ url, method: init.method ?? 'GET', body });
    return handler(url, init, body);
  }, ZONE);
  return { ui, requests };
}
const typeAll = (ui) => { ui.change('Title / concept', 'Typed title'); ui.change('Caption', 'Typed caption'); ui.change('Call to action', 'Typed CTA'); };
const assertTyped = (ui) => {
  assert.equal(ui.field('Title / concept').props.value, 'Typed title');
  assert.equal(ui.field('Caption').props.value, 'Typed caption');
  assert.equal(ui.field('Call to action').props.value, 'Typed CTA');
};
const chip = (ui, label) => ui.all().find((n) => typeof n.type === 'function' && n.props.onClick && ui.text(n).trim() === label && 'active' in n.props);

test('changing format keeps unsaved title, caption and CTA (previously overwritten)', async () => {
  const { ui, requests } = igEditor((url, init) => (init.method === 'PATCH' ? response({ post: igPost({ format: '4:5', contentVersion: 4 }) }) : response({ post: igPost() })));
  await ui.settle(); await ui.settle();
  typeAll(ui);
  await chip(ui, '4:5').props.onClick(); await ui.settle();
  const patch = requests.find((r) => r.method === 'PATCH');
  assert.deepEqual(patch.body, { action: 'save', format: '4:5' }, 'only the format is written');
  assertTyped(ui);
  assert.equal(ui.button('Save and approve') !== undefined, true, 'typed text is still unsaved and says so');
  ui.unmount();
});

test('changing source keeps unsaved text', async () => {
  const { ui } = igEditor((url, init) => (init.method === 'PATCH' ? response({ post: igPost({ origin: 'existing_content', contentVersion: 4 }), message: 'Source updated.' }) : response({ post: igPost() })));
  await ui.settle(); await ui.settle();
  typeAll(ui);
  await chip(ui, 'Existing content').props.onClick(); await ui.settle();
  assertTyped(ui);
  ui.unmount();
});

test('a finished video job refreshes the saved post without wiping typed text', async () => {
  let reads = 0;
  const { ui } = igEditor((url) => {
    if (url.endsWith('/generation')) return response({ generation: { phase: 'completed' } });
    if (url.endsWith('/versions')) return response({ versions: [] });
    reads++; return response({ post: igPost({ kind: 'reel', contentVersion: 3 + reads }) });
  });
  await ui.settle(); await ui.settle();
  typeAll(ui);
  const panel = ui.all().find((n) => typeof n.props?.onSettled === 'function');
  assert.ok(panel, 'video panel present');
  panel.props.onSettled(); await ui.settle(); await ui.settle();
  assert.ok(reads >= 2, 'the saved post was re-read');
  assertTyped(ui);
  ui.unmount();
});

test('Save and approve on an approved post with only a new time keeps approval and does not re-approve', async () => {
  const approved = igPost({ status: 'approved', internalState: 'scheduled_internal', scheduledAt: '2035-01-01T08:00:00.000Z' });
  const { ui, requests } = igEditor((url, init, body) => {
    if (init.method === 'PATCH') return response({ post: { ...approved, scheduledAt: body.scheduledAt, contentVersion: 3 } });
    return response({ post: approved });
  });
  await ui.settle(); await ui.settle();
  ui.change('Time', '13:30');
  await ui.click('Save and approve');
  const writes = requests.filter((r) => r.method === 'PATCH');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.action, 'save');
  assert.equal(writes[0].body.contentVersion, 3);
  assert.match(ui.text(), /approval still covers this post/);
  ui.unmount();
});

test('version strip reads with GET only; viewing an older picture changes nothing', async () => {
  const strip = [
    { id: 'g1', label: 'v1', source: 'mara', current: false, previewUrl: 'https://signed.example/old', createdAt: '', mimeType: 'image/png' },
    { id: 'g2', label: 'v2', source: 'mara', current: true, previewUrl: 'https://signed.example/current', createdAt: '', mimeType: 'image/png' },
  ];
  const { ui, requests } = igEditor((url) => (url.endsWith('/versions') ? response({ versions: strip }) : response({ post: igPost() })));
  await ui.settle(); await ui.settle(); await ui.settle();
  const versionReads = requests.filter((r) => r.url === '/api/posts/post-1/versions');
  assert.ok(versionReads.length >= 1);
  assert.ok(versionReads.every((r) => r.method === 'GET'));
  const node = ui.all().find((n) => Array.isArray(n.props?.versions));
  assert.deepEqual(node.props.versions.map((v) => v.label), ['v1', 'v2']);
  node.props.onView('g1'); ui.render();
  const img = ui.all().find((n) => n.type === 'img');
  assert.equal(img.props.src, 'https://signed.example/old', 'preview shows the version being viewed');
  assert.equal(requests.filter((r) => r.method !== 'GET').length, 0, 'viewing never writes');
  ui.unmount();
});

test('change box slot gets the saved version, dirty state and the switched-off port by default', async () => {
  const { ui } = igEditor((url) => (url.endsWith('/versions') ? response({ versions: [] }) : response({ post: igPost() })));
  await ui.settle(); await ui.settle();
  const box = () => ui.all().find((n) => n.props && 'port' in n.props && 'savedContentVersion' in n.props);
  assert.equal(box().props.port.available, false);
  assert.equal(box().props.savedContentVersion, 3);
  assert.equal(box().props.dirty, false);
  ui.change('Caption', 'Typed');
  assert.equal(box().props.dirty, true);
  ui.unmount();
});

// ---------------------------------------------------------------- social editor shares the wording
const yt = (extra = {}) => ({ id: 'video-1', channel: 'youtube', kind: 'youtube_video', typeLabel: 'YouTube Video', format: 'video', title: 'Video', caption: 'Saved caption', description: 'Description', concept: null, script: [], status: 'draft', scheduledAt: null, publishStateLabel: 'Draft', madeForKids: false, privacy: 'unlisted', containsSyntheticMedia: null, contentVersion: 7, asset: null, tiktokPrivacy: null, tiktokPost: null, queueStatus: null, queueFailureMessage: null, ...extra });

test('YouTube: clean editor says Approve; edited editor says Save and approve', async () => {
  const ui = editor('components/voom/modals/SocialEditorModal.tsx', { draftId: 'video-1' }, async () => response({ draft: yt() }));
  await ui.settle();
  assert.ok(ui.button('Approve'));
  ui.change('Caption', 'Edited');
  assert.ok(ui.button('Save and approve'));
  assert.equal(ui.button('Approve'), undefined);
  ui.unmount();
});

test('TikTok keeps its per-post confirmation sheet and never shows a plain Approve', async () => {
  const ui = editor('components/voom/modals/SocialEditorModal.tsx', { draftId: 'video-1' }, async () => response({ draft: yt({ channel: 'tiktok', kind: 'tiktok_video', typeLabel: 'TikTok Video', privacy: null, madeForKids: null }) }));
  await ui.settle();
  assert.equal(ui.button('Approve'), undefined);
  assert.equal(ui.button('Save and approve'), undefined);
  assert.ok(ui.all().some((n) => /Post to TikTok/.test(ui.text(n))));
  ui.unmount();
});
