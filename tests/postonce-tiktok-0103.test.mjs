// Migration 0103 (audited public PostOnce TikTok posting): generated files are
// current; the ONLY change from 0098 is the settings condition; forward and
// rollback on PGlite. Real PostgreSQL 17.6 coverage (Production's role model,
// 0101 + 0102 history, schema-wide byte comparison) lives in
// scripts/postonce/0103-real-postgres-migration.mjs.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { HASHES } from '../scripts/postonce/build-0103.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const M0098 = read('supabase/migrations/0098_postonce_single_send_authorization.sql');
const M0103 = read('supabase/migrations/0103_postonce_public_send_authorization.sql');
const ROLLBACK = read('supabase/rollbacks/0103_postonce_public_send_authorization.sql');
const FNS = ['grant_postonce_tiktok_send_authorization', 'begin_postonce_tiktok_send'];
const fnText = (sql, name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?end \\$\\$;`))[0];
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');
const prosrc = (fn) => fn.match(/ as \$\$([\s\S]*)\$\$;$/)[1];

test('0103 files are exactly what the builder generates from 0098', () => {
  execFileSync(process.execPath, [new URL('../scripts/postonce/build-0103.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' });
});

test('0103 replaces ONLY the private-only settings condition, and only in the two functions that had it', () => {
  for (const name of FNS) {
    const [old, neu] = [fnText(M0098, name), fnText(M0103, name)];
    const oldLines = old.split('\n'), newLines = neu.split('\n');
    const removed = oldLines.filter((l) => !newLines.includes(l));
    const added = newLines.filter((l) => !oldLines.includes(l));
    assert.deepEqual(removed, [
      "    or q.privacy_level is distinct from 'SELF_ONLY'",
      '    or q.disable_comment is not true or q.disable_duet is not true or q.disable_stitch is not true',
      '    or q.brand_content_toggle is not false or q.brand_organic_toggle is not false then',
    ], name);
    assert.deepEqual(added, [
      '    -- 0103 (audited public posting): every setting explicit and valid; nothing defaults.',
      '    or q.privacy_level is null',
      "    or q.privacy_level not in ('PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY')",
      '    or q.disable_comment is null or q.disable_duet is null or q.disable_stitch is null',
      '    or q.brand_content_toggle is null or q.brand_organic_toggle is null or q.is_aigc is null',
      "    or (q.brand_content_toggle and q.privacy_level = 'SELF_ONLY') then",
    ], name);
    // The rollback restores 0098's text verbatim.
    assert.equal(fnText(ROLLBACK, name), old, `${name} rollback body`);
  }
  // No other function, table, policy or grant is defined by 0103.
  const defined = [...M0103.matchAll(/create or replace function public\.(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(defined, FNS);
  assert.doesNotMatch(M0103, /\b(create|alter|drop) (table|policy|index|trigger|view|role)\b/i);
  // Outside the two bodies (verified above to be 0098's apart from the condition), nothing else is stated.
  const outside = FNS.reduce((sql, name) => sql.replace(fnText(M0103, name), ''), M0103);
  assert.doesNotMatch(outside, /\bbusinesses\b|instagram|security invoker|to (anon|authenticated|public)\b/i,
    '0103 must not touch 0101 (businesses privileges), 0102 (Instagram) or widen any grant');
  for (const name of FNS) assert.match(fnText(M0103, name), /security definer set search_path = ''/);
  assert.deepEqual([...M0103.matchAll(/^grant .*$/gm)].map((m) => m[0]), [
    'grant execute on function public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text) to service_role;',
    'grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;',
  ]);
  // Guard hashes are the md5(prosrc) PostgreSQL computes (verified live, read-only, on staging and Production 2026-12-14).
  for (const name of FNS) {
    assert.equal(md5(prosrc(fnText(M0098, name))), HASHES.hash0098[name]);
    assert.equal(md5(prosrc(fnText(M0103, name))), HASHES.hash0103[name]);
    assert.ok(M0103.includes(HASHES.hash0098[name]) && ROLLBACK.includes(HASHES.hash0103[name]));
  }
});

test('PGlite: 0103 forward then rollback — definitions, privileges and the stop are exactly 0098\'s again', async () => {
  const pre = await createSupabaseLite({ stopBefore: '0103' });
  // Up to and including 0103: 0105 later replaces begin_postonce_tiktok_send (see the next test).
  const { db: x } = await createSupabaseLite({ stopBefore: '0104' });
  const defs = async (on) => (await on.query(`select p.proname, md5(p.prosrc) h, pg_get_functiondef(p.oid) def, coalesce(p.proacl::text,'') acl
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) order by 1`, [FNS])).rows;
  const all = async (on) => (await on.query(`select p.oid::regprocedure::text s, md5(p.prosrc) h, coalesce(p.proacl::text,'') acl
    from pg_proc p where p.pronamespace = 'public'::regnamespace and not (p.proname = any($1)) order by 1`, [FNS])).rows;
  const bizAcl = async (on) => (await on.query("select coalesce(relacl::text,'') a from pg_class where oid='public.businesses'::regclass")).rows[0].a;
  try {
    const [before, after] = [await defs(pre.db), await defs(x)];
    assert.deepEqual(Object.fromEntries(before.map((r) => [r.proname, r.h])), HASHES.hash0098);
    assert.deepEqual(Object.fromEntries(after.map((r) => [r.proname, r.h])), HASHES.hash0103);
    assert.deepEqual(after.map((r) => r.acl), before.map((r) => r.acl), 'privileges unchanged by 0103');
    assert.deepEqual(await all(x), await all(pre.db), 'every other function unchanged by 0103');
    assert.equal(await bizAcl(x), await bizAcl(pre.db));

    await x.exec(ROLLBACK);
    const rolled = await defs(x);
    assert.deepEqual(rolled.map((r) => r.def), before.map((r) => r.def), 'definitions byte-identical to 0098');
    assert.deepEqual(rolled.map((r) => r.acl), before.map((r) => r.acl), 'privileges identical to 0098');
    assert.deepEqual(await all(x), await all(pre.db));
    assert.equal((await x.query('select engaged from postonce_tiktok_emergency_stop')).rows[0].engaged, true);

    // Rolling back twice is refused (drift guard): the bodies are no longer 0103's.
    await assert.rejects(x.exec(ROLLBACK), /postonce_0103_rollback_drift/);
    await x.exec('rollback');
    // Forward again from 0098 succeeds; applying 0103 twice is refused (its guard expects 0098).
    await x.exec(M0103);
    assert.deepEqual((await defs(x)).map((r) => r.def), after.map((r) => r.def));
    await assert.rejects(x.exec(M0103), /postonce_0103_unexpected_definition/);
  } finally {
    await x.close();
    await pre.db.close();
  }
});

test('0105 kept every 0103 safeguard: its replacement contains the whole one-shot path, line for line and in order', () => {
  const later = fnText(read('supabase/migrations/0105_postonce_customer_release.sql'), 'begin_postonce_tiktok_send').split('\n').map((l) => l.trim());
  const start = later.indexOf("if q.id is null or a.owner_user_id <> p_owner or a.draft_id <> q.draft_id");
  assert.ok(start > 0);
  const own = fnText(M0103, 'begin_postonce_tiktok_send').split('\n').map((l) => l.trim());
  assert.deepEqual(later.slice(start), own.slice(own.indexOf(later[start])), 'the one-shot authorization path is unchanged');
});

test('PGlite: 0103 refuses to apply while the emergency stop is released', async () => {
  const pre = await createSupabaseLite({ stopBefore: '0103' });
  try {
    await pre.db.query("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
    await assert.rejects(pre.db.exec(M0103), /postonce_0103_requires_engaged_stop/);
    const h = (await pre.db.query(`select proname, md5(prosrc) h from pg_proc where pronamespace='public'::regnamespace and proname = any($1)`, [FNS])).rows;
    assert.deepEqual(Object.fromEntries(h.map((r) => [r.proname, r.h])), HASHES.hash0098, 'nothing changed');
  } finally {
    await pre.db.close();
  }
});
