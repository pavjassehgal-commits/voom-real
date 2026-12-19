// Generates supabase/migrations/0103_postonce_public_send_authorization.sql and
// supabase/rollbacks/0103_postonce_public_send_authorization.sql from the 0098
// migration's EXACT bytes. The only difference between a 0098 function and its
// 0103 replacement is the private-only settings condition (and its comment); a
// self-check below fails the build otherwise.
//   node scripts/postonce/build-0103.mjs          (writes both files)
//   node scripts/postonce/build-0103.mjs --check  (exit 1 if either file is stale)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const M0098 = readFileSync(`${repo}/supabase/migrations/0098_postonce_single_send_authorization.sql`, 'utf8');
const OUT_M = `${repo}/supabase/migrations/0103_postonce_public_send_authorization.sql`;
const OUT_R = `${repo}/supabase/rollbacks/0103_postonce_public_send_authorization.sql`;

const SIGNATURES = {
  grant_postonce_tiktok_send_authorization: 'public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text)',
  begin_postonce_tiktok_send: 'public.begin_postonce_tiktok_send(uuid, uuid, uuid)',
};

function extract(name) {
  const start = M0098.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`missing ${name}`);
  const end = M0098.indexOf('end $$;', start);
  if (end < 0) throw new Error(`no end ${name}`);
  if (M0098.indexOf(`create or replace function public.${name}(`, start + 1) >= 0) throw new Error(`${name} defined twice`);
  return M0098.slice(start, end + 'end $$;'.length);
}
/** pg_proc.prosrc: the exact text between the dollar quotes. */
const prosrc = (fn) => {
  const m = fn.match(/ as \$\$([\s\S]*)\$\$;$/);
  if (!m) throw new Error('no body');
  return m[1];
};
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');

const PRIVATE_ONLY = `    or q.privacy_level is distinct from 'SELF_ONLY'
    or q.disable_comment is not true or q.disable_duet is not true or q.disable_stitch is not true
    or q.brand_content_toggle is not false or q.brand_organic_toggle is not false then`;
// Explicit null checks first: in PL/pgSQL an IF over a NULL condition is false,
// so every nullable term below is guarded by its own IS NULL (fail closed).
const AUDITED = `    -- 0103 (audited public posting): every setting explicit and valid; nothing defaults.
    or q.privacy_level is null
    or q.privacy_level not in ('PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY')
    or q.disable_comment is null or q.disable_duet is null or q.disable_stitch is null
    or q.brand_content_toggle is null or q.brand_organic_toggle is null or q.is_aigc is null
    or (q.brand_content_toggle and q.privacy_level = 'SELF_ONLY') then`;

const original = Object.fromEntries(Object.keys(SIGNATURES).map((n) => [n, extract(n)]));
const replaced = {};
for (const [name, fn] of Object.entries(original)) {
  if (fn.split(PRIVATE_ONLY).length !== 2) throw new Error(`${name}: private-only condition not found exactly once`);
  replaced[name] = fn.replace(PRIVATE_ONLY, AUDITED);
  // Self-check: removing the condition from both leaves identical text.
  if (replaced[name].replace(AUDITED, '') !== fn.replace(PRIVATE_ONLY, '')) throw new Error(`${name}: unexpected difference`);
}
const hash0098 = Object.fromEntries(Object.entries(original).map(([n, f]) => [n, md5(prosrc(f))]));
const hash0103 = Object.fromEntries(Object.entries(replaced).map(([n, f]) => [n, md5(prosrc(f))]));
const sig = (n) => SIGNATURES[n].replace(/, /g, ',');
const grants = Object.values(SIGNATURES).map((s) =>
  `revoke all on function ${s} from public, anon, authenticated;\ngrant execute on function ${s} to service_role;`).join('\n');
const guard = (hashes, code) => `do $$
begin
  if (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = '${sig('grant_postonce_tiktok_send_authorization')}'::regprocedure) is distinct from '${hashes.grant_postonce_tiktok_send_authorization}'
    or (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = '${sig('begin_postonce_tiktok_send')}'::regprocedure) is distinct from '${hashes.begin_postonce_tiktok_send}' then
    raise exception '${code}';
  end if;
  if coalesce((select s.engaged from public.postonce_tiktok_emergency_stop s where s.id), false) is not true then
    raise exception 'postonce_0103_requires_engaged_stop';
  end if;
end $$;`;

