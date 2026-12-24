// Google Connect races on native PostgreSQL (opt-in, local only, synthetic data):
// the same approval from many tabs, and approvals racing every way an account can change.
//   VOOM_PG_MODULES=/dir-with-embedded-postgres-and-pg node scripts/stress/google-connect-native.mjs
// Exits 1 on any violation. Not part of `npm test`. Its database folder is left in the
// system temporary directory (the path is printed).
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

if (!process.env.VOOM_PG_MODULES) { console.error("Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed."); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, "package.json"));
const EmbeddedPostgres = req("embedded-postgres").default ?? req("embedded-postgres");
const { Pool } = req("pg");
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
// The Auth tables exactly as the database test declares them, without its sample accounts.
const auth = /create role anon;[\s\S]*?create table auth\.mfa_factors[^;]*;/.exec(read("tests/google-connect-database.test.mjs"))[0]
  + "create table auth.identities(user_id uuid,provider text,provider_id text);";
const dir = mkdtempSync(path.join(tmpdir(), "voom-google-pg-")), port = 55474;
const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "local-only", port, persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
let failures = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : ` ${detail}`}`); if (!ok) failures++; };
await pg.initialise(); await pg.start();
const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", password: "local-only", database: "postgres", max: 16 });
pool.on("error", () => {});
const q = async (sql, args) => (await pool.query(sql, args)).rows;
const hex = (text) => createHash("sha256").update(text).digest("hex");
try {
  await pool.query(auth);
  await pool.query(read("supabase/migrations/0091_google_only_admission.sql"));
  await pool.query(read("supabase/migrations/0094_google_self_service_connect.sql"));
  const account = async () => {
    const a = { id: randomUUID(), session: randomUUID(), fresh: randomUUID(), request: randomUUID(), subject: `google-${randomUUID()}` };
    a.email = `${a.id}@example.invalid`;
    await q("insert into auth.users(id,email) values($1,$2)", [a.id, a.email]);
    await q("insert into auth.identities values($1::uuid,'email',$1::uuid::text)", [a.id]);
    await q("insert into auth.sessions(id,user_id) values($1,$2)", [a.session, a.id]);
    return a;
  };
  const call = (a, action, extra = {}) => {
    const args = { p_action: action, p_user: a.id, p_session: a.session, p_request: a.request, p_binding: "a".repeat(64), p_nonce: "b".repeat(64),
      p_password_session: a.fresh, p_google_subject: a.subject, p_google_email_hash: hex(a.email), p_google_issued_at: new Date().toISOString(),
      p_google_token_hash: hex(a.request), p_google_client_id: "test.apps.googleusercontent.com", p_google_key_id: "test-key", ...extra };
    return q(`select public.voom_google_connect(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(",")}) r`, Object.values(args));
  };
  const ready = async (a) => {
    await call(a, "begin");
    await q("insert into auth.sessions(id,user_id) values($1,$2)", [a.fresh, a.id]);
    await q("insert into auth.mfa_amr_claims values($1,'password')", [a.fresh]);
    await call(a, "password");
  };
  const approvals = async (a) => (await q("select count(*)::int n from voom_google_private.ownership_approvals where user_id=$1 and revoked_at is null", [a.id]))[0].n;
  const ROUNDS = 25;

  let bad = 0;
  const errors = new Map();
  for (let i = 0; i < ROUNDS; i++) {
    const a = await account(); await ready(a);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => call(a, "approve")));
    for (const r of results) if (r.status === "rejected") errors.set(r.reason.message, (errors.get(r.reason.message) ?? 0) + 1);
    if (await approvals(a) !== 1 || !results.some((r) => r.status === "fulfilled")) bad++;
  }
  check(!bad, `A  ${ROUNDS} accounts x 6 simultaneous approvals: exactly one approval each`, `${bad} ${JSON.stringify([...errors])}`);

  for (const [name, change] of [
    ["the account's email changes", (a) => q("update auth.users set email='moved-'||email where id=$1", [a.id])],
    ["its password changes", (a) => q("update auth.users set encrypted_password='other' where id=$1", [a.id])],
    ["its sessions expire", (a) => q("update auth.sessions set not_after=now()-interval '1 minute' where user_id=$1", [a.id])],
  ]) {
    bad = 0;
    for (let i = 0; i < ROUNDS; i++) {
      const a = await account(); await ready(a); await change(a);
      const [r] = await Promise.allSettled([call(a, "approve")]);
      if (r.status === "fulfilled" || await approvals(a) !== 0) bad++;
      const b = await account(); await ready(b);
      await Promise.allSettled([call(b, "approve"), change(b)]);
      if (await approvals(b) > 1) bad++;
    }
    check(!bad, `B  when ${name} first, approval is refused; racing it never approves twice`, String(bad));
  }

  bad = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const a = await account(), b = await account(); await ready(a); await ready(b);
    const cross = await Promise.allSettled([call(a, "approve", { p_request: b.request }), call(a, "approve", { p_session: b.session }),
      call(b, "approve", { p_google_email_hash: hex(a.email) }), call(a, "approve", { p_user: b.id })]);
    if (cross.some((r) => r.status === "fulfilled") || await approvals(a) || await approvals(b)) bad++;
  }
  check(!bad, `C  ${ROUNDS} pairs: nobody's request, session or Google address can approve another account`, String(bad));
  const [counts] = await q("select (select count(*)::int from auth.users) users,(select count(distinct user_id)::int from auth.identities) with_identity,(select count(*)::int from auth.identities) identities");
  check(counts.users === counts.with_identity && counts.users === counts.identities, "D  no account or sign-in identity was added, moved or removed", JSON.stringify(counts));
} catch (error) { failures++; console.error("FAIL  script error", error); } finally {
  await pool.end().catch(() => {}); await pg.stop().catch(() => {});
}
console.log(failures ? `${failures} failure(s)` : "all races held", `· database folder: ${dir}`);
process.exit(failures ? 1 : 0);
