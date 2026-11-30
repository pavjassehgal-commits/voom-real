// Real-PostgreSQL harness for the E1 campaign-email suite.
//
// Creates a throwaway database on a LOCAL/CI PostgreSQL server, applies the
// Supabase compatibility bootstrap and then every repository migration in
// order (optionally stopping before a given migration), and hands out
// separate client connections for concurrency tests.
//
// Safety: refuses any host other than 127.0.0.1 / localhost / ::1 and refuses
// a URL that looks like a hosted Supabase project. Synthetic data only.

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
export const migrationsDir = path.join(repoRoot, "supabase", "migrations");

// CI sets E1_PG_REQUIRED so a missing database fails the run instead of
// silently skipping every real-PostgreSQL test.
if (process.env.E1_PG_REQUIRED === "1" && !process.env.E1_PG_URL) {
  throw new Error("E1_PG_REQUIRED is set but E1_PG_URL is missing.");
}

function loadPg() {
  // `pg` is deliberately not a repository dependency. CI installs it with
  // `npm install --no-save`; locally E1_PG_DRIVER points at a scratch install.
  const require = createRequire(import.meta.url);
  const candidates = [process.env.E1_PG_DRIVER, "pg"].filter(Boolean);
  for (const candidate of candidates) {
    try { return require(candidate); } catch { /* try next */ }
  }
  throw new Error("The `pg` driver is not available. Set E1_PG_DRIVER or install pg with --no-save.");
}

export function serverUrl() {
  const raw = process.env.E1_PG_URL;
  if (!raw) return null;
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(`E1 suite refuses non-local PostgreSQL host ${host}.`);
  }
  if (/supabase\.(co|com|net)/i.test(raw)) throw new Error("E1 suite refuses hosted Supabase URLs.");
  return url;
}

export function listMigrations() {
  return readdirSync(migrationsDir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
}

export async function createDatabase(name, { stopBefore = null, onlyThrough = null } = {}) {
  const { Client } = loadPg();
  const base = serverUrl();
  if (!base) throw new Error("E1_PG_URL is not set.");
  const admin = new Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template template0 encoding 'UTF8'`);
  await admin.end();

  const url = new URL(base.toString());
  url.pathname = `/${name}`;
  const c = new Client({ connectionString: url.toString() });
  await c.connect();
  await c.query(readFileSync(path.join(here, "supabase-compat.sql"), "utf8"));
  const applied = [];
  for (const file of listMigrations()) {
    if (stopBefore && file >= stopBefore) break;
    try {
      await c.query(readFileSync(path.join(migrationsDir, file), "utf8"));
    } catch (error) {
      await c.end();
      const e = new Error(`migration ${file} failed: ${error.message}`);
      e.migration = file;
      throw e;
    }
    applied.push(file);
    if (onlyThrough && file >= onlyThrough) break;
  }
  await c.end();
  return { url: url.toString(), applied };
}

export async function connect(url, { role = null, jwtSub = null, applicationName = "e1" } = {}) {
  const { Client } = loadPg();
  const client = new Client({ connectionString: url, application_name: applicationName });
  await client.connect();
  if (role) await client.query(`set role ${role}`);
  if (jwtSub) {
    await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: jwtSub, role: "authenticated" })]);
  }
  return client;
}

export async function applyFile(url, file) {
  const c = await connect(url);
  try {
    await c.query(readFileSync(path.join(migrationsDir, file), "utf8"));
  } finally {
    await c.end();
  }
}

export async function dropDatabase(name) {
  const { Client } = loadPg();
  const base = serverUrl();
  const admin = new Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
}

/** Resolves once `pg_locks` shows `pid` waiting on a lock (deterministic barrier). */
export async function waitUntilBlocked(observer, pid, timeoutMs = 10_000) {
  const started = Date.now();
  for (;;) {
    const { rows } = await observer.query(
      "select exists(select 1 from pg_locks where pid = $1 and not granted) as waiting",
      [pid],
    );
    if (rows[0].waiting) return;
    if (Date.now() - started > timeoutMs) throw new Error(`pid ${pid} never blocked`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