const migration = `-- 0103 PostOnce TikTok: audited public posting (send authorization + send gate).
--
-- PostOnce confirmed in writing (2026-12-14) that its TikTok app is audited for
-- public Direct Post, and documented the forwarded options. 0098 allowed a send
-- only for SELF_ONLY with comments, Duet and Stitch off and no commercial
-- disclosure. This migration replaces ONLY that settings condition, in the two
-- functions that carry it, with: privacy present and one of TikTok's four
-- levels; every interaction, disclosure and AI-label flag present (never a
-- default); and branded content never private (TikTok's rule).
--
-- Everything else is byte-identical to 0098 (generated by
-- scripts/postonce/build-0103.mjs): approved version, consent fingerprint,
-- account and connection binding, owner/business isolation, the one live
-- authorization, 5 min–24 h expiry, the one-shot binding to a queue row and
-- its idempotency key, the emergency stop, Pause all, cancellation, the 0097
-- media/retry gate and the general claim. The consent fingerprint already binds
-- every setting the creator chose, so the authorized row can only send them.
--
-- Guards (raise, change nothing): the two functions must be exactly 0098's, and
-- the emergency stop must be engaged. No table, column, policy, grant or other
-- object changes; privileges are re-stated as 0098 left them.
-- Rollback: supabase/rollbacks/0103_postonce_public_send_authorization.sql.

${guard(hash0098, 'postonce_0103_unexpected_definition')}

${replaced.grant_postonce_tiktok_send_authorization}

${replaced.begin_postonce_tiktok_send}

${grants}
`;

const rollback = `-- 0103 rollback: restores 0098's private-only send authorization and send gate
-- (bodies copied verbatim from 0098 by scripts/postonce/build-0103.mjs).
--
-- REVERT THE DEPENDENT APPLICATION FIRST (an app that offers public TikTok
-- posting through PostOnce must not run against the private-only gate).
--
-- One transaction (psql -v ON_ERROR_STOP=1). REFUSES (raises, changes nothing)
-- when: the two functions are not exactly 0103's (drift); the emergency stop is
-- not engaged; any authorization is still live (revoke it first); or a worker
-- may hold an active sending lease (claimed within the last hour).
-- Nothing PostOnce may have received is reopened: a possibly-delivered row the
-- private-only gate can no longer retry (not SELF_ONLY with everything off)
-- becomes 'unresolved' with 'rollback_retry_disabled' — never assumed failed.

begin;
lock table public.postonce_tiktok_publish_queue in exclusive mode;
lock table public.postonce_tiktok_send_authorizations in exclusive mode;
lock table public.postonce_tiktok_emergency_stop in exclusive mode;

${guard(hash0103, 'postonce_0103_rollback_drift').replace('postonce_0103_requires_engaged_stop', 'postonce_0103_rollback_requires_engaged_stop')}

do $$
begin
  if exists (select 1 from public.postonce_tiktok_send_authorizations a
              where a.revoked_at is null and a.expires_at > now()) then
    raise exception 'postonce_0103_rollback_live_authorization';
  end if;
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where status = 'sending' and claim_token is not null
                and claimed_at > now() - interval '1 hour') then
    raise exception 'postonce_rollback_refused_active_lease';
  end if;
end $$;

update public.postonce_tiktok_publish_queue
   set status = 'unresolved', claimed_at = null, claim_token = null,
       failure_code = 'rollback_retry_disabled'
 where first_sent_at is not null and status in ('send_uncertain', 'sending')
   and (privacy_level is distinct from 'SELF_ONLY'
     or disable_comment is not true or disable_duet is not true or disable_stitch is not true
     or brand_content_toggle is not false or brand_organic_toggle is not false);

${original.grant_postonce_tiktok_send_authorization}

${original.begin_postonce_tiktok_send}

${grants}
commit;
`;

export const HASHES = { hash0098, hash0103 };
if (process.argv.includes('--check')) {
  const stale = [[OUT_M, migration], [OUT_R, rollback]].filter(([p, s]) => { try { return readFileSync(p, 'utf8') !== s; } catch { return true; } });
  if (stale.length) { console.error('stale:', stale.map(([p]) => p).join(', ')); process.exit(1); }
  console.log('0103 files up to date', JSON.stringify(HASHES));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUT_M, migration);
  writeFileSync(OUT_R, rollback);
  console.log('wrote 0103 migration + rollback', JSON.stringify(HASHES));
}
