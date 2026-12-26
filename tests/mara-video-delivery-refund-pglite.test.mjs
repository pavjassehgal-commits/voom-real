/**
 * MARA video delivery failures against the REAL migrations and the REAL
 * refund_media_credits ledger RPC (PGlite): a settled 40-credit charge is
 * refunded exactly once when storage/attach delivery definitively fails —
 * under repeated and concurrent refund attempts — as is a final provider
 * failure — while uncertain outcomes, delivered media and other tenants never are.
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

test("0108 exposes the atomic completion RPC only to the service role", async () => {
  const [rpc] = await query(`select p.prosecdef,
    has_function_privilege('authenticated', p.oid, 'execute') as browser_execute,
    has_function_privilege('service_role', p.oid, 'execute') as service_execute
    from pg_proc p where p.oid = 'public.complete_mara_video_generation(uuid,uuid,uuid,text,text,bigint,numeric,text,text,text)'::regprocedure`);
  assert.ok(rpc.prosecdef, "the validated RPC runs with its owner's privileges");
  assert.equal(rpc.browser_execute, false, "browser roles cannot invoke the service-only attachment transaction");
  assert.equal(rpc.service_execute, true);
});

test("a matching earlier attachment is finalized idempotently without rewriting the asset row", async (t) => {
  const f = await fixture(t);
  const bytes = mp4();
  const stored = await f.ports.storeFinalAsset(OWNER, f.draftId, f.id, {
    bytes, mimeType: "video/mp4", extension: "mp4", displayName: "MARA output",
  });
  await query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'Previously linked output','video/mp4',$4,'uploaded_asset','uploaded')`,
    [OWNER, f.draftId, stored.storagePath, bytes.length]);
  await db.exec(`create function public.reject_mara_asset_rewrite() returns trigger
    language plpgsql as $$ begin
      if new.storage_path like '%/mara-generated-videos/%' then
        raise exception 'synthetic rewrite rejection' using errcode = '23514';
      end if;
      return new;
    end $$;
    create trigger reject_mara_asset_rewrite before update on public.post_draft_assets
      for each row execute function public.reject_mara_asset_rewrite();`);

  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, true, "the matching durable asset is reconciled as a successful delivery");
  assert.equal((await f.gen()).status, "completed");
  assert.deepEqual(await query("select storage_path,display_name,mime_type,byte_size from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]),
    [{ storage_path: stored.storagePath, display_name: "Previously linked output", mime_type: "video/mp4", byte_size: bytes.length }],
    "the RPC finalizes the generation without rewriting an already matching attachment");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }]);
});

test("a committed asset attach with a lost acknowledgement is confirmed by owner/draft/generation readback", async (t) => {
  const f = await fixture(t);
  const realRpc = f.admin.rpc.bind(f.admin);
  let loseAck = true;
  let completionArgs = null;
  f.admin.rpc = async (name, args) => {
    if (name === "complete_mara_video_generation") {
      completionArgs = args;
      const result = await realRpc(name, args);
      if (loseAck && result.data === true) {
        loseAck = false;
        return { data: null, error: { code: "08006", message: "synthetic lost acknowledgement" } };
      }
      return result;
    }
    return realRpc(name, args);
  };

  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, true, "readback recognizes the transaction that committed before its acknowledgement was lost");
  assert.equal(completionArgs.p_owner, OWNER);
  assert.equal(completionArgs.p_draft, f.draftId);
  assert.equal(completionArgs.p_generation, f.id);
  const [generation] = await query("select status,storage_path from mara_media_generations where id=$1 and owner_user_id=$2 and draft_id=$3", [f.id, OWNER, f.draftId]);
  const [asset] = await query("select storage_path,mime_type,origin,status from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]);
  assert.equal(generation.status, "completed");
  assert.equal(asset.storage_path, generation.storage_path);
  assert.equal(asset.mime_type, "video/mp4");
  assert.equal(asset.origin, "uploaded_asset");
  assert.equal(asset.status, "uploaded");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "a committed delivery is never refunded");

  await Promise.all([
    advanceVideoGeneration(f.ports, OWNER, f.id, "reel"),
    latestVideoGeneration(f.admin, OWNER, f.draftId),
  ]);
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "reconciliation/repeated reads cannot refund a completed delivery");
  assert.equal((await query("select count(*)::int c from mara_media_generations where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]))[0].c, 1,
    "lost acknowledgement does not create a second paid generation");
});

test("an inconclusive attachment readback stays processing and a later reconciliation completes without a second charge", async (t) => {
  const f = await fixture(t);
  const realRpc = f.admin.rpc.bind(f.admin);
  const realFrom = f.admin.from.bind(f.admin);
  let failFirstRpc = true;
  let readbacksToFail = 0;
  f.admin.rpc = async (name, args) => {
    if (name === "complete_mara_video_generation" && failFirstRpc) {
      failFirstRpc = false;
      readbacksToFail = 2;
      return { data: null, error: { code: "08006", message: "synthetic transport interruption before commit" } };
    }
    return realRpc(name, args);
  };
  f.admin.from = (table) => {
    if (readbacksToFail > 0 && (table === "mara_media_generations" || table === "post_draft_assets")) {
      readbacksToFail--;
      const query = {
        select() { return query; },
        eq() { return query; },
        maybeSingle() { return query; },
        then(resolve) { return Promise.resolve(resolve({ data: null, error: { code: "08006", message: "synthetic readback outage" } })); },
      };
      return query;
    }
    return realFrom(table);
  };

  const first = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(first.ok, true);
  assert.equal(first.attached, false);
  assert.equal((await f.gen()).status, "processing", "inconclusive readback does not terminally fail the job");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "no compensation while attach outcome is unknown");
  assert.equal(f.admin.objects.size, 1, "the uploaded object is retained for reconciliation");
  assert.equal((await query("select count(*)::int c from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]))[0].c, 0,
    "the first RPC did not commit an asset row");

  f.admin.from = realFrom;
  const claim = f.ports.claimGenerationForPoll;
  f.ports.claimGenerationForPoll = (owner, id, nowIso) => claim(owner, id, nowIso, new Date(Date.now() + 60_000).toISOString());
  const recovered = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.attached, true, "a later poll retries the same generation and commits the asset atomically");
  assert.equal((await f.gen()).status, "completed");
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }], "reconciliation reuses the settled reservation");
  assert.equal((await query("select count(*)::int c from mara_media_generations where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]))[0].c, 1,
    "reconciliation does not insert or charge a duplicate generation");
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
  assert.deepEqual(g.provider_diagnostic, { code: "db_failure", phase: "attach" });
  assert.deepEqual(await query("select storage_path from post_draft_assets where draft_id = $1", [f.draftId]), [{ storage_path: oldPath }],
    "the previous asset row remains attached");
  assert.deepEqual(f.admin.objects.get(oldPath), previousBytes, "the previous object remains in storage");
  assert.equal(f.admin.objects.size, 1, "the newly uploaded orphan is cleaned up");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "the real ledger RPC compensates the settled charge");
  await Promise.all(Array.from({ length: 4 }, () => advanceVideoGeneration(f.ports, OWNER, f.id, "reel")));
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "concurrent repeats cannot refund the definite rejection twice");
  assert.deepEqual(await query("select storage_path from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]), [{ storage_path: oldPath }],
    "reconciliation leaves the previous customer asset untouched");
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

test("concurrent workers and repeated reconciliation commit one generation, one asset and no duplicate charge/refund", async (t) => {
  const f = await fixture(t);
  const rpc = f.admin.rpc.bind(f.admin);
  let attachCalls = 0;
  f.admin.rpc = async (name, args) => {
    if (name === "complete_mara_video_generation") attachCalls++;
    return rpc(name, args);
  };
  const poll = f.ports.pollVideoJob;
  let pollCalls = 0;
  f.ports.pollVideoJob = async (...args) => { pollCalls++; return poll(...args); };

  const concurrent = await Promise.all(Array.from({ length: 6 }, () => advanceVideoGeneration(f.ports, OWNER, f.id, "reel")));
  assert.ok(concurrent.some((result) => result.ok && result.attached), "one worker completes the active generation");
  assert.equal(pollCalls, 1, "the processing lease prevents duplicate provider polls");
  assert.equal(attachCalls, 1, "one worker performs the atomic asset/generation commit");
  await Promise.all([
    latestVideoGeneration(f.admin, OWNER, f.draftId),
    latestVideoGeneration(f.admin, OWNER, f.draftId),
    advanceVideoGeneration(f.ports, OWNER, f.id, "reel"),
  ]);
  assert.equal((await f.gen()).status, "completed");
  assert.equal((await query("select count(*)::int c from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]))[0].c, 1);
  assert.equal((await query("select count(*)::int c from mara_media_generations where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]))[0].c, 1);
  assert.deepEqual(await f.ledger(), [{ status: "settled", credits: 40 }]);
});

test("a concurrent customer asset replacement wins the compare-and-swap and is never overwritten", async (t) => {
  const f = await fixture(t);
  const oldPath = `${OWNER}/post-assets/${"b".repeat(16)}-${f.draftId}.jpg`;
  const customerPath = `${OWNER}/post-assets/${"c".repeat(16)}-${f.draftId}.jpg`;
  const previousBytes = Buffer.from("previous customer image");
  const customerBytes = Buffer.from("new customer image");
  await query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'Previous image','image/jpeg',$4,'uploaded_asset','uploaded')`, [OWNER, f.draftId, oldPath, previousBytes.length]);
  f.admin.objects.set(oldPath, previousBytes);

  const atomicComplete = f.ports.completeGeneration;
  f.ports.completeGeneration = async (owner, draft, generation, input) => {
    // Simulate a customer upload completing after MARA captured the old path
    // but before the atomic attachment transaction locks the asset row.
    await query(`update post_draft_assets set storage_path=$1,display_name='New customer image',mime_type='image/jpeg',
      byte_size=$2,origin='uploaded_asset',status='uploaded' where owner_user_id=$3 and draft_id=$4`,
      [customerPath, customerBytes.length, OWNER, f.draftId]);
    f.admin.objects.delete(oldPath);
    f.admin.objects.set(customerPath, customerBytes);
    return atomicComplete(owner, draft, generation, input);
  };

  const result = await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.equal(result.ok, true);
  assert.equal(result.attached, false, "the stale generated output loses the compare-and-swap");
  const [asset] = await query("select storage_path,display_name,mime_type,byte_size from post_draft_assets where owner_user_id=$1 and draft_id=$2", [OWNER, f.draftId]);
  assert.deepEqual(asset, { storage_path: customerPath, display_name: "New customer image", mime_type: "image/jpeg", byte_size: customerBytes.length });
  assert.deepEqual(f.admin.objects.get(customerPath), customerBytes, "the customer's replacement object survives");
  assert.equal([...f.admin.objects.keys()].some((path) => path.includes("/mara-generated-videos/")), false,
    "the rejected generated object is removed after definitive failure");
  assert.equal(f.admin.objects.size, 1, "only the customer's current object remains");
  assert.equal((await f.gen()).status, "failed");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "the definitive replacement conflict compensates exactly once");
});

test("a final provider failure whose refund was lost is refunded once on the next read", async (t) => {
  const f = await fixture(t, { status: "failed" });
  await query("update mara_media_generations set error_code = 'rejected' where id = $1", [f.id]);
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  await advanceVideoGeneration(f.ports, OWNER, f.id, "reel");
  assert.deepEqual(await f.ledger(), [{ status: "refunded", credits: 40 }], "a provider-side failure can never deliver");
  assert.equal((await f.gen()).error_code, "rejected");
});
