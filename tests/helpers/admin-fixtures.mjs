/**
 * Shared, realistic admin-report fixture: a PGlite database with the REAL
 * migrations and a small platform seeded across every table the admin
 * dashboard reads — deliberately including sensitive values (emails,
 * captions, prompts, handles, raw provider messages, idempotency keys) that
 * must never surface in a report or a rendered page.
 */
import { createSupabaseLite } from "./pglite-supabase.mjs";
import { createAuthDirectory, createReportDb } from "./admin-report-db.mjs";

export const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
export const at = (offsetMs) => new Date(NOW + offsetMs).toISOString();
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export const A = "aaaaaaaa-0000-4000-8000-000000000001";
export const B = "bbbbbbbb-0000-4000-8000-000000000002";
export const C = "cccccccc-0000-4000-8000-000000000003";
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Strings that must never appear in any admin report. */
export const SENSITIVE = ["SECRET", "ada@example.com", "bistro@example.com", "@example.com", "ada_secret_handle", "EAAB", "idem-", "storage/", "https://"];

export async function seed(db) {
  // Parent rows (drafts, campaigns, enrollments…) are irrelevant to reporting;
  // FK triggers are paused for the seed only. CHECK constraints still apply.
  await db.exec("set session_replication_role = replica");
  await db.query(
    `insert into auth.users (id, email, created_at) values
      ($1, 'ada@example.com', '2026-01-05T09:00:00Z'),
      ($2, 'bistro@example.com', '2026-03-01T09:00:00Z'),
      ($3, 'corner@example.com', '2026-09-01T09:00:00Z')`,
    [A, B, C],
  );
  await db.query(
    `insert into public.businesses (id, owner_user_id, brand_name, brand_description, plan, automation_level, onboarding_completed, created_at) values
      ($1, $2, 'Ada Analytics', 'SECRET brand description', 'pro', 'manual', true, '2026-01-06T00:00:00Z'),
      ($3, $4, 'Bistro 100% Natural_', 'SECRET', 'max', 'autopilot', false, '2026-03-02T00:00:00Z'),
      ($5, $6, 'Corner Cafe', 'SECRET', 'free', 'assisted', true, '2026-09-02T00:00:00Z')`,
    [uuid(1), A, uuid(2), B, uuid(3), C],
  );
  await db.query(
    `insert into public.instagram_connections (owner_user_id, instagram_user_id, username, status, token_expires_at, last_synced_at) values
      ($1, 'ig-1', 'ada_secret_handle', 'connected', $3, $4),
      ($2, 'ig-2', 'bistro_handle_SECRET', 'expired', $5, $5)`,
    [A, B, at(3 * DAY), at(-1 * DAY), at(-10 * DAY)],
  );
  await db.query(`insert into public.instagram_connection_secrets (owner_user_id, encrypted_access_token) values ($1, 'EAAB-SECRET-TOKEN')`, [A]).catch(() => {});
  await db.query(
    `insert into public.tiktok_connections (owner_user_id, open_id, display_name, status, refresh_token_expires_at, last_synced_at) values ($1, 'open-1', 'SECRET name', 'connected', $2, null)`,
    [B, at(60 * DAY)],
  );
  await db.query(`insert into public.youtube_connections (owner_user_id, channel_id, channel_title, status) values ($1, 'ch-1', 'SECRET channel', 'revoked')`, [A]);

  const ig = (n, status, extra = {}) => ({
    id: uuid(100 + n),
    owner_user_id: A,
    draft_id: uuid(900 + n),
    media_kind: "image",
    caption: "SECRET CAPTION TEXT",
    scheduled_at: extra.scheduled_at ?? at(-1 * HOUR),
    status,
    idempotency_key: `idem-ig-padded-key-${n}`,
    instagram_media_id: status === "published" ? `media-${n}` : null,
    failure_code: extra.failure_code ?? null,
    failure_message: status === "failed" ? "SECRET raw provider message" : null,
    claimed_at: extra.claimed_at ?? null,
    published_at: status === "published" ? extra.updated_at : null,
    created_at: extra.created_at ?? extra.updated_at,
    updated_at: extra.updated_at,
  });
  const igRows = [
    ig(1, "scheduled", { scheduled_at: at(-1 * HOUR), updated_at: at(-1 * HOUR) }),
    ig(2, "publishing", { claimed_at: at(-2 * HOUR), updated_at: at(-2 * HOUR) }),
    ig(3, "published", { updated_at: at(-3 * HOUR) }),
    ig(4, "failed", { failure_code: "token_expired", updated_at: at(-30 * MIN) }),
    ig(5, "failed", { failure_code: "Graph API said: invalid token EAAB123", updated_at: at(-20 * MIN) }),
    ig(6, "published", { updated_at: at(-20 * DAY) }),
  ];
  for (const row of igRows) {
    const keys = Object.keys(row);
    await db.query(`insert into public.instagram_publish_queue (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
  }

  await db.query(
    `insert into public.tiktok_publish_queue (id, owner_user_id, draft_id, title, scheduled_at, status, idempotency_key, provider_status, tiktok_publish_id, last_attempt_at, published_at, failure_message, created_at, updated_at) values
      ($1, $4, $5, 'SECRET TITLE', $7, 'provider_processing', 'idem-tt-padded-key-1', 'PROCESSING_UPLOAD', 'pub-1', $8, null, null, $8, $8),
      ($2, $4, $6, 'SECRET TITLE', $7, 'published', 'idem-tt-padded-key-2', 'PUBLISH_COMPLETE', 'pub-2', $9, $9, null, $9, $9),
      ($3, $4, $10, 'SECRET TITLE', $7, 'posting', 'idem-tt-padded-key-3', null, null, $9, null, null, $9, $9)`,
    [uuid(201), uuid(202), uuid(203), B, uuid(951), uuid(952), at(-3 * HOUR), at(-5 * MIN), at(-2 * HOUR), uuid(953)],
  );

  await db.query(
    `insert into public.voom_email_flows (id, owner_user_id, flow_type, trigger_type, name, status, activated_at) values ($1, $2, 'welcome', 'newly_eligible_contact', 'SECRET flow name', 'active', $3)`,
    [uuid(300), A, at(-10 * DAY)],
  );
  const step = (n, status, extra) =>
    db.query(
      `insert into public.voom_email_flow_step_runs (id, owner_user_id, flow_id, enrollment_id, revision, position, idempotency_key, scheduled_for, status, claimed_at, accepted_at, delivered_at, last_error_code, last_error_message, content_snapshot, created_at, updated_at)
       values ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9, $10, $11, $12, 'SECRET error message', '{"subject":"SECRET subject"}'::jsonb, $13, $13)`,
      [uuid(310 + n), A, uuid(300), uuid(320 + n), n, `idem-step-padded-key-${n}`, extra.scheduled_for, status, extra.claimed_at ?? null, extra.accepted_at ?? null, extra.delivered_at ?? null, extra.code ?? null, extra.updated_at],
    );
  await step(1, "accepted", { scheduled_for: at(-2 * HOUR), claimed_at: at(-1 * HOUR), accepted_at: at(-1 * HOUR), updated_at: at(-1 * HOUR) });
  await step(2, "delivered", { scheduled_for: at(-3 * HOUR), claimed_at: at(-3 * HOUR), accepted_at: at(-3 * HOUR), delivered_at: at(-2 * HOUR), updated_at: at(-2 * HOUR) });
  await step(3, "scheduled", { scheduled_for: at(1 * DAY), updated_at: at(-4 * HOUR) });
  await step(4, "failed", { scheduled_for: at(-1 * HOUR), code: "resend_429", updated_at: at(-40 * MIN) });

  await db.query(
    `insert into public.campaign_sends (id, owner_user_id, campaign_id, recipient_id, channel, provider, idempotency_key, internal_status, claimed_at, accepted_at, delivered_at, last_error_message, created_at, updated_at) values
      ($1, $3, $4, $5, 'email', 'resend', 'idem-cs-padded-key-1', 'accepted', $7, $7, null, null, $7, $7),
      ($2, $3, $4, $6, 'sms', 'twilio', 'idem-cs-padded-key-2', 'delivered', $7, $7, $7, null, $7, $7)`,
    [uuid(401), uuid(402), A, uuid(410), uuid(411), uuid(412), at(-1 * HOUR)],
  );

  const gen = (n, status, extra) =>
    db.query(
      `insert into public.mara_media_generations (id, owner_user_id, conversation_id, media_type, prompt, aspect_ratio, idempotency_key, status, provider, provider_job_id, storage_path, error_code, attempt_count, created_at, started_at, completed_at, updated_at)
       values ($1, $2, $3, $4, 'SECRET PROMPT about the customer', '1:1', $5, $6, $7, 'SECRET-job', 'storage/SECRET.png', $8, $9, $10, $11, $12, $13)`,
      [uuid(500 + n), A, uuid(599), extra.media ?? "image", `idem-gen-padded-key-${n}`, status, extra.provider ?? "openrouter", extra.code ?? null, extra.attempts ?? 1, extra.created_at, extra.started_at ?? null, extra.completed_at ?? null, extra.updated_at],
    );
  await gen(1, "completed", { created_at: at(-2 * HOUR), started_at: at(-2 * HOUR), completed_at: at(-2 * HOUR + 30_000), updated_at: at(-2 * HOUR + 30_000) });
  await gen(2, "failed", { media: "video", provider: "seedance", code: "provider_timeout", attempts: 3, created_at: at(-90 * MIN), updated_at: at(-1 * HOUR) });
  await gen(3, "processing", { media: "video", created_at: at(-3 * HOUR), started_at: at(-3 * HOUR), updated_at: at(-3 * HOUR) });
  await gen(4, "queued", { created_at: at(-5 * MIN), updated_at: at(-5 * MIN) });

  for (const [n, status] of [
    [1, "succeeded"],
    [2, "succeeded"],
    [3, "failed"],
  ]) {
    await db.query(
      `insert into public.mara_tool_runs (owner_user_id, conversation_id, tool_name, status, sanitized_arguments, error_summary, started_at) values ($1, $2, 'create_draft', $3, '{"q":"SECRET"}'::jsonb, 'SECRET ERROR DETAIL', $4)`,
      [A, uuid(599), status, at(-n * HOUR)],
    );
  }
  for (const [n, trigger, offset] of [
    [1, "scheduled", -1 * HOUR],
    [2, "scheduled", -25 * HOUR],
    [3, "manual", -2 * HOUR],
  ]) {
    await db.query(
      `insert into public.voom_coordinator_runs (id, owner_user_id, business_id, idempotency_key, trigger, automation_mode, horizon_start, horizon_end, needs, actions_taken, created_at) values ($1, $2, $3, $4, $5, 'assisted', '2026-10-10', '2026-10-17', '{"x":"SECRET"}'::jsonb, '[{"caption":"SECRET"}]'::jsonb, $6)`,
      [uuid(600 + n), A, uuid(1), `idem-coord-padded-${n}`, trigger, at(offset)],
    );
  }
  const ledger = (n, owner, status, source, credits, media, created) =>
    db.query(
      `insert into public.voom_credit_ledger (owner_user_id, generation_id, credits, source, status, media_type, created_at) values ($1, $2, $3, $4, $5, $6, $7)`,
      [owner, `gen-${n}`, credits, source, status, media, created],
    );
  await ledger(1, A, "reserved", "user_request", 5, "image", at(-1 * HOUR));
  await ledger(2, A, "settled", "autopilot", 40, "video", at(-2 * DAY));
  await ledger(3, A, "refunded", "user_request", 5, "image", at(-3 * DAY));
  await ledger(4, A, "granted", "grant", 100, "image", at(-4 * DAY));
  await ledger(5, B, "settled", "user_request", 5, "image", "2026-09-15T10:00:00Z");
  await db.exec("set session_replication_role = origin");
}


export async function createSeededPlatform() {
  const { db } = await createSupabaseLite();
  await seed(db);
  return { db, createReportDb, createAuthDirectory };
}
