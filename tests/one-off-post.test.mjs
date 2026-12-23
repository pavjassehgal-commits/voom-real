// Track A8a — Create · "Make one post": channel rules, MARA's words without
// credits, idempotent draft creation, failure recovery, tenant isolation,
// LinkedIn drafts in Library and the phone layout.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const oneOff = await import('../lib/voom/create/one-off.ts');
const { draftOneOffWords, OneOffWordsError } = await import('../lib/voom/create/one-off-words.ts');
const { createPostDraft } = await import('../lib/post/server-data.ts');
const { createSocialDraft } = await import('../lib/social/server-drafts.ts');
const { fromLinkedIn, resolveContentDetail } = await import('../lib/voom/content-library-core.ts');
const { loadContentLibrary, loadLinkedInDetail, readDraftKind } = await import('../lib/voom/content-library.ts');
const { createElement: h } = react;
const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

// ── Channel and format rules ───────────────────────────────────────────────
test('Create offers Instagram, LinkedIn and TikTok; YouTube only with a connection; never Email', () => {
  assert.deepEqual(oneOff.oneOffChannels({ youtube: false }).map((entry) => entry.channel), ['instagram', 'linkedin', 'tiktok']);
  assert.deepEqual(oneOff.oneOffChannels({ youtube: true }).map((entry) => entry.channel), ['instagram', 'linkedin', 'tiktok', 'youtube']);
  for (const youtube of [true, false]) {
    assert.ok(oneOff.oneOffChannels({ youtube }).every((entry) => !/email/i.test(entry.channel + entry.label)));
  }
});

test('each format is allowed only on its own channel: TikTok is video only, LinkedIn text only', () => {
  const off = { youtube: false }, on = { youtube: true };
  assert.equal(oneOff.oneOffKindAllowed('tiktok', 'tiktok_video', off), true);
  for (const kind of ['instagram_post', 'reel', 'story', 'linkedin_text']) assert.equal(oneOff.oneOffKindAllowed('tiktok', kind, off), false);
  assert.deepEqual(oneOff.oneOffChannel('linkedin', off).formats.map((f) => f.kind), ['linkedin_text']);
  assert.equal(oneOff.oneOffKindAllowed('instagram', 'tiktok_video', off), false);
  assert.equal(oneOff.oneOffKindAllowed('youtube', 'youtube_short', off), false, 'hidden without a connection');
  assert.equal(oneOff.oneOffKindAllowed('youtube', 'youtube_short', on), true);
  assert.match(oneOff.oneOffChannel('tiktok', off).note, /needs a video/);
  assert.match(oneOff.oneOffChannel('linkedin', off).note, /words only/);
});

test('the create request reuses the existing routes with the attempt id', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(oneOff.oneOffCreateRequest({ id, kind: 'instagram_post', topic: '  We won   best café ' }),
    { url: '/api/posts', body: { id, kind: 'instagram_post', origin: 'own_asset', concept: 'We won best café' } });
  assert.deepEqual(oneOff.oneOffCreateRequest({ id, kind: 'reel', topic: 'Launch', words: { title: 'Launch day', caption: 'Come by!' } }),
    { url: '/api/posts', body: { id, kind: 'reel', origin: 'mara', concept: 'Launch day', caption: 'Come by!' } });
  assert.deepEqual(oneOff.oneOffCreateRequest({ id, kind: 'youtube_video', topic: 'Tour', words: { title: 'Tour', caption: 'A walk through' } }).body,
    { id, kind: 'youtube_video', origin: 'mara', concept: 'Tour', description: 'A walk through' });
  assert.deepEqual(oneOff.oneOffCreateRequest({ id, kind: 'linkedin_text', topic: 'Hiring a barista' }),
    { url: '/api/integrations/linkedin/drafts', body: { id, text: 'Hiring a barista' } });
  assert.deepEqual(oneOff.oneOffCreateRequest({ id, kind: 'linkedin_text', topic: 'Hiring', words: { title: 'x', caption: 'We are hiring.' } }).body, { id, text: 'We are hiring.' });
  assert.equal(oneOff.oneOffCreateRequest({ id, kind: 'story', topic: 'x'.repeat(400) }).body.concept.length, oneOff.ONE_OFF_TOPIC_MAX);
});

