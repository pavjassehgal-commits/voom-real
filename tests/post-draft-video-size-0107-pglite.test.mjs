/**
 * Migration 0107 (post_draft_assets video byte ceiling) against the REAL
 * migrations in PGlite:
 *
 *   - reproduces the incident constraint (Production's 4 MiB base) and proves
 *     a valid 4.5 MiB video row is rejected before 0107 and accepted after,
 *   - raises ONLY the server-controlled MARA-generated MP4 path to 524288000
 *     (GENERATED_VIDEO_MAX_BYTES / 0008 bucket limit), preserves the separate
 *     native-video 20 MiB cap, and keeps generic/user upload limits unchanged,
 *   - preserves image limits, upload restrictions and the YouTube/TikTok path
 *     exception clauses verbatim (proven byte-for-byte through the captured
 *     rollback definition), and leaves grants/RLS/column privileges and every
 *     other constraint untouched,
 *   - is idempotent, rolls back to the exact pre-0107 definition (or the same
 *     definition NOT VALID when rows written under 0107 would violate it —
 *     existing rows are never destroyed), and can be re-applied after a
 *     rollback,
 *   - also handles the repository's other historical shapes (0066/0104 with a
 *     20 MiB base, and the plain 0021 check without path exceptions),
 *   - never weakens tenant isolation: the composite owner/draft FK still
 *     rejects cross-tenant writes.
 */
import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const MIGRATION = await readFile(new URL("../supabase/migrations/0107_post_draft_asset_video_size.sql", import.meta.url), "utf8");
// The rollback procedure is taken VERBATIM from the migration's own header —
// the documented procedure is exactly what gets exercised.
const headerLines = MIGRATION.split("\n");
const rbStart = headerLines.findIndex((line) => line.startsWith("--   begin;"));
const rbEnd = headerLines.findIndex((line) => line.startsWith("--   commit;"));
assert.ok(rbStart >= 0 && rbEnd > rbStart, "rollback procedure documented in the 0107 header");
const ROLLBACK = headerLines.slice(rbStart, rbEnd + 1).map((line) => line.replace(/^-- ?/, "")).join("\n");
const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const TT = (o, a, b, c) => `${o}/tiktok-uploads/${a}/${b}/${c}.mp4`;
const POST = (o, d) => `${o}/post-assets/${"a".repeat(16)}-${d}.mp4`;
const MARA_VIDEO = (o, d) => `${o}/mara-generated-videos/${"a".repeat(16)}-${d}.mp4`;
const NATIVE_VIDEO = (o, d, generation = randomUUID()) => `${o}/native-video/${d}/${generation}.mp4`;

let db, applied;
before(async () => { ({ db, applied } = await createSupabaseLite({ stopBefore: "0107" })); });
after(() => db?.close());
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const exec = (sql) => db.exec(sql);

