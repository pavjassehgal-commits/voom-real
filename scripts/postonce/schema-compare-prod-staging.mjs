#!/usr/bin/env node
// READ-ONLY staging-versus-Production schema comparison for the database
// objects that migrations 0095–0098 (PostOnce TikTok) depend on.
//
// Why: 0095–0098 were applied and exercised on staging only. Before they are
// applied to Production, the pre-existing objects they read, alter, trigger on
// or replicate must be proven identical on both projects. Objects CREATED (or
// renamed) by 0095–0098 exist only on staging and are excluded.
//
// Safety:
//   - The SQL below is a fixed, select-only text run inside
//     `begin transaction read only` with a statement timeout. It writes
//     nothing, reads no row data (only catalog metadata and the migration
//     ledger's version numbers), and returns md5 fingerprints, not bodies.
//   - It is sent with the Supabase CLI's `db query --remote` over HTTPS (the
//     project's Postgres ports need not be reachable). It never reads keys.
//
// Usage:
//   SUPABASE_BIN=/path/to/supabase node scripts/postonce/schema-compare-prod-staging.mjs \
//     --prod spqkkbznzxxkdtexyqzh --staging qcdpegwjofrqnfudyrqq [--out <dir>]
// Exit code: 0 = no difference in compared objects, 1 = differences, 2 = error.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REF = /^[a-z]{20}$/;

/** Pre-existing tables 0095–0098 reference (FKs, triggers, reads, locks). */
export const DEPENDENCY_TABLES = [
  "public.mara_drafts", "public.businesses", "public.post_draft_assets", "public.tiktok_publish_queue",
  "public.content_calendar_items", "public.tiktok_connections", "public.mara_conversations", "auth.users",
];
/** Pre-existing functions 0095–0098 call or mirror (plus every trigger function on the tables above). */
export const DEPENDENCY_FUNCTIONS = ["set_updated_at", "sync_approved_tiktok_draft"];

/** Every object name 0095–0098 create or rename to, read from the migration files themselves. */
export function objectsCreatedBy(sqlTexts) {
  const names = new Set();
  for (const raw of sqlTexts) {
    const sql = raw.replace(/--.*$/gm, "");
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:function|table|trigger|index|view|policy)\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)/gi)) names.add(m[1].toLowerCase());
    for (const m of sql.matchAll(/rename\s+to\s+([a-z0-9_]+)/gi)) names.add(m[1].toLowerCase());
  }
  return [...names].sort();
}

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const arr = (xs) => `array[${xs.map(lit).join(",")}]::text[]`;

/** The fixed read-only catalog query. `excluded` = objects created by 0095–0098. */
export function comparisonSql(excluded) {
  return `begin transaction read only;
set local statement_timeout = '30s';
with t as (
  select c.oid, n.nspname || '.' || c.relname as name, c.relrowsecurity as rls
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and (n.nspname || '.' || c.relname) = any(${arr(DEPENDENCY_TABLES)})
), x as (select unnest(${arr(excluded)}) as name),
fns as (
  select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as args
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname not in (select name from x) and p.proname !~ 'postonce'
    and (p.proname = any(${arr(DEPENDENCY_FUNCTIONS)})
      or p.oid in (select tg.tgfoid from pg_trigger tg join t on t.oid = tg.tgrelid where not tg.tgisinternal))
)
select json_build_object(
  'tables', (select json_object_agg(t.name, json_build_object(
      'rls', t.rls,
      -- ACLs are short role/privilege lists (no data): compared as text.
      'acl', (select coalesce(c.relacl::text, '') from pg_class c where c.oid = t.oid),
      'columns', (select json_object_agg(a.attname, format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end
                    || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''))
                  from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                  where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped),
      'constraints', (select json_object_agg(co.conname, md5(pg_get_constraintdef(co.oid)))
                  from pg_constraint co where co.conrelid = t.oid and co.conname not in (select name from x) and co.conname !~ 'postonce'),
      'indexes', (select json_object_agg(i.relname, md5(pg_get_indexdef(i.oid)))
                  from pg_index ix join pg_class i on i.oid = ix.indexrelid
                  where ix.indrelid = t.oid and i.relname not in (select name from x) and i.relname !~ 'postonce'),
      'triggers', (select json_object_agg(tg.tgname, md5(pg_get_triggerdef(tg.oid)) || case tg.tgenabled when 'O' then '' else ' enabled=' || tg.tgenabled::text end)
                  from pg_trigger tg where tg.tgrelid = t.oid and not tg.tgisinternal
                    and tg.tgname not in (select name from x) and tg.tgname !~ 'postonce'),
      -- Role OIDs differ between clusters: policies are fingerprinted by role NAME.
      'policies', (select json_object_agg(po.polname, md5(concat_ws('|', po.polcmd, po.polpermissive,
                    (select string_agg(case r when 0 then 'public' else r::regrole::text end, ',' order by 1) from unnest(po.polroles) r),
                    pg_get_expr(po.polqual, po.polrelid), pg_get_expr(po.polwithcheck, po.polrelid))))
                  from pg_policy po where po.polrelid = t.oid)
    )) from t),
  'functions', (select json_object_agg(f.proname || '(' || f.args || ')', json_build_object(
      'def', md5(pg_get_functiondef(f.oid)), 'acl', coalesce(p.proacl::text, ''), 'secdef', p.prosecdef))
    from fns f join pg_proc p on p.oid = f.oid),
  -- Staging has no migration ledger table: read it only where it exists.
  'ledger', case when to_regclass('supabase_migrations.schema_migrations') is null then null else
    (select json_agg(v::text order by v::text) from unnest(xpath('//version/text()',
      query_to_xml('select version from supabase_migrations.schema_migrations', false, false, ''))) v) end,
  'postonce_objects', (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname ~ 'postonce')
) as schema;
commit;
`;
}