test('a retry of the same request keeps its id and MARA words; any change starts a new attempt', () => {
  let n = 0;
  const makeId = () => `id-${++n}`;
  const first = oneOff.oneOffAttempt(null, { mode: 'mara', kind: 'instagram_post', topic: 'Terrace' }, makeId);
  first.words = { title: 'Terrace', caption: 'Open Saturday' };
  const retry = oneOff.oneOffAttempt(first, { mode: 'mara', kind: 'instagram_post', topic: ' Terrace ' }, makeId);
  assert.equal(retry, first);
  assert.equal(retry.words.caption, 'Open Saturday');
  assert.notEqual(oneOff.oneOffAttempt(first, { mode: 'manual', kind: 'instagram_post', topic: 'Terrace' }, makeId).id, first.id);
  assert.notEqual(oneOff.oneOffAttempt(first, { mode: 'mara', kind: 'story', topic: 'Terrace' }, makeId).id, first.id);
  assert.notEqual(oneOff.oneOffAttempt(first, { mode: 'mara', kind: 'instagram_post', topic: 'Beans' }, makeId).id, first.id);
});

// ── MARA's words: no draft, no credits, safe failure ───────────────────────
const brand = async () => ({ brandName: 'Bean & Co.', brandDescription: 'Coffee', industry: 'Café', targetCustomer: '', mainGoal: '', brandPersonality: '', contentFrequency: '', brandKit: null });
const noWrites = () => new Proxy({}, { get: () => { throw new Error('MARA words must not touch the database'); } });