const condef = async () => {
  const defs = await rows(`select conname, pg_get_constraintdef(oid) def from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%byte_size%'`);
  assert.equal(defs.length, 1, "exactly one byte_size check exists");
  return defs[0];
};
const aclSnapshot = async () => ({
  relacl: (await one(`select relacl::text a from pg_class where oid = 'public.post_draft_assets'::regclass`)).a,
  policies: await rows(`select policyname, roles, cmd, qual, with_check from pg_policies
    where schemaname = 'public' and tablename = 'post_draft_assets' order by policyname`),
  columns: await rows(`select grantee, privilege_type from information_schema.column_privileges
    where table_name = 'post_draft_assets' order by 1, 2`),
  constraints: await rows(`select conname, pg_get_constraintdef(oid) def from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and pg_get_constraintdef(oid) not like '%byte_size%'
    order by conname`),
});
async function seed(owner = OWNER) {
  await db.query("insert into auth.users(id) values($1) on conflict do nothing", [owner]);
  const conv = (await one("insert into mara_conversations(owner_user_id) values($1) returning id", [owner])).id;
  return async (kind = "reel") => (await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,$3,'instagram','instagram',$4,'t','c',$5,'{"concept":"c"}') returning id`,
    [owner, conv, kind, kind === "reel" ? "reel" : "story", new Date(Date.now() + 86_400_000).toISOString()])).id;
}
const insertAsset = async (owner, draft, { bytes, mime = "video/mp4", path, origin = "uploaded_asset" }) => {
  try {
    await db.query(`insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
      values($1,$2,$3,'v',$4,$5,$6,'uploaded')`, [owner, draft, path, mime, bytes, origin]);
    return "ok";
  } catch (error) {
    return error.code === "23514" && /byte_size_check/.test(error.message) ? "byte_size_check" : `other:${error.code ?? error.message}`;
  }
};
const imagePath = (owner, draft) => `${owner}/post-assets/${"b".repeat(16)}-${draft}.png`;

const PRODUCTION_VARIANT = `
alter table public.post_draft_assets drop constraint post_draft_assets_byte_size_check;
alter table public.post_draft_assets add constraint post_draft_assets_byte_size_check check (
  ((byte_size >= 1) AND (byte_size <= 4194304))
  or (mime_type='video/mp4' and byte_size between 1 and 268435456
      and storage_path ~ '^[a-f0-9-]{36}/youtube-uploads/[a-f0-9-]{36}[.]mp4$')
  or (mime_type='video/mp4' and byte_size between 1 and 50000000
      and storage_path ~ '^[a-f0-9-]{36}/tiktok-uploads/[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}[.]mp4$'));`;
const REPO_0104_VARIANT = `
alter table public.post_draft_assets drop constraint post_draft_assets_byte_size_check;
alter table public.post_draft_assets add constraint post_draft_assets_byte_size_check check (
  ((byte_size >= 1) AND (byte_size <= 20971520))
  or (mime_type='video/mp4' and byte_size between 1 and 268435456
      and storage_path ~ '^[a-f0-9-]{36}/youtube-uploads/[a-f0-9-]{36}[.]mp4$')
  or (mime_type='video/mp4' and byte_size between 1 and 50000000
      and storage_path ~ '^[a-f0-9-]{36}/tiktok-uploads/[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}[.]mp4$'));`;
const PLAIN_0021_VARIANT = `
alter table public.post_draft_assets drop constraint post_draft_assets_byte_size_check;
alter table public.post_draft_assets add constraint post_draft_assets_byte_size_check
  check (byte_size between 1 and 20971520);`;

test("0107 is held back until every earlier migration has applied", () => {
  assert.ok(applied.some((f) => f.startsWith("0106_")), "0106 applied");
  assert.equal(applied.at(-1).startsWith("0106_"), true, "0107 itself is pending (stopBefore)");
});

test("Production's 4 MiB incident constraint rejects a valid 4.5 MiB video until 0107 runs", async () => {
  await exec(PRODUCTION_VARIANT);
  const newDraft = await seed();
  const d1 = await newDraft();
  const d2 = await newDraft();
  assert.equal(await insertAsset(OWNER, d1, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d1) }), "byte_size_check",
    "the incident: a valid MARA MP4 over 4 MiB is rejected on attach");
  assert.equal(await insertAsset(OWNER, d2, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, d2) }), "byte_size_check",
    "ordinary user-upload paths remain under the captured generic ceiling");
  assert.equal(await insertAsset(OWNER, d2, { bytes: 4 * 1024 * 1024, path: POST(OWNER, d2) }), "ok", "at-or-under 4 MiB still passes");

  const before = await aclSnapshot();
  const oldDef = (await condef()).def;

  await exec(MIGRATION);

  const afterDef = await condef();
  assert.equal(afterDef.conname, "post_draft_assets_byte_size_check", "constraint name preserved");
  assert.match(afterDef.def, /524288000/, "the application video limit is now allowed");
  assert.match(afterDef.def, /4194304/, "the previous Production base is preserved verbatim as a disjunct");
  assert.match(afterDef.def, /youtube-uploads/, "the YouTube path exception clause is preserved");
  assert.match(afterDef.def, /tiktok-uploads/, "the TikTok path exception clause is preserved");

  const restore = await one("select conname, constraint_def def from public.post_draft_asset_size_restore");
  assert.equal(restore.conname, "post_draft_assets_byte_size_check");
  assert.equal(restore.def, oldDef, "the exact pre-0107 definition is captured for rollback");

  const now = await aclSnapshot();
  assert.deepEqual(now, before, "0107 changes only the byte_size check: grants, RLS policies, column privileges and every other constraint are untouched");

  // Behavior after 0107: only the server-generated namespaces get the wider
  // ceilings; generic/manual upload paths retain the original Production cap.
  assert.equal(await insertAsset(OWNER, d1, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d1) }), "ok",
    "the previously rejected 4.5 MiB MARA video now attaches");
  const generic = await newDraft();
  assert.equal(await insertAsset(OWNER, generic, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, generic) }), "byte_size_check",
    "ordinary video uploads retain the 4 MiB database ceiling");
  const d3 = await newDraft();
  assert.equal(await insertAsset(OWNER, d3, { bytes: 524288000, path: MARA_VIDEO(OWNER, d3) }), "ok", "exactly the app's 500 MiB generated-video limit passes");
  const d4 = await newDraft();
  assert.equal(await insertAsset(OWNER, d4, { bytes: 524288001, path: MARA_VIDEO(OWNER, d4) }), "byte_size_check", "one byte over the app limit still fails");
  const native = await newDraft();
  assert.equal(await insertAsset(OWNER, native, { bytes: 20 * 1024 * 1024, path: NATIVE_VIDEO(OWNER, native), origin: "uploaded_existing" }), "ok",
    "native MARA generation retains its existing 20 MiB cap");
  const nativeOver = await newDraft();
  assert.equal(await insertAsset(OWNER, nativeOver, { bytes: 20 * 1024 * 1024 + 1, path: NATIVE_VIDEO(OWNER, nativeOver), origin: "uploaded_existing" }), "byte_size_check",
    "native MARA output remains capped at 20 MiB");
  const d5 = await newDraft();
  assert.equal(await insertAsset(OWNER, d5, { bytes: 4 * 1024 * 1024 + 1, mime: "image/png", path: imagePath(OWNER, d5) }), "byte_size_check",
    "image limits are preserved exactly (still the pre-0107 ceiling)");
  const d6 = await newDraft();
  assert.equal(await insertAsset(OWNER, d6, { bytes: 1024, mime: "image/png", path: imagePath(OWNER, d6) }), "ok", "small images unaffected");
  const d7 = await newDraft();
  const ttResult = await insertAsset(OWNER, d7, { bytes: 40 * 1024 * 1024, path: TT(OWNER, randomUUID(), randomUUID(), randomUUID()) });
  assert.ok(ttResult === "ok" || ttResult === "other:P0001", `the byte ceiling accepts the TikTok path (got ${ttResult})`);
  if (ttResult !== "ok") {
    // The preserved 0104 upload-session guard rejects an unregistered path —
    // proof the byte check itself let the 40 MiB row through.
    const guard = await rows(`select tgname from pg_trigger where tgrelid = 'public.post_draft_assets'::regclass and tgname = 'tiktok_upload_asset_guard'`);
    assert.equal(guard.length, 1, "the TikTok upload-session guard trigger is preserved");
  }
});

test("0107 is idempotent: a second run changes nothing", async () => {
  const defBefore = (await condef()).def;
  const restoreBefore = await one("select constraint_def def from public.post_draft_asset_size_restore");
  await exec(MIGRATION);
  assert.equal((await condef()).def, defBefore, "byte-identical after re-run");
  assert.equal((await one("select constraint_def def from public.post_draft_asset_size_restore")).def, restoreBefore.def,
    "the original captured definition is not overwritten by a no-op re-run");
});

test("the documented rollback restores the exact pre-0107 definition and behavior", async () => {
  // No rows above the old ceiling: the restore must be byte-identical.
  await exec("delete from public.post_draft_assets");
  const oldDef = (await one("select constraint_def def from public.post_draft_asset_size_restore")).def;
  await exec(ROLLBACK);
  const def = await condef();
  assert.equal(def.def, oldDef, "byte-identical restore of Production's actual constraint");
  assert.equal((await one("select count(*)::int c from public.post_draft_asset_size_restore")).c, 0, "restore row consumed");
  const newDraft = await seed();
  const d = await newDraft();
  assert.equal(await insertAsset(OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d) }), "byte_size_check",
    "the MARA incident behavior returns with the rollback (as expected)");

  // ... and 0107 can be applied again afterwards.
  await exec(MIGRATION);
  assert.match((await condef()).def, /524288000/);
  assert.equal((await one("select constraint_def def from public.post_draft_asset_size_restore")).def, oldDef, "re-apply captures the same original");
  assert.equal(await insertAsset(OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d) }), "ok", "generated video works again after re-apply");
});

test("rollback with rows written under 0107 grandfathers them as NOT VALID instead of failing or deleting", async () => {
  const oldDef = (await one("select constraint_def def from public.post_draft_asset_size_restore")).def;
  const newDraft = await seed();
  const big = await newDraft();
  assert.equal(await insertAsset(OWNER, big, { bytes: 524288000, path: MARA_VIDEO(OWNER, big) }), "ok");
  await exec(ROLLBACK);
  const def = (await condef()).def;
  assert.equal(def, `${oldDef} NOT VALID`, "the old definition restored as NOT VALID (grandfathered rows)");
  assert.equal((await one("select byte_size b from public.post_draft_assets where draft_id = $1", [big])).b, 524288000,
    "the existing oversized row is never deleted or failed");
  const d = await newDraft();
  assert.equal(await insertAsset(OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, d) }), "byte_size_check",
    "new writes immediately re-enforce the pre-0107 ceiling");
  await exec(MIGRATION);
  assert.match((await condef()).def, /524288000/, "0107 re-applies cleanly after the NOT VALID rollback");

  // Re-applying captures a pre-existing NOT VALID definition. Rollback again
  // both handles that suffix syntactically and preserves its catalog state,
  // even after all rows above the old ceiling have been removed.
  await exec("delete from public.post_draft_assets");
  await exec(ROLLBACK);
  assert.equal((await condef()).def, `${oldDef} NOT VALID`, "an originally NOT VALID check stays NOT VALID on rollback");
  await exec(MIGRATION);
  assert.match((await condef()).def, /524288000/, "the migration can be re-applied after the repeated rollback");
});

test("the repository's 0066/0104 shape (20 MiB base + path exceptions) is raised for video only", async () => {
  await exec("delete from public.post_draft_assets");
  await exec(REPO_0104_VARIANT);
  await exec("delete from public.post_draft_asset_size_restore");
  const repoDef = (await condef()).def;
  await exec(MIGRATION);
  const def = (await condef()).def;
  assert.match(def, /524288000/);
  assert.match(def, /20971520/, "the 20 MiB base is preserved verbatim");
  assert.match(def, /youtube-uploads/);
  assert.match(def, /tiktok-uploads/);
  assert.equal((await one("select constraint_def def from public.post_draft_asset_size_restore")).def, repoDef);

  const newDraft = await seed();
  const over20 = await newDraft();
  assert.equal(await insertAsset(OWNER, over20, { bytes: 30 * 1024 * 1024, path: MARA_VIDEO(OWNER, over20) }), "ok", "a 30 MiB MARA video attaches");
  const generic21 = await newDraft();
  assert.equal(await insertAsset(OWNER, generic21, { bytes: 21 * 1024 * 1024, path: POST(OWNER, generic21) }), "byte_size_check",
    "ordinary video uploads retain the 20 MiB historical ceiling");
  const img21 = await newDraft();
  assert.equal(await insertAsset(OWNER, img21, { bytes: 21 * 1024 * 1024, mime: "image/png", path: imagePath(OWNER, img21) }), "byte_size_check",
    "the image limit (20 MiB) is preserved");
  const img20 = await newDraft();
  assert.equal(await insertAsset(OWNER, img20, { bytes: 20 * 1024 * 1024, mime: "image/png", path: imagePath(OWNER, img20) }), "ok");
});

test("the plain 0021 shape without path exceptions is also handled", async () => {
  await exec("delete from public.post_draft_assets");
  await exec(PLAIN_0021_VARIANT);
  await exec("delete from public.post_draft_asset_size_restore");
  const plainDef = (await condef()).def;
  await exec(MIGRATION);
  const def = (await condef()).def;
  assert.match(def, /524288000/);
  assert.match(def, /20971520/);
  assert.equal((await one("select constraint_def def from public.post_draft_asset_size_restore")).def, plainDef,
    "a definition without YouTube/TikTok clauses is captured and wrapped as-is");

  const newDraft = await seed();
  const d = await newDraft();
  assert.equal(await insertAsset(OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d) }), "ok", "generated video over 4 MiB attaches");
  const generic = await newDraft();
  assert.equal(await insertAsset(OWNER, generic, { bytes: 21 * 1024 * 1024, path: POST(OWNER, generic) }), "byte_size_check",
    "ordinary video upload retains the 20 MiB cap");
  const img = await newDraft();
  assert.equal(await insertAsset(OWNER, img, { bytes: 21 * 1024 * 1024, mime: "image/png", path: imagePath(OWNER, img) }), "byte_size_check",
    "image limit preserved");
});

test("another tenant's draft can never be referenced under the new limit", async () => {
  const newDraft = await seed();
  const otherDraft = await seed(OTHER);
  const d = await newDraft();
  const foreignDraft = await otherDraft();
  try {
    await db.query(`insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size)
      values($1,$2,$3,'v','video/mp4',$4)`, [OWNER, foreignDraft, POST(OWNER, foreignDraft), 1024]);
    assert.fail("cross-tenant draft reference must be rejected");
  } catch (error) {
    assert.equal(error.code, "23503", "the (draft_id, owner_user_id) FK still rejects cross-tenant writes");
  }
  assert.equal(await insertAsset(OWNER, d, { bytes: 1024, path: POST(OWNER, d) }), "ok", "the owner's own write works");
});
