// Test-only PostOnce media binding helpers (migration 0097). SYNTHETIC values:
// the "signed URL" has Supabase Storage's shape and a decodable payload, but
// its signature is fake and it points at a non-resolving host.
const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

/** The synthetic project origin the worker is configured with in tests (never resolves). */
export const SYNTHETIC_MEDIA_ORIGIN = 'https://synthetic-project.supabase.invalid';

/** A Supabase-shaped mara-media signed URL for `path`, expiring at `expMs`. */
export function fakeSignedUrl(path, expMs, { host = 'synthetic-project.supabase.invalid', payloadUrl } = {}) {
  const token = [b64url({ alg: 'HS256', typ: 'JWT' }), b64url({ url: payloadUrl ?? `mara-media/${path}`, iat: Math.floor(expMs / 1000) - 3600, exp: Math.floor(expMs / 1000) }), b64url('synthetic-signature')].join('.');
  return `https://${host}/storage/v1/object/sign/mara-media/${path}?token=${token}`;
}

/** Worker signer double: records calls, signs for `ttl` from `now()`. */
export function testMediaSigner({ now = () => Date.now(), override } = {}) {
  const calls = [];
  const signer = async (path, ttl) => {
    calls.push({ path, ttl });
    if (override) return override(path, ttl, calls.length);
    return fakeSignedUrl(path, now() + ttl * 1000);
  };
  signer.calls = calls;
  return signer;
}

export const BIND_SQL = 'select * from bind_postonce_tiktok_media($1,$2,$3,$4,$5,$6,$7::timestamptz)';

/**
 * Binds the row's CURRENT asset under `token` with a fresh 72-hour URL, the way
 * the worker does before the gate. Refusals are ignored on purpose: the send
 * gate re-checks everything and reports its own (earlier) refusal.
 * `query(sql, params)` must return rows.
 */
export async function bindForGate(query, { id, owner, token, hours = 72 }) {
  // A savepoint keeps a refused bind from aborting the caller's transaction.
  let savepoint = false;
  try { await query('savepoint postonce_bind', []); savepoint = true; } catch { /* not in a transaction */ }
  try {
    const [row] = await query(`select a.storage_path, a.byte_size from postonce_tiktok_publish_queue q
      join post_draft_assets a on a.owner_user_id = q.owner_user_id and a.draft_id = q.draft_id
      where q.id = $1 and q.owner_user_id = $2`, [id, owner]);
    if (!row) { if (savepoint) await query('release savepoint postonce_bind', []); return null; }
    const exp = Date.now() + hours * 3600 * 1000;
    const bound = (await query(BIND_SQL, [id, owner, token, row.storage_path, row.byte_size, fakeSignedUrl(row.storage_path, exp), new Date(exp).toISOString()]))[0] ?? null;
    if (savepoint) await query('release savepoint postonce_bind', []);
    return bound;
  } catch (err) {
    if (process.env.POSTONCE_MEDIA_DEBUG) console.error('bindForGate refused:', err.message);
    if (savepoint) await query('rollback to savepoint postonce_bind', []);
    return null;
  }
}
