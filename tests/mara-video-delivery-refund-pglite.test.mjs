/**
 * MARA video delivery failures against the REAL migrations and the REAL
 * refund_media_credits ledger RPC (PGlite): a settled 40-credit charge is
 * refunded exactly once when storage/attach delivery definitively fails —
 * under repeated and concurrent refund attempts — while uncertain outcomes,
 * provider failures, delivered media and other tenants are never refunded.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { nativeVideoDb, mp4 } from "./helpers/native-video-db.mjs";

const { IngestionFailure } = await import("../lib/media/ingestion-error.ts");
const { buildVideoGenerationPorts } = await import("../lib/mara/video-ports.ts");
const { advanceVideoGeneration } = await import("../lib/mara/video-generation.ts");
const { latestVideoGeneration } = await import("../lib/mara/video-service.ts");

const OWNER = "51111111-1111-4111-8111-111111111111";
const OTHER = "52222222-2222-4222-8222-222222222222";
let db;
before(async () => { ({ db } = await createSupabaseLite()); });
after(() => db?.close());
const query = async (sql, args = []) => (await db.query(sql, args)).rows;
const NOW = Date.now();
const ago = (m) => new Date(NOW - m * 60_000).toISOString();
const U32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
function paddedMp4(targetBytes) {
  const base = Buffer.from(mp4());
  const payloadBytes = Math.max(0, targetBytes - base.length - 8);
  const free = Buffer.concat([U32(8 + payloadBytes), Buffer.from("free"), Buffer.alloc(payloadBytes)]);
  return new Uint8Array(Buffer.concat([base, free]));
}

async function fixture(t, { storeThrows = null, completeGeneration, status = "generating" } = {}) {
  await db.exec("begin");
  t.after(() => db.exec("rollback"));
  await query("insert into auth.users(id) values($1),($2)", [OWNER, OTHER]);
  const id = randomUUID();
  const [conv] = await query("insert into mara_conversations(owner_user_id) values($1) returning id", [OWNER]);
  const [draft] = await query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,'reel','instagram','instagram','reel','Reviewed title','Reviewed caption',$3,'{"concept":"c"}') returning id`,
    [OWNER, conv.id, new Date(NOW + 86_400_000).toISOString()]);
  await query(`insert into mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,generation_mode,prompt,aspect_ratio,status,provider,provider_job_id,provider_status,idempotency_key,attempt_count,created_at,updated_at)
    values($1,$2,$7,$3,'video','text_to_video','synthetic','9:16',$4,'openrouter','veo-job-1','succeeded',$5,1,$6,$6)`,
    [id, OWNER, conv.id, status, `k-${id}`, ago(15), draft.id]);
  await query("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request','settled')", [OWNER, id]);
  const admin = nativeVideoDb(db);
  const ports = buildVideoGenerationPorts({
    admin,
    provider: { name: "openrouter", createVideoJob: async () => { throw new Error("must not submit"); }, pollVideoJob: async () => { throw new Error("must not poll"); } },
    imageProvider: { name: "fake", generateImage: async () => { throw new Error("no"); } },
    brand: { name: "S", description: "t", industry: "t", targetCustomer: "t", mainGoal: "t", brandPersonality: "t" },
    plan: null,
  });
  ports.now = () => NOW;
  ports.pollVideoJob = async () => ({ kind: "complete", media: { bytes: mp4(), mimeType: "video/mp4", model: "test" }, providerStatus: "succeeded" });
  if (storeThrows) ports.storeFinalAsset = async () => { throw storeThrows; };
  if (completeGeneration) ports.completeGeneration = completeGeneration;
  const ledger = () => query("select status, credits from voom_credit_ledger where generation_id = $1", [id]);
  const gen = () => query("select status, error_code, provider_status, provider_diagnostic from mara_media_generations where id = $1", [id]).then((r) => r[0]);
  return { id, draftId: draft.id, admin, ports, ledger, gen };
}

test("a mocked provider's valid 4.5 MiB MP4 attaches through the real asset path without refunding", async (t) => {
  const f = await fixture(t);
  const bytes = paddedMp4(4 * 1024 * 1024 + 512 * 1024);
  f.ports.pollVideoJob = async () => ({
    kind: "complete",
    media: { bytes, mimeType: "video/mp4", model: "synthetic" },
    providerStatus: "succeeded",
  });
  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, true, "the >4 MiB output reaches the real DB-backed post asset attach");
  const [generation] = await query("select status, storage_path from mara_media_generations where id = $1", [f.id]);
  const [asset] = await query("select byte_size, mime_type, storage_path from post_draft_assets where draft_id = $1", [f.draftId]);
  assert.equal(generation.status, "completed");
  assert.equal(asset.mime_type, "video/mp4");
  assert.equal(Number(asset.byte_size), bytes.length);
  assert.match(asset.storage_path, new RegExp(`^${OWNER}/mara-generated-videos/[a-f0-9]{16}-${f.draftId}\\.mp4$`),
    "large generated output uses the DB's narrowly allowed server-side namespace");
  assert.equal(asset.storage_path, generation.storage_path);
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "successful delivery does not refund the settled charge");
  assert.equal(f.admin.objects.size, 1, "the uploaded object remains attached");
});

test("a real DB attachment rejection refunds once and preserves the previously attached video", async (t) => {
  const f = await fixture(t);
  const oldPath = `${OWNER}/post-assets/${"b".repeat(16)}-${f.draftId}.mp4`;
  await query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'Previous video','video/mp4',1024,'uploaded_existing','uploaded')`, [OWNER, f.draftId, oldPath]);
  const previousBytes = mp4();
  f.admin.objects.set(oldPath, previousBytes);
  await db.exec(`create function public.p0_reject_mara_video_attach() returns trigger
    language plpgsql as $$ begin
      if new.storage_path like '%/mara-generated-videos/%' then
        raise exception 'synthetic attach rejection' using errcode = '23514';
      end if;
      return new;
    end $$;
    create trigger p0_reject_mara_video_attach before insert or update on public.post_draft_assets
      for each row execute function public.p0_reject_mara_video_attach();`);

  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  const g = await f.gen();
  assert.equal(g.status, "failed");
  assert.equal(g.error_code, "db_failure", "an attach rejection is not mislabeled as storage failure");
  assert.equal(g.provider_status, "succeeded");
  assert.deepEqual(g.provider_diagnostic, { code: "db_failure", phase: "db_upsert" });
  assert.deepEqual(await query("select storage_path from post_draft_assets where draft_id = $1", [f.draftId]), [{ storage_path: oldPath }],
    "the previous asset row remains attached");
  assert.deepEqual(f.admin.objects.get(oldPath), previousBytes, "the previous object remains in storage");
  assert.equal(f.admin.objects.size, 1, "the newly uploaded orphan is cleaned up");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "the real ledger RPC compensates the settled charge");
});

test("a definitive database-attach rejection refunds the settled charge exactly once", async (t) => {
  const f = await fixture(t, { storeThrows: new IngestionFailure("db_failure", "db_upsert") });
  const first = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(first.ok, true);
  assert.equal(first.attached, false);
  let g = await f.gen();
  assert.equal(g.status, "failed");
  assert.equal(g.error_code, "db_failure");
  assert.equal(g.provider_status, "succeeded", "provider status corrected, not left stale");
  assert.equal(g.provider_diagnostic?.code, "db_failure");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "settled charge refunded through the real RPC");

  // Crash-recovery style re-reads (and repeats) never refund twice.
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "repeat reads stay exactly-once");
  assert.equal((await f.gen()).status, "failed", "the row stays terminal");
});

test("concurrent refund re-assertions on a failed delivery settle exactly once", async (t) => {
  const f = await fixture(t, { storeThrows: new IngestionFailure("db_failure", "db_upsert") });
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  await Promise.all(Array.from({ length: 5 }, () => advanceVideoGeneration(f.ports, OWNER, f.id, "reel")));
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }]);
  assert.equal((await query("select count(*)::int c from voom_credit_ledger where generation_id = $1", [f.id]))[0].c, 1, "one ledger row, one refund");
});

test("an upload failure is classified storage_failure and refunded once", async (t) => {
  const f = await fixture(t, { storeThrows: new Error("bucket unavailable") });
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  const g = await f.gen();
  assert.equal(g.status, "failed");
  assert.equal(g.error_code, "storage_failure");
  assert.equal(g.provider_diagnostic?.code, "storage_failure");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }]);
});

test("a definite attach refusal (RPC returns false) removes the new object and refunds", async (t) => {
  const f = await fixture(t, { completeGeneration: async () => null });
  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  assert.equal((await f.gen()).error_code, "db_failure");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }]);
});

test("an uncertain attachment keeps the job and never refunds", async (t) => {
  const f = await fixture(t, { completeGeneration: async () => { throw new Error("transport reset"); } });
  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  assert.equal((await f.gen()).status, "processing", "still active for reconciliation");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "held, never auto-refunded while uncertain");
});

test("a read after a worker crash between failure mark and refund recovers the settled charge", async (t) => {
  const f = await fixture(t, { storeThrows: new IngestionFailure("db_failure", "db_upsert") });
  // Simulate process death / failed ledger RPC after the terminal row was saved.
  f.ports.refundCredits = async () => { throw new Error("simulated refund interruption"); };
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal((await f.gen()).status, "failed", "the delivery failure is durable");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "crash left the original charge settled");

  const recovered = await latestVideoGeneration(f.admin, OWNER, f.draftId);
  assert.equal(recovered?.error_code, "db_failure");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "the next owner-scoped read compensates via the real RPC");
  await latestVideoGeneration(f.admin, OWNER, f.draftId);
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "recovery retries remain exactly-once");
});

test("another tenant can neither advance nor refund the owner's generation", async (t) => {
  const f = await fixture(t, { storeThrows: new IngestionFailure("db_failure", "db_upsert") });
  const result = await advanceVideoGeneration(f.ports, OTHER, f.id, "reel");
  assert.deepEqual(result, { ok: false, notFound: true });
  assert.equal((await f.gen()).status, "generating", "the owner's row is untouched");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "no cross-tenant refund");
});

test("provider failures keep the existing held-charge rule (no delivery refund)", async (t) => {
  const f = await fixture(t, { status: "failed" });
  await query("update mara_media_generations set error_code = 'rejected' where id = $1", [f.id]);
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "provider-side failures are not auto-refunded");
  assert.equal((await f.gen()).error_code, "rejected");
});