test('MARA drafts words with a caption usage record and writes nothing', async () => {
  const calls = [];
  const provider = { structured: async (request) => { calls.push(request); return request.parse({ title: 'Best café award', caption: 'Thank you, neighbours!' }); } };
  const words = await draftOneOffWords(noWrites(), 'owner-1', { kind: 'instagram_post', topic: 'We won best café' }, { provider, brand });
  assert.deepEqual(words, { title: 'Best café award', caption: 'Thank you, neighbours!' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].usage.category, 'caption');
  assert.equal(calls[0].usage.operationType, 'one_off_words_draft');
  assert.equal(calls[0].usage.ownerId, 'owner-1');
  assert.match(JSON.parse(calls[0].messages[1].content).topic, /best café/);
  // No database writes and no credit calls: only the brand read and the provider.
  assert.doesNotMatch(source('lib/voom/create/one-off-words.ts'), /\.from\(|\.rpc\(|reserve_|voom_credit|lib\/credits|produce[A-Z]/);
});

test('a failed or unusable MARA draft stops before any draft exists', async () => {
  const failing = { structured: async () => { throw new Error('provider down'); } };
  await assert.rejects(draftOneOffWords(noWrites(), 'o', { kind: 'reel', topic: 'Launch' }, { provider: failing, brand }),
    (error) => error instanceof OneOffWordsError && error.status === 503 && /Nothing was created and no credits were used/.test(error.message));
  const tooLong = { structured: async (r) => r.parse({ title: 'x', caption: 'y'.repeat(2201) }) };
  await assert.rejects(draftOneOffWords(noWrites(), 'o', { kind: 'instagram_post', topic: 'Long' }, { provider: tooLong, brand }), (e) => e.status === 502);
  await assert.rejects(draftOneOffWords(noWrites(), 'o', { kind: 'story', topic: 'x' }, { provider: failing, brand: async () => null }), (e) => e.status === 409);
  await assert.rejects(draftOneOffWords(noWrites(), 'o', { kind: 'story', topic: '   ' }, { provider: failing, brand }), (e) => e.status === 400);
});

test('the words route is authenticated, same-origin, strict and returns words only', () => {
  const route = source('app/api/voom/create/words/route.ts');
  assert.match(route, /getCurrentUser\(\)[\s\S]*401/);
  assert.match(route, /sameOrigin\(request\)[\s\S]*403/);
  assert.match(route, /\.strict\(\)/);
  assert.doesNotMatch(route, /createPostDraft|createSocialDraft|\.insert\(|\.rpc\(|reserve_|voom_credit|lib\/credits/);
});

// ── Real schema: idempotent create and tenant isolation ────────────────────
let db, admin;
const A = 'aaaaaaaa-0000-4000-8000-0000000008a1', B = 'bbbbbbbb-0000-4000-8000-0000000008b2';
test.before(async () => {
  // 0091+ are Google-admission migrations needing Supabase's auth role, which this
  // harness lacks (a known baseline failure at 7d8e414); A8a touches none of them.
  ({ db } = await createSupabaseLite({ stopBefore: '0091' }));
  for (const owner of [A, B]) {
    await db.query('insert into auth.users(id) values($1)', [owner]);
    await db.query("insert into public.businesses(owner_user_id,timezone) values($1,'UTC')", [owner]);
  }
  admin = nativeVideoDb(db, { standalone: true });
});
test.after(async () => { await db?.close(); });
const count = async (id) => Number((await db.query('select count(*)::int n from public.mara_drafts where id=$1', [id])).rows[0].n);

test('a repeated Instagram create with the same id returns the same single draft', async () => {
  const id = '22222222-2222-4222-8222-222222222201';
  const input = { id, kind: 'instagram_post', origin: 'own_asset', concept: 'Terrace opening' };
  assert.equal(await createPostDraft(admin, A, input), id);
  assert.equal(await createPostDraft(admin, A, input), id);
  assert.equal(await count(id), 1);
  const [row] = (await db.query('select owner_user_id,kind,status,source_plan_id,proposed_publish_at from public.mara_drafts where id=$1', [id])).rows;
  assert.deepEqual(row, { owner_user_id: A, kind: 'instagram_post', status: 'draft', source_plan_id: null, proposed_publish_at: null });
});

test('a repeated TikTok create with the same id returns the same single video draft', async () => {
  const id = '22222222-2222-4222-8222-222222222202';
  const input = { id, kind: 'tiktok_video', title: 'Latte art', caption: 'Watch this' };
  assert.equal(await createSocialDraft(admin, A, input), id);
  assert.equal(await createSocialDraft(admin, A, input), id);
  assert.equal(await count(id), 1);
  assert.equal((await db.query('select social_channel from public.mara_drafts where id=$1', [id])).rows[0].social_channel, 'tiktok');
});

test("another owner's id or a different kind is a conflict and reveals nothing", async () => {
  const id = '22222222-2222-4222-8222-222222222201';
  await assert.rejects(createPostDraft(admin, B, { id, kind: 'instagram_post', origin: 'own_asset', concept: 'Steal' }), /post_create_conflict/);
  await assert.rejects(createPostDraft(admin, A, { id, kind: 'story', origin: 'own_asset', concept: 'Other kind' }), /post_create_conflict/);
  await assert.rejects(createSocialDraft(admin, B, { id, kind: 'tiktok_video', title: 'Steal' }), /post_create_conflict/);
  const [row] = (await db.query('select owner_user_id,title,kind from public.mara_drafts where id=$1', [id])).rows;
  assert.deepEqual(row, { owner_user_id: A, title: 'Terrace opening', kind: 'instagram_post' });
});

test('creates without an id keep their existing behaviour', async () => {
  const one = await createPostDraft(admin, B, { kind: 'instagram_post', origin: 'own_asset', concept: 'Same title' });
  const two = await createPostDraft(admin, B, { kind: 'instagram_post', origin: 'own_asset', concept: 'Same title' });
  assert.notEqual(one, two);
});

// ── Library: LinkedIn drafts appear, truthfully and only for their owner ───
test('LinkedIn state comes from the queue only for the exact approved version', () => {
  const draft = { id: 'd1', title: 'LinkedIn text post', content: 'We are hiring a barista.', status: 'approved', content_version: 3,
    proposed_publish_at: null, created_at: '2035-03-01T00:00:00Z', updated_at: '2035-03-02T00:00:00Z' };
  const queue = (status, version = 3) => ({ status, scheduled_at: '2035-03-05T09:00:00Z', approved_content_version: version, failure_code: null });
  assert.deepEqual([fromLinkedIn({ ...draft, status: 'draft' }, null)].map((i) => [i.state, i.bucket, i.title, i.editor, i.channel]),
    [['draft', 'drafts', 'We are hiring a barista.', 'linkedin', 'linkedin']]);
  assert.equal(fromLinkedIn(draft, queue('scheduled')).bucket, 'scheduled');
  assert.equal(fromLinkedIn(draft, queue('published')).state, 'published');
  assert.equal(fromLinkedIn(draft, queue('published', 2)).state, 'approved', 'an older approved version is never shown as this one');
  assert.equal(fromLinkedIn(draft, queue('cancelled')).state, 'approved');
  assert.equal(fromLinkedIn(draft, queue('uncertain')).bucket, 'attention');
  assert.notEqual(fromLinkedIn(draft, queue('uncertain')).state, 'published');
  assert.equal(fromLinkedIn(draft, queue('permission_required')).state, 'connection_required');
  assert.equal(fromLinkedIn({ ...draft, status: 'rejected' }, queue('scheduled')).state, 'rejected');
});

test("Library lists the owner's LinkedIn drafts and never another owner's", async () => {
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [A])).rows[0].id;
  await db.query("insert into public.mara_drafts(id,owner_user_id,conversation_id,kind,channel,title,content,social_channel,social_format,status,approval_origin) values('33333333-3333-4333-8333-333333333301',$1,$2,'linkedin_text','LinkedIn','LinkedIn text post','A owner LinkedIn words','linkedin','text','draft','user')", [A, conv]);
  const mine = await loadContentLibrary(admin, A, null);
  const theirs = await loadContentLibrary(admin, B, null);
  assert.deepEqual(mine.items.filter((i) => i.channel === 'linkedin').map((i) => [i.title, i.bucket]), [['A owner LinkedIn words', 'drafts']]);
  assert.ok(mine.items.some((i) => i.id === '22222222-2222-4222-8222-222222222201'));
  assert.equal(theirs.items.some((i) => i.channel === 'linkedin' || i.title.startsWith('A ') || i.title === 'Terrace opening'), false);
});

test('a LinkedIn draft never resolves to the Instagram post reader', async () => {
  const readers = (kind) => ({ social: async () => null, post: async () => ({ id: 'p' }), kind: async () => kind });
  assert.equal(await resolveContentDetail('x', readers('linkedin_text')), null);
  assert.equal(await resolveContentDetail('x', readers(null)), null);
  for (const kind of ['instagram_post', 'reel', 'story']) assert.deepEqual(await resolveContentDetail('x', readers(kind)), { post: { id: 'p' }, social: null });
  // Without a kind reader the existing behaviour is unchanged.
  assert.deepEqual(await resolveContentDetail('x', { social: async () => null, post: async () => ({ id: 'p' }) }), { post: { id: 'p' }, social: null });
});

test("the LinkedIn detail reads only its owner's draft and its queue state", async () => {
  const id = '33333333-3333-4333-8333-333333333301';
  assert.equal(await readDraftKind(admin, A, id), 'linkedin_text');
  assert.equal(await readDraftKind(admin, B, id), null, 'another owner sees nothing');
  const mine = await loadLinkedInDetail(admin, A, id);
  assert.deepEqual([mine.channel, mine.editor, mine.state, mine.excerpt], ['linkedin', 'linkedin', 'draft', 'A owner LinkedIn words']);
  assert.equal(await loadLinkedInDetail(admin, B, id), null);
  assert.equal(await loadLinkedInDetail(admin, A, '22222222-2222-4222-8222-222222222201'), null, 'an Instagram id is not a LinkedIn post');
});

test('the detail page and Create preview choose the view by stored kind; LinkedIn uses its own editor', () => {
  const page = source('app/app/(shell)/content/[id]/page.tsx');
  assert.match(page, /const kind = await readDraftKind\(admin, user\.id, id\)\.catch\(\(\) => undefined\);\s*if \(!kind\) notFound\(\);/);
  assert.match(page, /if \(kind === "linkedin_text"\)[\s\S]*?return <LinkedInDetail item=\{linkedin\}(?: timeZone=\{timeZone\})? \/>/);
  assert.match(page, /<ContentDetailActions id=\{item\.id\} editor="linkedin"/);
  assert.match(page, /kind: async \(\) => kind/);
  assert.match(source('lib/voom/create-draft.ts'), /kind: \(draftId\) => readDraftKind\(admin, ownerId, draftId\)/);
  assert.match(source('components/voom/content/ContentLibrary.tsx'), /<option value="linkedin">LinkedIn<\/option>/);
});

test('every ordinary Create button leads to the one Make one post screen', () => {
  assert.equal(oneOff.oneOffCreateHref(), '/app/studio');
  assert.equal(oneOff.oneOffCreateHref('reel'), '/app/studio?kind=reel');
  assert.equal(oneOff.initialOneOffKind('reel', { youtube: false }), 'reel');
  assert.equal(oneOff.initialOneOffKind('tiktok_video', { youtube: false }), 'tiktok_video');
  assert.equal(oneOff.initialOneOffKind('youtube_video', { youtube: false }), 'instagram_post', 'a link never reveals hidden YouTube');
  assert.equal(oneOff.initialOneOffKind('youtube_short', { youtube: true }), 'youtube_short');
  assert.equal(oneOff.initialOneOffKind('email', { youtube: true }), 'instagram_post');
  assert.equal(oneOff.initialOneOffKind(['reel'], { youtube: true }), 'instagram_post');
  assert.throws(() => readFileSync(new URL('../components/voom/modals/CreateContentModal.tsx', import.meta.url)), /ENOENT/, 'the old picker is gone');
  for (const file of ['components/voom/shell/Topbar.tsx', 'components/voom/today/TodayClient.tsx', 'components/voom/content/ContentLibrary.tsx',
    'app/app/(shell)/calendar/page.tsx', 'components/voom/operating/PlanWorkspace.tsx']) {
    const text = source(file);
    assert.match(text, file.endsWith('Topbar.tsx') ? /<CreateMenu/ : /oneOffCreateHref\(/, file);
    assert.doesNotMatch(text, /CreateContentModal/, file);
  }
  const menu = source('components/voom/interaction/CreateMenu.tsx');
  assert.match(menu, /href=\{oneOffCreateHref\(entry\.kind\)\}/, 'the Create menu opens the same screen');
  assert.doesNotMatch(menu, /youtube_/, 'the menu never offers hidden YouTube');
  assert.match(source('components/voom/today/TodayClient.tsx'), /oneOffCreateHref\(entry\.kind\)/);
  assert.doesNotMatch(source('components/voom/today/TodayClient.tsx'), /youtube_video/, 'Home never offers hidden YouTube');
  assert.match(source('app/app/(shell)/studio/page.tsx'), /initialKind=\{initialOneOffKind\(kind, \{ youtube \}\)\}/);
});

// ── Screen ─────────────────────────────────────────────────────────────────
async function renderCreate(youtube) {
  const { MakeOnePost } = await importApp('components/voom/create/MakeOnePost.tsx');
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  return renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() },
    h('div', { className: 'voom-shell min-h-screen bg-bg p-3 text-text' }, h(MakeOnePost, { youtube }))));
}