/**
 * Read-only presence probe: which of `names` exist in the public schema (as a
 * relation, function or trigger). Used for checked-in migrations that have no
 * ledger row on a project, to show whether their objects were applied anyway.
 */
export function presenceSql(names) {
  return `begin transaction read only;
set local statement_timeout = '30s';
select json_build_object('present', (select coalesce(json_agg(x.name order by x.name), '[]'::json) from unnest(${arr(names)}) as x(name)
  where exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = x.name)
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = x.name)
     or exists (select 1 from pg_trigger t where not t.tgisinternal and t.tgname = x.name)
     or exists (select 1 from pg_policy po where po.polname = x.name))) as schema;
commit;
`;
}

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out); else out[key] = v;
  }
  return out;
}

/** Differences between two schema snapshots, excluding the (expected) ledger and PostOnce counts. */
export function diffSchemas(prod, staging) {
  const a = flatten({ tables: prod.tables, functions: prod.functions });
  const b = flatten({ tables: staging.tables, functions: staging.functions });
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => ({ key: k, production: a[k] ?? null, staging: b[k] ?? null }));
}

function run(bin, ref, file) {
  if (!REF.test(ref)) throw new Error(`invalid project ref: ${ref}`);
  const out = execFileSync(bin, ["db", "query", `--remote=${ref}`, "--output-format", "json", "--agent", "no", "--yes", "-f", file],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
  const json = JSON.parse(out.slice(out.indexOf("[")));
  const row = json.find((r) => r && r.schema);
  if (!row) throw new Error(`no schema row returned for ${ref}`);
  return row.schema;
}

async function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const prodRef = opt("--prod"), stagingRef = opt("--staging");
  const bin = process.env.SUPABASE_BIN || "supabase";
  if (!prodRef || !stagingRef || prodRef === stagingRef) throw new Error("usage: --prod <ref> --staging <ref> (different refs)");
  const migrations = ["0095_postonce_tiktok_provider.sql", "0096_postonce_partner_contract.sql",
    "0097_postonce_durable_media.sql", "0098_postonce_single_send_authorization.sql"]
    .map((f) => readFileSync(path.join(REPO, "supabase/migrations", f), "utf8"));
  const dir = opt("--out") ?? mkdtempSync(path.join(tmpdir(), "postonce-schema-"));
  const sqlFile = path.join(dir, "compare.sql");
  writeFileSync(sqlFile, comparisonSql(objectsCreatedBy(migrations)));
  const prod = run(bin, prodRef, sqlFile);
  const staging = run(bin, stagingRef, sqlFile);
  writeFileSync(path.join(dir, "production.json"), JSON.stringify(prod, null, 2));
  writeFileSync(path.join(dir, "staging.json"), JSON.stringify(staging, null, 2));
  const diffs = diffSchemas(prod, staging);
  // A project without a ledger table reports null (staging has none).
  const ledger = { production: prod.ledger ?? null, staging: staging.ledger ?? null };
  // Checked-in migrations before 0095 without a Production ledger row: are their objects there anyway?
  const ledgerGaps = {};
  if (Array.isArray(prod.ledger)) {
    const files = readdirSync(path.join(REPO, "supabase/migrations")).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < "0095").sort();
    for (const file of files.filter((f) => !prod.ledger.includes(f.slice(0, 4)))) {
      const names = objectsCreatedBy([readFileSync(path.join(REPO, "supabase/migrations", file), "utf8")]);
      if (!names.length) { ledgerGaps[file] = { objects: 0 }; continue; }
      const probe = path.join(dir, `presence-${file.slice(0, 4)}.sql`);
      writeFileSync(probe, presenceSql(names));
      const found = (ref) => new Set(run(bin, ref, probe).present ?? []);
      const [p, st] = [found(prodRef), found(stagingRef)];
      ledgerGaps[file] = { objects: names.length, production: p.size, staging: st.size,
        missingOnProduction: names.filter((n) => !p.has(n)) };
    }
  }
  const report = { compared: { tables: Object.keys(prod.tables ?? {}).length, functions: Object.keys(prod.functions ?? {}).length },
    postonceObjects: { production: prod.postonce_objects, staging: staging.postonce_objects }, ledger, ledgerGaps, differences: diffs };
  writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`snapshots and report: ${dir}`);
  return diffs.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => { console.error(String(error?.message ?? error)); process.exit(2); });
}
