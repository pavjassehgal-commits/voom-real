# Customer readiness: local validation and changed files

Base: `c58c2d8ec04d269613872c653b2f06b53bccac30`.
Isolated branch: `codex/postonce-customer-readiness`.
No hosted databases, authorizations, publishing workers, settings, deployments,
domains, customer records or S6 working files were changed.

## Results

| Check | Result |
|---|---|
| New upload/queue API + embedded PostgreSQL tests | 14 passed |
| New migration, rollback and restrictive Storage policy tests | 5 passed |
| Unsaved caption/private preview regression | 1 passed |
| Existing YouTube migration history compatibility | 4 passed |
| Existing Calendar queue label regression | 1 passed |
| Real browser/TUS pause, reopen, retry, cancellation, oversize tests | 5 blocked: sandbox prohibits loopback listen (`EPERM`) |
| `npm run typecheck` | Passed |
| `npm run lint` | 0 errors; 15 existing warnings, none in new files |
| `git diff --check` | Passed |

25 distinct focused checks passed. Logs can include earlier overlapping test runs;
counts above deduplicate those runs. No hosted upload or real publishing acceptance
is claimed. Database tests use PGlite, not native multi-connection PostgreSQL.

A broader six-suite compatibility run on unchanged main ran 177 tests: 145 passed,
32 failed. The implementation's earlier broad run had those same failures plus
one label assertion; the existing Direct Post wording was restored and the
Calendar regression then passed. Baseline failure names and checksums are in
`evidence/postonce-customer-readiness/summary.json`. Principal pre-existing failures
concern seeded credit-ledger rows, weekly-note fixtures, and older migration
snapshot assumptions. They were not fixed as part of this task.

Commands for follow-up (local tests only):

```sh
node --test tests/tiktok-resumable-upload.test.mjs tests/tiktok-upload-migration.test.mjs tests/tiktok-upload-editor.test.mjs tests/wave0-tiktok-upload-ui.test.mjs tests/youtube-upload-migration-histories.test.mjs
node --test --test-name-pattern='Calendar labels TikTok/YouTube' tests/marketing-plan-channel-assignment.test.mjs
npm run typecheck
npm run lint
```

The browser test suite runs against synthetic loopback Storage/TUS and upload APIs,
using the real component and TUS client; it does not connect to TikTok or PostOnce.
Run it in an environment that permits a loopback listener before pilot acceptance.

## Migration requirements and limits

0104 is prepared and unapplied. Apply before the dependent uploader application,
after reviewing the combined S6 candidate. It preserves generic/YouTube size
constraints, adds private sessions and namespace guards, and extends only validated
TikTok native paths to 50,000,000 bytes. Its rollback refuses any session or native
asset/object; after customer use prefer a forward fix. S6's 0103 stays separate.

Supabase signed TUS grants have a two-hour platform lifetime; application
cancellation prevents attachment but cannot revoke an issued grant. Bucket checks
are enforced at runtime; target global Storage limit and signed-route compatibility
still require isolated hosted acceptance. Temporary-upload maintenance is
implemented but not scheduled. Legacy 4 MiB API compatibility remains, while every
new editor selection uses direct Storage. MP4 validation checks stored container
and metadata rather than decoding the whole video.

Production release, S6 final acceptance, hosted configuration/limits verification,
browser transport evidence, alert wiring, cleanup ownership and a separately
authorized pilot window remain blocked/pending. The actionable checklist is
`postonce-tiktok-customer-pilot-readiness.md`.

## Changed files

- `app/api/posts/[id]/tiktok-video-upload/route.ts`
- `components/voom/modals/TikTokVideoUpload.tsx`
- `docs/evidence/postonce-customer-readiness/calendar.txt`
- `docs/evidence/postonce-customer-readiness/lint.txt`
- `docs/evidence/postonce-customer-readiness/migration-and-editor.txt`
- `docs/evidence/postonce-customer-readiness/summary.json`
- `docs/evidence/postonce-customer-readiness/typecheck.txt`
- `docs/evidence/postonce-customer-readiness/upload-and-queue.txt`
- `docs/evidence/postonce-customer-readiness/youtube-history.txt`
- `docs/postonce-tiktok-customer-pilot-readiness.md`
- `lib/campaign/server.ts`
- `lib/postonce/in-flight.ts`
- `lib/social/server-drafts.ts`
- `lib/tiktok/upload-client.ts`
- `lib/tiktok/upload-rules.ts`
- `lib/tiktok/upload-server.ts`
- `lib/voom/workflow/read.ts`
- `supabase/migrations/0104_tiktok_resumable_uploads.sql`
- `supabase/rollbacks/0104_tiktok_resumable_uploads.sql`
- `tests/tiktok-resumable-upload.test.mjs`
- `tests/tiktok-upload-editor.test.mjs`
- `tests/tiktok-upload-migration.test.mjs`
- `tests/wave0-tiktok-upload-ui.test.mjs`
- `docs/postonce-tiktok-customer-readiness-validation.md`