test('the screen asks where and what, with both buttons and accessible controls', async () => {
  const html = await renderCreate(false);
  assert.match(html, /<legend[^>]*>Where\?<\/legend>/);
  for (const label of ['Instagram', 'LinkedIn', 'TikTok']) assert.match(html, new RegExp(`type="radio"[^>]*value="${label.toLowerCase()}"`));
  assert.doesNotMatch(html, /value="youtube"|Email/);
  assert.match(html, /<label for="[^"]+"[^>]*>What is it about\?<\/label><textarea id=/);
  assert.match(html, /MARA, draft it/);
  assert.match(html, /I(’|')ll write it|I&#x27;ll write it/);
  assert.match(html, /No credits are used/);
  assert.match(html, /<button type="button"[^>]*disabled=""[^>]*>.*MARA, draft it/s, 'disabled until a topic is typed');
  assert.match(await renderCreate(true), /value="youtube"/);
  // The screen only asks MARA for words and calls the existing create routes; it never approves, schedules or publishes.
  const calls = [...source('components/voom/create/MakeOnePost.tsx').matchAll(/fetch\(([^,]+),/g)].map((m) => m[1].trim());
  assert.deepEqual(calls, ['"/api/voom/create/words"', 'request.url']);
});

test('the Create page reads only the YouTube connection id and fails closed', () => {
  const page = source('app/app/(shell)/studio/page.tsx');
  assert.match(page, /from\("youtube_connections"\)\.select\("owner_user_id"\)\.eq\("owner_user_id", user\.id\)/);
  assert.match(page, /const youtube = !error && Boolean\(data\);/);
  assert.match(page, /<MakeOnePost youtube=\{youtube\}/);
  assert.doesNotMatch(page, /createAdminClient\(|_token|select\("\*"\)/);
});

test('Make one post has no horizontal overflow on phones', async (t) => {
  const html = await documentFrom(await renderCreate(true));
  let results;
  try {
    results = await measureRenderedPages([320, 375, 430].map((width) => ({ name: `${width}px`, width, height: 900, html })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip('no Chromium available for rendered layout measurement');
    throw error;
  }
  for (const result of results) {
    assert.ok(result.documentScrollWidth <= result.innerWidth, `${result.name} document overflowed`);
    assert.deepEqual(result.overflowing, [], `${result.name}: ${JSON.stringify(result.overflowing)}`);
  }
});
