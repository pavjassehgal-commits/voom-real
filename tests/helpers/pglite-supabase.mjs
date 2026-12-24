/**
 * Embedded-Postgres harness: a real PGlite (PostgreSQL on WASM) database with
 * the repository's actual Supabase migrations applied in filename order
 * (the Supabase apply order).
 *
 * A minimal Supabase scaffold is created first so the unmodified migration
 * files apply verbatim:
 *   - auth schema with auth.users and auth.uid() (returns the JWT subject
 *     claim when a request is authenticated, NULL otherwise — same shape as
 *     the Supabase runtime);
 *   - storage.buckets (inserted by 0006/0008, updated by later migrations);
 *   - the anon / authenticated / service_role roles the migrations grant to.
 *
 * One Supabase-only statement is stubbed: `create extension "pgcrypto"` is
 * stripped because PGlite ships no contrib extensions — and nothing depends
 * on the extension, since gen_random_uuid() is a core function in
 * PostgreSQL 13+ (PGlite runs 18) and no pgcrypto function is ever called.
 *
 * Tests run as the superuser, which bypasses RLS and grants exactly like
 * Supabase's service_role path that the campaign build RPC runs under.
 */
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

export const SCAFFOLD = `
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  encrypted_password text,
  raw_app_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
-- The real Supabase Auth columns and tables the Google admission/connect
-- migrations (0091/0094) read; nullable so existing fixtures are unchanged.
alter table auth.users
  add column if not exists encrypted_password text,
  add column if not exists raw_app_meta_data jsonb,
  add column if not exists email_confirmed_at timestamptz,
  add column if not exists email_change text,
  add column if not exists banned_until timestamptz,
  add column if not exists deleted_at timestamptz,
  add column if not exists is_anonymous boolean not null default false,
  add column if not exists is_sso_user boolean not null default false;
create table if not exists auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  created_at timestamptz not null default now(),
  not_after timestamptz
);
create table if not exists auth.identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  provider text not null,
  provider_id text not null
);
create table if not exists auth.mfa_amr_claims (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  authentication_method text not null
);
create or replace function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin;
  end if;
  -- The data API's login role. Real projects always have it; 0118 configures it.
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
  -- Supabase's Auth role. Real projects always have it; 0091/0094 grant the
  -- Google admission hook to it, so suites that apply every migration need it.
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin;
  end if;
end
$$;
`;

/** The migration file contents, with the stubbed extension statement removed. */
export function migrationSql(name) {
  const raw = readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");
  return raw.replace(/^\s*create extension[^\n]*$/gim, "");
}

/**
 * Creates a fresh embedded database with every file in supabase/migrations
 * applied, in filename order. Returns the db plus the applied file names.
 *
 * `stopBefore` holds back every migration whose name sorts at or after it, so a
 * test can write rows in the shape an EARLIER production schema produced and
 * then apply the later migration through `applyPending()` — the only way to
 * prove a migration's backfill really is deterministic and non-destructive.
 */
export async function createSupabaseLite({ stopBefore = null } = {}) {
  const db = new PGlite();
  await db.exec(SCAFFOLD);
  const applied = [];
  const pending = [];
  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    if (!file.endsWith(".sql")) continue;
    if (stopBefore && file >= stopBefore) { pending.push(file); continue; }
    await db.exec(migrationSql(file));
    applied.push(file);
  }
  return {
    db,
    applied,
    /**
     * Applies the migrations held back by `stopBefore`, in order. With `before`,
     * applies only those whose name sorts before it and keeps the rest pending,
     * so a test can isolate one migration from every later one.
     */
    async applyPending(before = null) {
      const now = before ? pending.filter((file) => file < before) : pending.slice();
      pending.splice(0, now.length);
      for (const file of now) {
        await db.exec(migrationSql(file));
        applied.push(file);
      }
      return applied;
    },
  };
}
