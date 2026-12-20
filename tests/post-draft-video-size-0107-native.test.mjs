/**
 * 0107 on NATIVE PostgreSQL 17.6 (the Production major.minor), through the
 * repository's real migrations, executed as the NON-superuser `postgres`
 * owner with Supabase's default privileges — plus the real
 * refund_media_credits ledger RPC for the credit half of the hotfix.
 *
 * Opt-in: VOOM_PG17_PREFIX=<dir with node_modules/@embedded-postgres/<platform>/native/bin
 * and node_modules/pg>. Skips otherwise. Starts a throwaway cluster on a Unix
 * socket only (no TCP), deletes it after. No hosted database, network or real
 * data is involved. Production is never touched.
 *
 * Covered: incident reproduction (valid >4 MiB video rejected by Production's
 * 4 MiB base), the lift to 524288000 with image limits / YouTube / TikTok
 * exceptions and grants / RLS preserved byte-for-byte, idempotency, exact and
 * NOT VALID rollback, re-apply, cross-tenant rejection, and settled-charge
 * refunds that are exactly-once under concurrency and owner-scoped.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { SCAFFOLD, migrationSql } from "./helpers/pglite-supabase.mjs";

const PREFIX = process.env.VOOM_PG17_PREFIX;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MIGRATION = read("supabase/migrations/0107_post_draft_asset_video_size.sql");
// The rollback procedure is taken VERBATIM from the migration's own header —
// the documented procedure is exactly what gets exercised.
const headerLines = MIGRATION.split("\n");
const rbStart = headerLines.findIndex((line) => line.startsWith("--   begin;"));
const rbEnd = headerLines.findIndex((line) => line.startsWith("--   commit;"));
assert.ok(rbStart >= 0 && rbEnd > rbStart, "rollback procedure documented in the 0107 header");
const ROLLBACK = headerLines.slice(rbStart, rbEnd + 1).map((line) => line.replace(/^-- ?/, "")).join("\n");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const POST = (o, d) => `${o}/post-assets/${"a".repeat(16)}-${d}.mp4`;
const MARA_VIDEO = (o, d) => `${o}/mara-generated-videos/${"a".repeat(16)}-${d}.mp4`;
const NATIVE_VIDEO = (o, d, generation = randomUUID()) => `${o}/native-video/${d}/${generation}.mp4`;
const imagePath = (owner, draft) => `${owner}/post-assets/${"b".repeat(16)}-${draft}.png`;

const skip = !PREFIX && "set VOOM_PG17_PREFIX to run native PostgreSQL 17 validation";
let bin, dir, admin, owner;

async function connect(Client, user) {
  const client = new Client({ host: dir, port: 54331, user, database: "postgres" });
  await client.connect();
  return client;
}
const one = async (client, sql, args) => (await client.query(sql, args)).rows[0];
const rows = async (client, sql, args) => (await client.query(sql, args)).rows;

const condef = async () => {
  const defs = await rows(admin, `select conname, pg_get_constraintdef(oid) def from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%byte_size%'`);
  assert.equal(defs.length, 1, "exactly one byte_size check exists");
  return defs[0];
};
const aclSnapshot = async () => ({
  relacl: (await one(admin, `select relacl::text a from pg_class where oid = 'public.post_draft_assets'::regclass`)).a,
  policies: await rows(admin, `select policyname, roles, cmd, qual, with_check from pg_policies
    where schemaname = 'public' and tablename = 'post_draft_assets' order by policyname`),
  columns: await rows(admin, `select grantee, privilege_type from information_schema.column_privileges
    where table_name = 'post_draft_assets' order by 1, 2`),
  constraints: await rows(admin, `select conname, pg_get_constraintdef(oid) def from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and pg_get_constraintdef(oid) not like '%byte_size%'
    order by conname`),
});

const insertAsset = async (client, o, draft, { bytes, mime = "video/mp4", path, origin = "uploaded_asset" }) => {
  try {
    await client.query(`insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
      values($1,$2,$3,'v',$4,$5,$6,'uploaded')`, [o, draft, path, mime, bytes, origin]);
    return "ok";
  } catch (error) {
    return error.code === "23514" && /byte_size_check/.test(error.message) ? "byte_size_check" : `other:${error.code ?? error.message}`;
  }
};
async function seed(client, o = OWNER) {
  // auth.users is managed by the superuser (as in Production's auth schema).
  await admin.query("insert into auth.users(id) values($1) on conflict do nothing", [o]);
  const conv = (await one(client, "insert into mara_conversations(owner_user_id) values($1) returning id", [o])).id;
  return async (kind = "reel") => (await one(client, `insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,$3,'instagram','instagram',$4,'t','c',$5,'{"concept":"c"}') returning id`,
    [o, conv, kind, kind === "reel" ? "reel" : "story", new Date(Date.now() + 86_400_000).toISOString()])).id;
}

const PRODUCTION_VARIANT = `
alter table public.post_draft_assets drop constraint post_draft_assets_byte_size_check;
alter table public.post_draft_assets add constraint post_draft_assets_byte_size_check check (
  ((byte_size >= 1) AND (byte_size <= 4194304))
  or (mime_type='video/mp4' and byte_size between 1 and 268435456
      and storage_path ~ '^[a-f0-9-]{36}/youtube-uploads/[a-f0-9-]{36}[.]mp4$')
  or (mime_type='video/mp4' and byte_size between 1 and 50000000
      and storage_path ~ '^[a-f0-9-]{36}/tiktok-uploads/[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}[.]mp4$'));`;

test.before(async () => {
  if (skip) return;
  const require = createRequire(join(PREFIX, "package.json"));
  const { Client } = require("pg");
  const platform = readdirSync(join(PREFIX, "node_modules/@embedded-postgres"))[0];
  bin = join(PREFIX, "node_modules/@embedded-postgres", platform, "native/bin");
  dir = mkdtempSync(join(tmpdir(), "pg17-0107-"));
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "supabase_admin", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-p 54331 -k ${dir} -c listen_addresses=''`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  admin = await connect(Client, "supabase_admin");
  assert.match((await one(admin, "select version() as v")).v, /^PostgreSQL 17\.6/);

  await admin.query(SCAFFOLD);
  await admin.query(`create role postgres login nosuperuser createrole bypassrls;
    grant anon, authenticated, service_role to postgres;
    grant usage, create on schema public to postgres;
    grant usage on schema public to anon, authenticated, service_role;
    grant usage on schema auth to postgres; grant references, select on auth.users to postgres;`);
  // Migrations run as the superuser (as in the 0102 native harness), then
  // Production's ownership + default privileges are applied so the non-superuser
  // `postgres` owner can run the migration's DDL and fixtures.
  for (const file of readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort()) {
    if (file.endsWith(".sql") && file < "0107") await admin.query(migrationSql(file));
  }
  await admin.query(`
    do $$ declare r record; begin
      for r in select c.oid::regclass as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','S') loop
        execute format('alter table %s owner to postgres', r.t); end loop;
      for r in select p.oid::regprocedure as f from pg_proc p where p.pronamespace = 'public'::regnamespace loop
        execute format('alter function %s owner to postgres', r.f); end loop;
    end $$;
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;`);

  owner = await connect(Client, "postgres");
  await admin.query(`insert into auth.users(id) values($1),($2)`, [OWNER, OTHER]);
});

test.after(async () => {
  if (skip) return;
  for (const client of [owner, admin]) await client?.end().catch(() => {});
  try { execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" }); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the native cluster is PG17.6 with every pre-0107 migration applied", { skip }, async () => {
  const head = (await one(owner, `select f.file from unnest($1::text[]) f(file) order by f.file desc limit 1`,
    [readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f < "0107")])).file;
  assert.ok(head.startsWith("0106_"), `head is 0106, got ${head}`);
  assert.equal(await one(owner, `select count(*)::int c from pg_constraint where conrelid='public.post_draft_assets'::regclass and pg_get_constraintdef(oid) like '%byte_size%'`).then((r) => r.c), 1);
});

test("native: Production's 4 MiB incident constraint rejects a valid 4.5 MiB video until 0107 runs", { skip }, async () => {
  await owner.query(PRODUCTION_VARIANT);
  const newDraft = await seed(owner);
  const d1 = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d1, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d1) }), "byte_size_check",
    "the incident reproduces on native PostgreSQL 17.6");
  assert.equal(await insertAsset(owner, OWNER, d1, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, d1) }), "byte_size_check",
    "the old generic ceiling also applies to normal upload paths");
  const before = await aclSnapshot();
  const oldDef = (await condef()).def;

  await owner.query(MIGRATION);

  const def = await condef();
  assert.equal(def.conname, "post_draft_assets_byte_size_check");
  assert.match(def.def, /524288000/);
  assert.match(def.def, /4194304/, "Production's base preserved verbatim");
  assert.match(def.def, /youtube-uploads/);
  assert.match(def.def, /tiktok-uploads/);
  assert.equal((await one(owner, "select constraint_def def from public.post_draft_asset_size_restore")).def, oldDef, "exact pre-0107 definition captured");
  assert.deepEqual(await aclSnapshot(), before, "grants, RLS policies, column privileges and every other constraint untouched");

  assert.equal(await insertAsset(owner, OWNER, d1, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d1) }), "ok", "the 4.5 MiB MARA video attaches after 0107");
  const generic = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, generic, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, generic) }), "byte_size_check",
    "ordinary video upload remains at the 4 MiB Production ceiling");
  const d2 = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d2, { bytes: 524288000, path: MARA_VIDEO(OWNER, d2) }), "ok", "exactly 500 MiB passes only on the MARA generated path");
  const d3 = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d3, { bytes: 524288001, path: MARA_VIDEO(OWNER, d3) }), "byte_size_check", "500 MiB + 1 fails");
  const native = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, native, { bytes: 20 * 1024 * 1024, origin: "uploaded_existing", path: NATIVE_VIDEO(OWNER, native) }), "ok",
    "native MARA generation retains its 20 MiB limit");
  const nativeOver = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, nativeOver, { bytes: 20 * 1024 * 1024 + 1, origin: "uploaded_existing", path: NATIVE_VIDEO(OWNER, nativeOver) }), "byte_size_check",
    "native MARA generation remains capped at 20 MiB");
  const d4 = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d4, { bytes: 4 * 1024 * 1024 + 1, mime: "image/png", path: imagePath(OWNER, d4) }), "byte_size_check",
    "image limits preserved");
  const d5 = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d5, { bytes: 1024, mime: "image/png", path: imagePath(OWNER, d5) }), "ok");
});

test("native: 0107 is idempotent", { skip }, async () => {
  const before = (await condef()).def;
  const restoreBefore = (await one(owner, "select constraint_def def from public.post_draft_asset_size_restore")).def;
  await owner.query(MIGRATION);
  assert.equal((await condef()).def, before, "byte-identical re-run");
  assert.equal((await one(owner, "select constraint_def def from public.post_draft_asset_size_restore")).def, restoreBefore, "restore row not overwritten");
});

test("native: rollback restores the exact pre-0107 definition, then 0107 re-applies", { skip }, async () => {
  await owner.query("delete from public.post_draft_assets");
  const oldDef = (await one(owner, "select constraint_def def from public.post_draft_asset_size_restore")).def;
  await owner.query(ROLLBACK);
  assert.equal((await condef()).def, oldDef, "byte-identical restore");
  assert.equal((await one(owner, "select count(*)::int c from public.post_draft_asset_size_restore")).c, 0);
  const newDraft = await seed(owner);
  const d = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d) }), "byte_size_check",
    "MARA incident behavior returns with the rollback");
  await owner.query(MIGRATION);
  assert.match((await condef()).def, /524288000/, "re-apply works");
  assert.equal(await insertAsset(owner, OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: MARA_VIDEO(OWNER, d) }), "ok");
});

test("native: rollback with rows written under 0107 grandfathers them as NOT VALID", { skip }, async () => {
  const oldDef = (await one(owner, "select constraint_def def from public.post_draft_asset_size_restore")).def;
  const newDraft = await seed(owner);
  const big = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, big, { bytes: 524288000, path: MARA_VIDEO(OWNER, big) }), "ok");
  await owner.query(ROLLBACK);
  assert.equal((await condef()).def, `${oldDef} NOT VALID`, "restored as NOT VALID");
  assert.equal(Number((await one(owner, "select byte_size b from public.post_draft_assets where draft_id = $1", [big])).b), 524288000, "oversized row kept");
  const d = await newDraft();
  assert.equal(await insertAsset(owner, OWNER, d, { bytes: 4 * 1024 * 1024 + 512 * 1024, path: POST(OWNER, d) }), "byte_size_check",
    "new writes re-enforce the old ceiling immediately");
  await owner.query(MIGRATION);
  assert.match((await condef()).def, /524288000/, "0107 re-applies over the NOT VALID restore");

  // Once re-applied, the saved pre-0107 definition itself carries NOT VALID.
  // A second rollback must parse that suffix and preserve the original state
  // even when the rows that motivated it have been removed.
  await owner.query("delete from public.post_draft_assets");
  await owner.query(ROLLBACK);
  assert.equal((await condef()).def, `${oldDef} NOT VALID`, "the earlier NOT VALID state is restored exactly");
  await owner.query(MIGRATION);
  assert.match((await condef()).def, /524288000/, "0107 re-applies after the repeated rollback");
});

test("native: cross-tenant draft references stay rejected under the new limit", { skip }, async () => {
  const newDraft = await seed(owner);
  const otherDraft = await seed(owner, OTHER);
  const d = await newDraft();
  const foreign = await otherDraft();
  await assert.rejects(owner.query(`insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size)
    values($1,$2,$3,'v','video/mp4',1024)`, [OWNER, foreign, POST(OWNER, foreign)]), (error) => error.code === "23503",
    "the composite owner/draft FK rejects the cross-tenant write");
  assert.equal(await insertAsset(owner, OWNER, d, { bytes: 1024, path: POST(OWNER, d) }), "ok");
});

test("native: the real refund_media_credits RPC settles a charged generation exactly once, owner-scoped", { skip }, async () => {
  const id = randomUUID();
  await owner.query(`insert into mara_conversations(owner_user_id) values($1)`, [OWNER]);
  await owner.query(`insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status)
    values($1,$2,'video',40,'user_request','settled')`, [OWNER, id]);
  const status = async () => (await one(owner, "select status from voom_credit_ledger where generation_id = $1", [id])).status;
  assert.equal(await status(), "settled");

  const first = await one(owner, "select public.refund_media_credits($1::uuid,$2::text) r", [OWNER, id]);
  assert.equal(first.r.refunded, true, "the first refund applies (settled -> refunded)");
  assert.equal(await status(), "refunded");
  const second = await one(owner, "select public.refund_media_credits($1::uuid,$2::text) r", [OWNER, id]);
  assert.equal(second.r.refunded, false, "a repeated refund is a no-op — exactly once");
  assert.equal(await status(), "refunded");

  // Another owner can never refund this generation (owner-scoped WHERE).
  const cross = await one(owner, "select public.refund_media_credits($1::uuid,$2::text) r", [OTHER, id]);
  assert.equal(cross.r.refunded, false, "cross-tenant refund attempt is a no-op");
  assert.equal(await status(), "refunded");

  // Concurrency: two independent connections refund the same settled charge.
  const id2 = randomUUID();
  await owner.query(`insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status)
    values($1,$2,'video',40,'user_request','settled')`, [OWNER, id2]);
  const { Client } = createRequire(join(PREFIX, "package.json"))("pg");
  const c2 = new Client({ host: dir, port: 54331, user: "postgres", database: "postgres" });
  await c2.connect();
  try {
    const results = await Promise.all([
      one(owner, "select public.refund_media_credits($1::uuid,$2::text) r", [OWNER, id2]),
      one(c2, "select public.refund_media_credits($1::uuid,$2::text) r", [OWNER, id2]),
    ]);
    assert.equal(results.filter((r) => r.r.refunded).length, 1, "concurrent refunds across two connections: exactly one applies");
  } finally {
    await c2.end();
  }
  assert.equal((await one(owner, "select status from voom_credit_ledger where generation_id = $1", [id2])).status, "refunded");
});
