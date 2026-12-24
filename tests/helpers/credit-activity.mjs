/**
 * Credit ledger rows other than the one untouched starter receipt every new
 * account gets from migration 0087. A reservation, settlement, refund, grant or
 * purchase, or any change to a receipt itself, is activity. Also proves each
 * account still holds its receipt, so a deleted one cannot look like "nothing
 * happened".
 */
import assert from "node:assert/strict";

const UNTOUCHED = `l.generation_id = 'starter_image_trial:v1:' || l.owner_user_id::text and l.credits = 15
  and l.source = 'grant' and l.status = 'granted' and l.media_type is null
  and l.starter_credits_used = 0 and l.admin_credits_used = 0`;

export async function creditActivity(db, ownerId = null) {
  const { rows } = await db.query(`select
    (select count(*)::int from public.voom_credit_ledger l where ($1::uuid is null or l.owner_user_id = $1) and not (${UNTOUCHED})) as activity,
    (select count(*)::int from auth.users u where ($1::uuid is null or u.id = $1)
       and not exists (select 1 from public.voom_credit_ledger l where l.owner_user_id = u.id and ${UNTOUCHED})) as missing`, [ownerId]);
  assert.equal(rows[0].missing, 0, "every new account keeps its untouched starter receipt");
  return rows[0].activity;
}
