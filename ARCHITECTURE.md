# Voom architecture (plain language)

Last verified against the code: 2026-11-02 (Phase C of `handover/merge-plan.md`: the full pass
after the 2026-11-01 merge with `main`, 73 commits). The section "What `main` built" below is the
map of that work; each theme points at the document the other developer wrote for it. If the
code and this file disagree, the code wins: update this file in the same change.

## Local admin billing controls — 6 December 2026 (not released)

Prepared migration 0093 exposes a backend-only `voom_admin_user_accounts` view and immutable
`voom_admin_billing_changes` form/audit table in Supabase Table Editor, plus the service-only
`admin_change_user_billing` RPC. One transaction applies a reviewed plan change and/or a
nonexpiring bonus-credit gift. Request-key and existing owner locks protect retries and credit
reservation races. No change is made to Auth metadata or Supabase's built-in Users UI.

Bonus funding is recorded on the canonical credit ledger as `admin_credits_used`, separate from
monthly and starter funding. Explicit Free media is permitted only with verified admin receipt
provenance or the existing starter image path. Automatic media never consumes bonus funding;
upgrades do not enable automation or grant publishing consent. Billing/MARA/Plan display the
extra pool without redefining plan prices or modes. SQL and rollback remain unapplied.
See `docs/admin-billing-operations.md` for operator steps, migration-first rollout and limits.

## Local Wave 2.0 weekly-note persistence (3 December 2026)

Plan weekly notes reuse `marketing_plans.source_summary.weeklyNotes`, keyed by the
business-local Monday. Migration 0086 adds one service-only invoker function,
`save_plan_weekly_note`: it locks the owned business/active Plan, checks the current
business week and prior note, merges into the latest JSON, and retains only current/
previous weeks. The existing route authenticates the owner; the server sends a
bounded POST RPC body instead of putting JSON/history in a URL filter. No posts,
approvals, media, credits or queues are written. Onboarding context keeps precedence.
Local SQL/transport checks pass; native concurrency/real PostgREST acceptance remains
open. No hosted migration/deployment. See `handover/wave-2-weekly-note-persistence-correction.md`.

## Local Billing mode presentation correction (3 December 2026)

Settings renders `components/voom/settings/BillingModes.tsx` using its existing
credit summary. Only a matching Free summary with `starterEligible === true`
includes Assisted, through the existing pure `canUseAutomationMode` helper.
The note explains the one-time three-image gift, explicit requests, no monthly
credits, AI video, automatic paid media or Autopilot. Missing/failed eligibility
keeps Manual; paid mode lists are unchanged. This component only presents
information; server authorization, plan definitions and migration 0087 are unchanged.

## Local Wave 2.1 starter image funding (3 December 2026)

Migration 0087 grants newly inserted auth accounts one deterministic 15-credit
ledger receipt in the account-creation transaction. A lock-protected rollout
cutoff excludes existing/backdated accounts; there is no login/onboarding claim or
backfill. The receipt also enables the new cohort's Free Assisted mode, including
a first-workspace INSERT-only default. Existing preferences are not reinitialized.

`starter_credits_used` attributes each five-credit explicit image reservation to
the nonexpiring gift. Service-only balance/reservation RPCs separate this from
ordinary monthly funding and serialize reservations/refunds with the existing
owner lock. Reserved failures refund once; successful settled starter images stay
consumed. Free can spend only gift funding on explicit images. Paid explicit
images use the gift first; paid videos/automatic jobs use ordinary funds only.
No starter entitlement grants Autopilot, email work, approval or publishing.
See `handover/wave-2-1-starter-credits.md` for evidence and isolated staging gates.

## Local Wave 2.2 YouTube setup visibility (3 December 2026)

New setup continues to offer Instagram, TikTok and LinkedIn. The shared
`onboardingChannels` display helper reveals YouTube for owned prior selections
or connection history. Incomplete setup reads only the owner's YouTube connection
identity through authenticated RLS and passes a boolean; no tokens or providers
are involved. Existing preferences/progress and local owner-bound recovery remain
intact; YouTube-only legacy setup can complete. The full Channels/Brand/Settings
vocabulary, publishing/compliance code and six-entry primary navigation are unchanged.
No migration. See `handover/wave-2-2-youtube-onboarding.md` for focused evidence and
outstanding browser acceptance.

## Local combined Wave 2 candidate (3 December 2026)

`integration/wave-2-starter-youtube` combines the exact accepted Wave 2.1 and
Wave 2.2 commits from the same Production baseline. Receipt-backed funding and
Assisted initialization remain independent of YouTube visibility/history. Existing
preferences are not reset. Migration 0087 is byte-identical; no later migration or
Creative Director/media-engine change is included. See
`handover/wave-2-integration.md` for merge resolutions, combined SQL/application
checks and open independent staging acceptance.

## Wave 2 client/server mode boundary correction (3 December 2026)

The browser-safe `effectiveAutomationMode` calculation now lives in
`lib/voom/effective-automation-mode.ts`, importing only pure mode/public plan
definitions. Settings imports it directly. `automation-safety.ts` is explicitly
server-only, retaining a compatibility re-export for server callers and all
receipt, plan, pause/resume and authorization checks. No billing lookup enters
the browser. The real production compiler passed with a local font-fetch fixture;
normal Google Fonts fetches are DNS-blocked here. See
`handover/wave-2-build-boundary-fix.md` for regression/build evidence and limitations.

## The big picture

Voom is one Next.js app. The same project serves the website pages **and** the backend API.
Data, logins and file storage live in **Supabase** (a hosted Postgres database). It is hosted on
**Vercel**. Background jobs (publishing at the scheduled time, checking results) are triggered by
timers in Supabase Cron and Vercel Cron, which call secret-protected API routes.

```
Browser ──► Next.js pages (app/…)  ──► Supabase (database, logins, files)
        ──► Next.js API routes (app/api/…) ──► Supabase
                                         ──► AI text provider (Groq/OpenAI-compatible)
                                         ──► AI image/video (OpenRouter: Seedream, Seedance)
                                         ──► Instagram / TikTok / YouTube APIs, Resend (email)
Timers (Supabase Cron, Vercel Cron) ──► app/api/cron/* ──► same as above
```

## Tech stack
| Thing | What we use |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript. **This Next.js version differs from older docs**: check `node_modules/next/dist/docs/` before writing code (see `AGENTS.md`). |
| Styling | Tailwind CSS 4, tokens in `app/globals.css` |
| Database + auth + storage | Supabase. Packages `@supabase/ssr`, `@supabase/supabase-js` |
| Validation | zod |
| Images | sharp (inspect/resize), image overlays |
| Tests | Node's built-in test runner: `npm test` runs `tests/*.test.mjs` (157 files, about 2,300 tests, around 130 s; 4 are deliberately skipped in `voom-plans-credits-v1` with notes pointing to their replacements). Some use PGlite (an in-memory Postgres) to test SQL; the layout, motion and notification tests render pages in a real headless Chrome (found at `/Applications/Google Chrome.app`, or `VOOM_CHROMIUM_PATH`) through `tests/helpers/rendered-surface.mjs`. Expected counts and the named failures live in `docs/baseline.md`. |
| Hosting | Vercel (`vercel.json` has 3 crons: weekly plans daily, trend collection daily, LinkedIn publish every 5 min; it also switches off preview deployments for the other developer's feature branches) |

## Folder map
| Folder | What lives there |
|---|---|
| `app/` | Pages and API. `app/page.tsx` = landing (redesigned by `main`). `app/login`, `app/signup`, `app/forgot-password`, `app/reset-password`, `app/auth/callback`, `app/auth/google` = sign-in. `app/app/…` = the logged-in product. `app/api/…` = 90 backend endpoints. `app/privacy`, `terms`, `data-deletion`, `unsubscribe` = public pages. `app/components/` = logo, legal-text pieces and the Google button used by the public pages. |
| `app/app/(shell)/` | Logged-in screens inside the redesigned sidebar layout (`main`, 2026-10): today, brand (the Brand Hub: everything MARA knows, editable, with version history; since Phase C laid out with the redesign's `PageHeader` and `voom-card` sections), studio (Create: format picker, preview, schedule), content (the content library), calendar, performance, approvals, automations (automation mode, emergency Pause all / Resume, email flows), plan (the rolling 7-day Marketing Plan), mara (read-only overview of MARA's work), campaigns, contacts, connections ("Channels"), instagram, tiktok, youtube, linkedin (manual LinkedIn workspace), settings (sectioned; the brand section links to the Brand page), pricing. `reels` only redirects to `studio`; `ads` is a real "not built yet" screen explaining what paid advertising will do |
| `app/app/onboarding/` | Onboarding wizard page. It passes `completedOnServer` to the wizard instead of redirecting a finished account itself (see Onboarding below) |
| `components/voom/` | UI pieces: `shell/` (`AppShell`, sidebar, top bar, bottom bar on phones, nav list in `nav.ts`; Brand sits right after Today), `redesign/` (`main`'s shared redesign pieces: `ui.tsx` with `PageHeader`, `BTN`, `StatCard`, `StatusChip`, `ChannelGlyph`, `EmptyPanel`; our additions `FORM` + `Pill` + `Badge`, the form kit our Brand and onboarding screens use, and `MaraMark.tsx`, MARA's ribbon mark from `public/redesign/mara-mark.webp`), `auth/` (`main`'s login/signup frame), `icons.tsx` (`main`'s icon set), `motion/` (page transitions, the haptics and `data-haptic` runtime), `brand/` (the Brand Hub component, also an onboarding screen; the images editor; the voice sample cards), `onboarding/` (our 11-screen wizard in the redesign's setup layout, `onboardingIcons.tsx` mapping every answer to the designers' 3D icons in `public/redesign/onboarding-icons/`, `SetupComplete.tsx` "Your workspace is ready"), `operating/` (plan, approvals, automation mode), `modals/` (post editor, connect modals, YouTube upload), `create/`, `content/`, `linkedin/`, `mara/`, `today/`, `contacts/`, `automations/`, `campaigns/`, `performance/`, `workspace/`, `ui/` (primitives still used by the shell and every modal, not by our Brand/onboarding screens since 2026-11-04; modal; toast host with stacking and `data-toast-clearance`) |
| `lib/` | All business logic (see below) |
| `utils/supabase/` | How code talks to Supabase: `server.ts` (as the logged-in user), `admin.ts` (server master key, bypasses database rules: server only), `client.ts` (browser), `proxy.ts` (refreshes login cookie) |
| Legacy authentication | Local draft migration 0076 adds a private reconciliation tracker only; it does not verify ownership or protect Supabase Auth. See `docs/legacy-auth-reconciliation.md` before any release. |
| `proxy.ts` (root) | Runs on every request to keep the login session fresh |
| `supabase/migrations/` | Database changes, numbered `0001`–`0075`, applied in order, with gaps: 0052–0054 (see DECISIONS), 0060, 0065, 0069 and 0071–0074 (the Brand Kit migration was written as 0059 and renumbered 0075 at the 2026-11-01 merge with `main`, which had its own 0059; see DECISIONS 2026-10-31) |
| `supabase/ops/schedule-workers.sql` | Sets up the 9 background job timers |
| `supabase/proposed/` | Mostly rollback scripts (how to undo migrations 0055–0058) plus copies of 0055–0057 that are identical to the applied ones, and two older trend-intelligence drafts that never became numbered migrations. Nothing here is waiting to be applied. |
| `tests/` | Automated tests, one file per feature |
| `docs/` | Deploy runbook, audits, trend-intelligence plans, `baseline.md` (test/type/lint counts), `brand-kit-v2-design.md` (the onboarding + Brand Hub redesign and its build order), and the other developer's notes per theme: `mara-automation-launch.md`, `scheduled-workers.md`, `linkedin-personal-publishing.md`, `native-plan-video-generation.md`, `youtube-canonical-oauth.md`, `youtube-native-mp4-upload.md`, `youtube-resumable-uploads.md`, `youtube-refresh-diagnostic.md`, `instagram-token-renewal.md` |
| `handover/` | For whoever sets up production: `production-setup.md` (every outside-the-code setting, why and how), `changes-log.md` (code changes that need a Supabase/Vercel/provider step). Also `next-session.md`: the status board for the next working session (where we are, what is next, open items, the pull-from-main checklist), read at the start of every task and updated at the end |
| `reference/Voomprot2.html` | Original design prototype. Look-and-feel reference only, not architecture |

## `lib/` by feature
| Folder | Job |
|---|---|
| `lib/voom/` | Core app: types, client state store (`store.tsx`), onboarding questions (`onboardingData.ts`), saving onboarding/settings (`mutations.ts`), "who is logged in" (`server-data.ts` → `getCurrentUser`), timezone, cadence, schedule guards |
| `lib/voom/workflow/` | The rolling 7-day marketing plan: builds slots, assigns channels, asks MARA to fill them, moves items through plan → draft → approval → schedule. `main` (PRs #101–#102, `docs/mara-automation-launch.md`): `rolling-plan.ts` and `channel-planner.ts` decide every slot's date, channel and native format on the server before any paid generation, with the cadence a hard limit on every 7-day window; `slot-lease.ts` takes a short database lease per slot (migration 0070) so two clicks or a cron and a click never generate the same slot twice; the AI call is given a fail-closed timeout (`lib/ai/config.ts`, `aiRequestTimeoutMs`) that the lease length is derived from; failed provider publishes are held for the owner, never retried on their own. `lib/voom/cadence.ts` holds the cadence rules; `lib/voom/automation-pause-state.ts` reads the emergency pause (migration 0059) |
| `lib/brand/` | Brand Kit v2 (migration 0075, formerly 0059): `context.ts` is the ONE reader generation uses (`loadBrandContext()` = core fields from `businesses` + the newest `brand_kits` row's brief, offerings, avoid rules, banned words, facts, notes, voice samples; distinguishes a genuinely missing kit from a failed read; kit read failures throw `BrandKitReadError`, required core/profile failures throw `BusinessContextReadError`, and both block generation); `versions.ts` appends versions while carrying unowned fields forward, retrying version collisions from the newest row; onboarding alone reuses identical snapshots for safe retry; `sections.ts` defines the Brand Hub sections and which fields and `businesses` columns each owns; `actions.ts` is the hub's save action; `read.ts` loads the version history and throws on unavailable reads; the Brand page offers retry instead of an empty editable kit; `extract.ts` + `extract-actions.ts` are the one AI read of the onboarding description (strict schema over our own option lists, never stored); slice 5 images: `assets.ts` (reference rules, caps, path ownership, list edits, the text-only visual style), `asset-storage.ts` (private `brand-kit` bucket, service role, one-hour signed previews, and saved-version reference verification after onboarding/Brand saves; physical deletion, including unsaved-upload removal, is deferred until concurrent and historical references can be protected), `image.ts` (logo colours from pixels, small JPEG for vision, with sharp), `vision.ts` (one image-reading call), `email-sync.ts` (logo and colours fill the email brand only where empty); slice 6 voice samples: `voice.ts` (one text-model call that writes three sample captions from a snapshot of the answers, and drops any using a banned word or copying a sorted sample) + `voice-actions.ts` (the server action, 20 per user per hour, stores nothing); slice 7 website: `website.ts` (address rules that refuse every non-public host, robots.txt, HTML to text, follow-up links, the capped text block, the homepage-look schema and prompt), `website-fetch.ts` (the guarded text fetch: every host checked, the connection pinned to the checked address through Node's own http/https request so a second DNS answer is never used, redirects re-checked, 10 s and 2 MB caps), `website-screenshot.ts` (headless Chromium through puppeteer-core, every request the page makes checked the same way but not pinned, so it runs only with `VOOM_WEBSITE_SCREENSHOT=on`; off in production since 2026-11-07), `website-actions.ts` (the two server actions, text and look, 10 per user per hour each, store nothing). Routes: `app/api/brand/assets` (upload, remove unsaved) and `app/api/brand/assets/describe` |
| `lib/ai/` | Connection to the AI text model (any OpenAI-compatible API; default Groq), plus the optional image-reading model (`AI_VISION_*`, off until `AI_VISION_MODEL` is set; Groq, OpenRouter or any OpenAI-compatible vision model). `main` added `usage.ts` + `pricing.ts`: every call records its provider attempts, tokens and estimated cost under an operation key (migration 0061, `ai_usage_*` tables) so credits can be reconciled against real spend; our vision calls go through the same recorder |
| `lib/mara/` | MARA's brain: chat prompt, tools, Reel production, video generation and polling, paid-media spending rules, Autopilot safety. `main` added native TikTok Video and YouTube Shorts plan cards on the same video engine, bucket, polling worker and 40-credit ledger (migration 0063, `docs/native-plan-video-generation.md`) |
| `lib/coordinator/` | The background "what should MARA propose next" engine: reads the plan, approvals and pause state, proposes and replenishes slots inside the cadence (`main`, PR #81 and #102: emergency pause/resume, approval integrity, rejected ideas replaced once) |
| `lib/media/` | Image/video generation providers, checking uploaded files, overlays |
| `lib/post/` | Post Studio: drafts, copy prompts (`prompt.ts`), brand context loader for posts (`server-data.ts`), assets, and `vision.ts` (slice 5b: one look at an uploaded photo with a brand hint before MARA suggests its caption) |
| `lib/social/` | Shared channel layer: channel list (`channels.ts`), connection status, readiness, publishing state |
| `lib/instagram/`, `lib/tiktok/`, `lib/youtube/`, `lib/linkedin/` | One folder per platform: OAuth connect, encrypted tokens, publish queue, publish worker, reconcile, insights. `main` added: **LinkedIn** personal-profile text posts only, owner-approved and manually published from `/app/linkedin`, own durable queue, five `LINKEDIN_*` env vars (migration 0062, `docs/linkedin-personal-publishing.md`); **YouTube** one canonical OAuth host, native MP4 upload of the owner's own file into a private `youtube-uploads` bucket with resumable 6 MiB chunks up to 50 MiB, verified before attaching, plus a cleanup worker (migrations 0064, 0066, 0067, `docs/youtube-*.md`); **Instagram** automatic renewal of the 60-day tokens by a 6-hourly cron, expired ones marked for reconnect (migration 0068, `docs/instagram-token-renewal.md`) |
| `lib/performance/` | Reads results (Instagram insights), ranks what worked, feeds hints into the next plan (`plan-context.ts`) |
| `lib/billing/` | Plans (free/pro/max), credits ledger, the guard that reserves credits before paid AI calls |
| `lib/campaign/` | Multi-channel campaigns |
| `lib/email/`, `lib/email-flows/`, `lib/contacts/` | Email sending (Resend), lifecycle email flows, contacts and audiences |
| `lib/trends/` | Trend intelligence (built, switched off by flags, not released) |
| `lib/rate-limit.ts` | Per-user limits on AI requests |
| `lib/legal/` | Contact details shown on the privacy/terms pages |

## Key flows
**Sign up / log in.** `app/signup/actions.ts` → Supabase sends a confirmation email → link lands on
`app/auth/callback/route.ts` (allowlist: `/app` and `/reset-password` only) → `/app`. Login:
`app/login/actions.ts` → `/app`. Every page/API checks the user with `getCurrentUser()` in
`lib/voom/server-data.ts`. `app/app/layout.tsx` sends logged-out users to `/login`;
`app/app/(shell)/layout.tsx` sends users without a finished onboarding to `/app/onboarding`.

**Continue with Google.** `app/components/GoogleButton.tsx` (on `/login` and `/signup`) submits
`continueWithGoogle` in `app/auth/google/actions.ts`, which asks Supabase for the Google sign-in
URL (`signInWithOAuth`, return address `/auth/callback?next=/app`) and sends the browser there.
Google → Supabase → the same callback route, which exchanges the code for a session → `/app`;
a new user has no business row, so the onboarding gate above takes over. Same email as an
existing email/password account → Supabase links the two to one account. The Google client ID
and secret live only in the Supabase dashboard (`handover/production-setup.md` A9); the
`GOOGLE_*` env vars are YouTube's, not login's.

**Forgot password.** `/login` → `app/forgot-password/` (action `requestPasswordReset`: always
replies "if that email has an account, we've sent a link", never reveals whether one exists) →
Supabase emails a link → `app/auth/callback/route.ts?next=/reset-password` exchanges the code for
a recovery session → `app/reset-password/` (page shows the form only with a live session; action
`resetPassword` validates like signup, calls `updateUser`, signs out every session for the
account with `signOut({ scope: "global" })`, then sends the user to `/login?notice=password_reset`
to log in with the new password; the login page shows a fixed notice for that key only). A dead
link goes to `/reset-password?error=link_invalid`, which offers a new one. The email sender and
link expiry are Supabase dashboard settings, not code: see `handover/production-setup.md`.
Missing today: 2FA.

**Onboarding.** `components/voom/onboarding/OnboardingWizard.tsx` (11 screens, one topic each,
five required answers, per-screen Skip and no global Skip; option lists in `lib/voom/onboardingData.ts`;
the Brand Brief screen is the Brand Hub component in local mode). Since Phase C (2026-11-02) it
wears the redesign's setup layout from `main`: a sticky header with the step list, a sticky intro
column with the designers' artwork on large screens, white answer cards with the 3D icons
(`onboardingIcons.tsx`; Manual / Assisted / Autopilot reuse main's three automation icons; since
the 2026-11-05 merge onboarding saves Manual or Assisted only, so the Autopilot card says "Starts
in Assisted" and the owner switches Autopilot on in Automations, where the plan is checked), the
"Need inspiration?" chips under the description box, and a light footer that notifications stack
above. Finish shows `SetupComplete.tsx` ("Your workspace is ready": the saved answers, the real
plan items from `/api/voom/workflow`, Edit links to the Brand page, "Go to dashboard"). A finished
account that opens `/app/onboarding` is sent to `/app` by the wizard itself, decided once at mount
from the page's `completedOnServer` flag; the page does not redirect, because the save's own
revalidation re-renders it and a server redirect there would hide the summary. Screen 2, "Give MARA your brand", takes
the website, a logo, up to 10 product photos and up to 5 past posts
(`components/voom/brand/BrandAssetsEditor.tsx`, shared with the Brand page): each file uploads
at once to the private `brand-kit` bucket, a logo gets two colours computed from its pixels,
and when image reading is configured MARA fills one line per image (marked as her guess; asked
for one short sentence under 160 characters, stored up to 240; a longer line is cut at a sentence
end by `trimToSentence` in `lib/brand/assets.ts`, never mid-word).
A "Read my website" button next to the field (or Continue / Skip with an address not yet read)
starts two server actions side by side in the background (slice 7, `lib/brand/website-actions.ts`):
the site's text (homepage plus up to four same-site pages about, services, products, menu, shop or
pricing), from which MARA's text model drafts the description into the empty box ("From your
website"), and, with image reading on, one homepage screenshot the vision model turns into the
site's look (two colours, a look line, style tags). Status shows under the field and above the
description box; a failure offers "Try again" / "Try reading again" / "Back to the website". The site's colours
become the "From your website" palette, kept beside the logo's and used only when nothing else is;
the owner chooses which palette and which colour leads (`components/voom/brand/BrandAssetsEditor.tsx`).
"Send to MARA" on the description screen
calls `extractBrandDescription` (`lib/brand/extract-actions.ts`, one structured AI read via
`lib/brand/extract.ts`, 12 s wait, 10 reads per user per hour; since slice 7 the site's text goes in
the same call, the description winning on conflicts): what she found is prefilled
into the screen that asks for it, marked as her guess, and facts wait under Facts on the
Brand Brief screen until confirmed; a failed read falls back to the keyword guess
(`detectIndustry`) for the category as before. The voice screen (slice 6) asks MARA for three
sample captions when it opens (`lib/brand/voice-actions.ts`, 8 s wait, the same answers never
asked twice); the owner taps "Sounds like us" / "Not us" (`components/voom/brand/VoiceSamples.tsx`,
shared with the Brand page's "Write 3 new samples") and only tapped captions are saved as the
kit's `voice_samples`. Finish →
`saveOnboarding` in `lib/voom/mutations.ts` → writes `profiles` and `businesses` (website goes
only to the email brand table; the automation level is saved as the real mode the plan allows)
and appends `brand_kits` version 1 with the brief, offerings, rules, banned words, notes,
confirmed facts, plus `facts_unconfirmed` (facts MARA found that were not ticked; never read
by generation), `provenance` (which saved values are MARA's reading, accepted unchanged),
the image references (`assets` column) and `colours`. The required kit append must succeed before
a new business is marked onboarding-complete; partial failures retain the answers and report
which stage needs retry. Existing completion flags remain compatible. Website/email decoration
remains optional and separate. The logo and colours then
fill the email brand only where Settings → Email identity is still empty. Design and remaining
slices: `docs/brand-kit-v2-design.md`.

**Plan → content → approval → publish.**
1. Daily cron `/api/cron/weekly-plans` or the "Build plan" button (`/api/plan`) runs `lib/voom/workflow/service.ts`.
2. It creates slots for the next 7 days from posting frequency and chosen channels, and MARA writes drafts.
3. User edits/approves in Studio or Approvals (`/api/posts/*`). Approval state is locked server-side. The editor can also cancel an approval (stops auto-publishing, removes the calendar entry) or delete a post for good (`DELETE /api/posts/[id]` → `deletePostDraft`: calendar entry, queue row, stored file, then the draft; refused while Instagram is publishing it and always once published).
4. Approved + scheduled + has a visual → goes into the platform's publish queue table.
5. Worker crons (`/api/cron/instagram-publish` etc., every 5 min) publish and record only provider-confirmed results.

**AI generation.** Copy: `lib/ai` with strict JSON output validated by zod. Post Studio (copy,
Story, import suggestions) and the weekly plan read the brand through `lib/brand/context.ts`;
when the account has a Brand Kit with content, the prompt payload gains a `brandKit` block and
the system prompt a BRAND KIT rules section, otherwise both are exactly as before. With brand
images or colours the block also carries `visualStyle` (palette, logo, product and past-post
descriptions as text, never files) and one extra rule tells MARA to fit every visual prompt to
it. Caption suggestions for an uploaded photo ("Existing content", `POST /api/posts/[id]/suggest`):
when the vision model is configured, MARA first looks at a small JPEG copy of the photo with a
brand hint (name, kind, offerings, product photo descriptions; `lib/post/vision.ts`, 40 looks
per user per hour) and the text model writes for that reading next to the brand context; the
response returns what she saw. Videos, vision off, or a failed look: metadata only, as before,
and the response says MARA has not seen the file. Images: `lib/media/provider.ts` (text prompt
only today; the image model never sees the owner's files). The shared video service also loads the Post Studio brand context before constructing its ports.
A failed kit or required business read blocks new provider submission and maps to a retryable 503 at interactive
Plan/Post/Reel/native generation boundaries; valid missing kits retain the prior flow. Videos: `lib/mara/video-*` with a polling worker
every 2 min. Credits are reserved first by `lib/billing/entitlement-guard.ts`.

**Analytics.** `/api/cron/instagram-performance` (every 6 h) stores snapshots →
`lib/performance/*` → shown on Performance and passed as hints to the next plan (Instagram only).

## Database (main tables)
- Account: `profiles`, `businesses` (brand answers + plan + settings, one row per user), `brand_kits` (Brand Kit versions: append-only, one row per save; users can read and add their own, never edit or delete)
- Plan and content: `marketing_plans`, `content_calendar_items`, `mara_drafts`, `post_draft_assets`, `reel_draft_assets`, `mara_media_generations`
- MARA chat: `mara_conversations`, `mara_messages`, `mara_pending_actions`, `mara_tool_runs`
- Per platform: `*_connections`, `*_connection_secrets` (encrypted tokens), `*_oauth_states`, `*_publish_queue`, `*_performance_snapshots` (instagram, tiktok, youtube)
- Billing: `voom_credit_ledger`, `voom_rate_limits`
- Email/contacts/campaigns: `contacts`, `audiences`, `voom_campaigns*`, `voom_email_*`, `campaign_*`
- Trends: `trend_*` (unreleased)

Every table has row-level security: a user can only read their own rows. Server code that uses
the admin key (`utils/supabase/admin.ts`) bypasses that, so it **must** filter by the owner itself.

## What `main` built (16 to 31 October 2026, merged 2026-11-01)
The other developer's 73 commits, by theme, with the file to read for each. Everything here is
in this branch and described in the tables above where it changed a folder.

| Theme | What it does | Read |
|---|---|---|
| Figma redesign (PRs #84–#91) | Every screen rebuilt on one light design system: shell with sidebar, top bar and phone bottom bar; Today, Create, Content, Marketing Plan, Approvals, Automations, MARA, Calendar, Contacts, Channels, Performance, Settings; homepage, login, signup; the setup wizard's layout, artwork and 3D icons (now worn by our 11-screen wizard); a motion system with page transitions, `data-haptic` taps and a reduced-motion switch; stacking notifications that coalesce repeats. No dark design exists for the public screens. | `components/voom/redesign/ui.tsx`, `components/voom/shell/*`, `components/voom/motion/*`, `components/voom/ui/ToastHost.tsx`, `tests/redesign-batch-*.test.mjs` |
| LinkedIn (PRs #92–#94) | Personal-profile text posts, approved by the owner and published manually from the LinkedIn workspace; LinkedIn is a planning channel in the Marketing Plan but not in MARA's automatic generation allowlist. Needs the five `LINKEDIN_*` env vars (unset on dev). | `docs/linkedin-personal-publishing.md`, `lib/linkedin/*`, migration 0062 |
| Native TikTok / Shorts videos (PR #95) | TikTok Video and YouTube Shorts plan cards generate through the existing video engine and 40-credit ledger; one generation per draft at a time. | `docs/native-plan-video-generation.md`, migration 0063 |
| YouTube uploads (PRs #96–#99) | One canonical OAuth host; the owner's own MP4 uploaded in resumable chunks to a private bucket, verified, then attached to the draft; fair cleanup of abandoned uploads. | `docs/youtube-canonical-oauth.md`, `docs/youtube-native-mp4-upload.md`, `docs/youtube-resumable-uploads.md`, migrations 0064, 0066, 0067 |
| Instagram token renewal (PR #100) | A 6-hourly cron renews long-lived tokens before their 60 days end; lapsed ones are marked expired so the owner reconnects. Vercel production only. | `docs/instagram-token-renewal.md`, migration 0068 |
| AI usage and cost (PR #82) | Every AI call records attempts, tokens and estimated cost under an operation key; credits can be reconciled against spend. | `lib/ai/usage.ts`, `lib/ai/pricing.ts`, migration 0061 |
| Automation safety (PRs #81, #101, #102) | Emergency Pause all / Resume for MARA's automation, approval integrity (approved content is versioned and locked), cadence as a hard limit on every rolling 7-day window, single-flight slot generation with a database lease, a fail-closed AI timeout, failed publishes held for the owner. | `docs/mara-automation-launch.md`, `lib/coordinator/*`, `lib/voom/workflow/{rolling-plan,slot-lease,channel-planner}.ts`, migrations 0059 and 0070 |
| Worker schedules (PR #102) | The Supabase Cron definitions rewritten as one guarded file; secrets read from Vault. Not yet re-run on the dev project. | `docs/scheduled-workers.md`, `supabase/ops/schedule-workers.sql` |
| Test harness | Next.js entry-point export rules; the headless-Chrome helper used by every layout test. Its known weaknesses (a leaked profile folder per scenario, no page-script timeout) are open items in `handover/next-session.md`. | `tests/helpers/rendered-surface.mjs`, `docs/baseline.md` Notes |

### Merged 2026-11-05 (`main` at `1ab2826`, PRs #103 to #110)
| Theme | What it does | Read |
|---|---|---|
| Automation mode normalisation (PR #103) | One reading of the stored mode (`automationModeState`: saved / legacy answer needing confirmation / unset = Manual). Onboarding saves only Manual or Assisted and only a mode the plan includes (`onboardingAutomationMode`; our wizard's Autopilot card says "Starts in Assisted"); Settings never writes the mode; the Automations control is the one place Autopilot is switched on. Migration 0071 enforces plan entitlement on `businesses.automation_level` in the database; 0072 refuses a coordinator-created email flow unless the owner is in a confirmed, plan-included mode. | `docs/automation-mode-normalization.md`, `lib/voom/automation.ts`, migrations 0071, 0072 |
| MARA launch readiness (PR #104) | Launch checks for MARA's scheduled work: today's schedule and approval messages (`lib/voom/today-schedule.ts`, `lib/post/approval-message.ts`), Instagram publish readiness, coordinator state. | `docs/mara-automation-launch.md`, `tests/mara-launch-*.test.mjs` |
| App icons (PRs #106, #107) | One app icon for the tab, Apple touch icon and the logo components, aligned with the TikTok listing (`VOOM_APP_ICON` in `lib/voom/brand-assets.ts`, `app/icon.png`, `app/apple-icon.png`). | `components/voom/shell/VoomLogo.tsx`, `app/layout.tsx` |
| YouTube compliance launch (PR #109) | Owner-run YouTube data erasure and retention (data route, deletion delivery, a credential-revocation outbox, 28-day maintenance inside the reconcile cron), legal pages updated, a separate Cloudflare worker that keeps a deletion register (`workers/youtube-deletion-register/`, its own `package.json`, excluded from our lint and typecheck). Migrations 0065 (retention tables) and 0069 (deletion events). | `docs/youtube-compliance-release.md`, `docs/youtube-data-retention.md`, `docs/youtube-deletion-delivery.md`, `docs/youtube-deletion-register-runbook.md`, `lib/youtube/*`, migrations 0065, 0069 |
| Google site verification (PR #110) | A static verification file served at the site root. | `public/google64d37fb3f3955a22.html` |

## Background jobs (Supabase Cron unless noted)
instagram-publish (5 min) · youtube-publish (5 min) · tiktok-publish (5 min) · youtube-reconcile
(10 min) · tiktok-reconcile (10 min) · media-generation (2 min) · email-flows (15 min) ·
instagram-performance (6 h) · youtube-performance (hourly) · instagram-token-refresh (6 h, `main`) ·
weekly-plans (daily, Vercel) · linkedin-publish (every 5 min, Vercel; `main`) ·
trend-collection (daily, Vercel, off by flag). All require `Authorization: Bearer <CRON_SECRET>`.
The routes live in `app/api/cron/*` (13 today). `main` rewrote the Supabase schedules
(`supabase/ops/schedule-workers.sql`, `docs/scheduled-workers.md`); they are not yet re-run on the
dev project (`handover/changes-log.md`).

## Configuration
All keys go in `.env.local` (copy from `.env.example`). Never commit real values. Anything starting
`NEXT_PUBLIC_` is visible in the browser; everything else is server-only.

## Not built yet
2FA · LinkedIn company pages (personal text posts exist since the merge) · Stripe billing ·
Instagram import (`docs/brand-kit-v2-design.md`, slice 8) · the brand kit in Reel video
plans (slice 9) · reference images in image generation · 3D icons for the six avoid-rules and the
LinkedIn "coming soon" card (plain cards today).

## Local approval-safety candidate — 24 November 2026

Not deployed. `approvePostDraft` now requires the browser-reviewed content version and delegates
to service-role RPC `approve_reviewed_post` in proposed migration 0080. It locks decisions and
the owned draft, validates state/media/future schedules and records the exact version. Approval
cards additionally compare the card revision (`updated_at`) and the displayed draft version.
Standalone calendar proposals/updates finalize atomically; draft-backed calendar edits use the
source editor. Calendar/Instagram queue synchronization checks the still-approved version under
a draft lock. Existing provider workers, native consent/declarations and publish confirmation
remain authoritative. This candidate requires independently reviewed migration + app release;
no hosted database has received migration 0080.

## Local Step 1B review follow-up — 24 November 2026

Not deployed. Automatic Instagram publishing has a 20-minute grace measured from the
owned draft's approved schedule, never the queue retry timestamp. At the cutoff, unsubmitted
work becomes terminal failed (`instagram_schedule_expired`); existing provider submissions
permit read-only reconciliation only. Claim, retry, synchronization and worker boundaries
enforce this policy. Future schedule choices require at least one minute of lead.
Versioned explicit owner rescheduling parks unclaimed queues before metadata sync so an old
due time cannot be claimed during the handoff. Native editor declarations and consent remain
required. Legacy non-Instagram approval cards route to the appropriate editor.
See `docs/approval-safety-review-followup.md` for implementation, validation and rollout order.

## Local Step 1C cancellation boundary — 24 November 2026

The canonical reschedule RPC rejects future scheduling of any cancelled Instagram/TikTok/
YouTube queue under lock; unscheduling retains the cancelled row unchanged. Reactivation
requires fresh explicit reviewed platform approval, never an ordinary reschedule or Post now
shortcut. Expired provider-owned Instagram jobs permit bounded read-only reconciliation only.
SQL-first rollout requires fencing old workers and approval writes until the new app is active;
see `docs/approval-safety-staging-plan.md`. No hosted changes were performed.

### Brand reliability review corrections — 27 November 2026 (local candidate)

The legacy Reel composition fallback refuses a nonempty saved Brand Kit before card mutation
or AI use, because it cannot enforce arbitrary owner restrictions across both AI and deterministic
copy. Businesses with genuinely empty kits use verified core context. Polling still enforces the
existing local hard timeout during context outages; no new submission or publishing is introduced.
Storage deletion is conservatively deferred: owner folder scope and a newest-row query cannot
protect historical versions and concurrent wizard saves atomically with object deletion. A future
collector needs an independently reviewed reference/lease protocol. See
`docs/brand-kit-reliability-review-corrections.md` for remaining generation bypasses and test evidence.


## Isolated Release A read projections (2026-11-29)

The Calendar adds `lib/voom/calendar-standalone.ts` and its client-safe view helper
for owner-filtered, bounded date-window reads of standalone Instagram drafts and
saved entries. `lib/voom/attention.ts` supplies one deduplicated summary;
`attention-server.ts` projects the existing owner-scoped workflow and decision
reads into it. These modules make no publishing or approval decisions. Release A
preserves Production's refresh callbacks and navigation policy; the experimental
refresh/Plan-loader architecture is excluded. See `docs/job-a-release-a.md`.


## Wave 0 local candidate (30 November 2026)

`lib/voom/plan-attention-read.ts` orders one Marketing Plan page's reads of the
existing workflow GET and atomically supplies its snapshot/attention counts.
It does not add a Plan workspace endpoint, shared router controller or cross-tab
protocol. `TikTokVideoUpload` uses the existing private ingestion service and the
new service-role-only 0083 attachment RPC; the existing publishing/consent path is
unchanged. The migration is prepared locally, not applied to a hosted database.
See `docs/wave-0-completion.md` for cutover, rollback and verification limits.

The 1 December synchronization correction adds local migration 0084:
`sync_approved_tiktok_draft` locks the owned draft then its queue and verifies
the exact approved content version, schedule and confirmed consent record before committing Calendar and
queue mirrors together. The service supplies the version returned by its saved
write/reschedule. Approval, attachment and publishing RPCs are unchanged. The
new function is service-only and grants no approval. It is not applied hosted.
The request carries its original confirmation, including fingerprint and
confirmation time/identity. 0084 rejects a changed record or mismatched queue
settings under the draft lock, even when the content version has not changed.

## Wave 0 client asset boundary — 2 December 2026

`lib/brand/assets-client.ts` holds dependency-free asset types, constants and editing/colour helpers. `VoomProvider` imports this module directly so its client graph does not initialize Zod. `lib/brand/assets.ts` retains the unchanged reference schema and `cleanBrandAssets`, and re-exports the helpers for existing callers. Other Brand page validation paths are outside this targeted Wave 0 correction.


### Wave 0 staging follow-up (local, 2 December 2026)

Successful Post editor approval cancellation emits the existing `voom:data-changed`
event so Calendar and its publishing queue both reload authoritative data.
The shell completes server sign-out before broadcasting an owner-scoped
`SIGNED_OUT` message on the same-origin `voom:account-boundary` channel.
Other tabs reuse the existing account boundary to clear counts and fully navigate
to login without waiting for focus. Messages contain no credentials and grant no
access. Supabase auth events remain the fallback if BroadcastChannel is unavailable.

### Wave 1 setup channel availability (2026-12-02)

The existing onboarding now offers Instagram, TikTok and LinkedIn. Its LinkedIn card reads
`/api/integrations/linkedin/status` through the existing authenticated route and describes
personal-profile text posts. Selection uses the same business/Brand Kit preference save.
No new component, data model or publishing path. Full kickoff: `docs/wave-1-customer-flow.md`.

### Wave 1 navigation (2026-12-02)

`components/voom/shell/nav.ts` defines Home/Plan/Create/Library/Results/Brand, the five phone
tabs and footer Channels/Settings. Parent selection covers legacy and nested URLs.
`ContextNavigation` keeps Plan tools and Library views available across their existing pages.
New `/app/home`, `/app/library`, `/app/results` pages reuse Today/Content/Performance loaders
inside the same authenticated shell; the original routes survive. No read model or schema
changes. Plan's badge reuses the bell's owner-scoped attention count. Mapping and validation:
`docs/wave-1-navigation.md`. Broader Plan/Library workflow consolidation remains later work.

### Wave 1 three-screen setup (2026-12-02)

The onboarding route now uses `ThreeScreenOnboarding`. Pure draft/flow helpers live in
`lib/voom/setup.ts`, server validation in `setup-schema.ts`, and authenticated progress,
prepare and completion actions in `setup-actions.ts`. Progress is a namespaced answer in the
existing Brand Kit version table, plus an owner-bound local recovery copy; it is not confirmed
brand context. `saveOnboarding` has a narrow three-screen option that preserves uncollected
fields and defers completion. The existing planning-only route receives an optional bounded
weekly note for this run, then a fresh workflow read gates completion and a full navigation to
Plan refreshes the shell's saved business state. No schema/publishing/permission change.
`docs/wave-1-onboarding.md` records preservation rules, exact screens, checks and remaining QA.

### Wave 1 words-first Plan (2026-12-02)

Plan's explicit build uses planning_only. `PlanWordsReview` and the owner-guarded
`/api/plan/items/[id]/words` route provide CAS text saves, non-mutating AI change proposals,
words-only review and an explicit costed image handoff. `words-service.ts` stores a versioned
text fingerprint in existing content_meta planning metadata; it grants no publishing approval.
`produceWorkflowMedia` accepts an optional reviewed version/approved caption, checks freshness
around reservation and uses existing uniqueness/refund rules for the new attempt identity.
Existing final platform editors and Wave 0 approval/version gates remain authoritative.
No schema change. Details, scope limits and pending browser QA: `docs/wave-1-words-first-plan.md`.

### Wave 1 weekly review (2026-12-02)

`WeeklyReview` consolidates the rolling week's words/media/final states and explicit per-version
review selections inside Plan. `/api/plan/weekly` reuses Slice 4 for bulk words and costed image
handoff, with current aggregate affordability and existing atomic per-item spending guards.
`weekly-review-service.ts` uses CAS planning-metadata receipts for duplicate suppression and
per-item results; a separate status lookup never re-executes work. Unresolved attempts stay
visible and are not automatically reclaimed. Credit summaries have an optional strict-read mode
used only by this path. Final bulk approval is not exposed: the existing cancellation-rearming
approval RPC needs an atomic cancellation-refusing variant first. No schema/publishing change.
See `docs/wave-1-weekly-review.md` for the exact safety boundary and validation.

### Wave 1 cancellation-safe final weekly approval (2026-12-03, local candidate)

0085 adds immutable service-only Instagram approval-withdrawal history and queue version binding.
Draft/decision/queue triggers capture withdrawn versions; old approval and Calendar-sync RPCs
check the fence under their existing locks. Direct status/queue writes cannot rearm a fenced
version. An owner-reviewed saved new version remains supported. The new weekly RPC checks
exact version/words, media, current publishing permission and schedule before delegating to
0080 authority. `approvePostDraft` then reuses existing synchronization. Weekly review reads
withdrawal history and uses the existing durable batch receipts for explicit final confirmation
and per-item outcomes. Native consent platforms retain individual editors. Schema-first cutover,
legacy-writer limits, historical fence reconciliation and pending native/browser gates are in
`docs/wave-1-final-bulk-approval.md`; no hosted migration or deployment was performed.

### Wave 1 final UX corrections (2026-12-03, local)

Onboarding translates failed first-week builds into saved-setup/retry copy instead of the
shared Replenish message about an existing plan. Its readiness/completion gates are unchanged.
Words-only weekly batches validate the week once, then refresh each selected post's words and
withdrawal history before the existing version/fingerprint/CAS confirmation. Paid generation
and final approval retain their full-snapshot checks. The shared data-changed event remains
responsible for the parent refresh, removing the redundant explicit refresh callback.

### Onboarding exit and words-only confirmation (2026-12-03, local)

All setup screens share a Sign out control. It flushes serialized progress, uses an owner-checked
wrapper around the existing logout and cross-tab sign-out helper, clears the current owner's
recovery cache/previews/counts, and fully navigates to login. Durable Brand Kit progress survives.
Words-only weekly mutation now uses `confirmPlanWords`: fresh owned row, withdrawal check and
shared words-validation/CAS write, without the picture quote/readback DTO. Initial weekly
preflight and durable batch claims/results remain; paid and final approval paths are unchanged.

### Google self-service account ownership enrollment (isolated candidate)

`/api/auth/connect-google` and Settings → Account details add fresh password + independently verified Google OIDC proof before a UUID-scoped ownership approval. `lib/auth/google-connect-*` validates Google signatures/nonces and orchestrates the one-use request. Migration 0094 keeps private proof audit/request state, service-only approval RPC and future password-first enrollment. The existing Google OAuth callback and identity linking remain Supabase-managed. Feature is off unless explicitly configured; no Production activation accompanies these source changes. See `docs/releases/google-self-service-connect.md` for limits and release/rollback.

### Google Connect expiry and accepted browser behavior

The candidate returns the original DB request deadline and remaining time to a browser guard in `lib/auth/google-connect-window.ts`. The guard removes the Google iframe at expiry; private request-status GET checks the current UUID/session/cookie/DB binding before a Google credential can be submitted. Native timer calls retain their browser global receiver. The API GET uses the required NextRequest type. Real isolated sandbox ownership proof, audited approval and same-UUID Google login passed; the temporary sandbox gate was closed. See `docs/releases/google-connect-acceptance-status.md`. Local server/trust records are excluded from the release.


### Track A completion: discovery policy and standalone Plan read (12 December 2026)

`lib/voom/feature-visibility.ts` is the one browser/server discovery policy. The public
build-time switch `NEXT_PUBLIC_VOOM_DEFERRED_FEATURES` defaults off; only `1` restores
deferred entry points. Menu, search, setup/Create channel discovery, Channels,
Brand/Settings, Plan links, Automations discovery and the Results management link use it.
Owned channel history/selections retain management access; deep routes, saved values,
provider jobs and authorization are unchanged. This is not an emergency stop.

Plan's `OneOffPlanPosts` calls read-only `/api/plan/one-off`, authenticated and fenced to
its current owner header. Existing Library readers accept an opt-in `standaloneOnly`
filter, applied before their bounds, without changing default Library reads. Canonical
Library queue states and the shared UnifiedEditor are reused. Standalone records are
shown independently of active Plan existence, never merged into rolling slots, weekly
approvals, cadence coverage or Calendar. Draft times say Time set; null times say
Unscheduled. Published/rejected history stays in Library. Reads change no records and
require no migration. Details and pending manual checks: `docs/track-a-completion.md`.


### Plan sibling identity correction (12 December 2026, local only)

OneOffPlanPosts has a stable `one-off:${ownerId}` key distinct from WeeklyReview's owner key.
This preserves React identity when the attention-loading paragraph is inserted/removed; it
prevents orphaned copies without altering one-off read state, slots or approval logic. The
new full-Plan reconciliation fixture tests these components together. See
`docs/qa-plan-001-correction.md` for owner evidence, regression checks and release limits.

### Local Plan slot recovery checkpoint (not release-ready)

Migration 0110 adds service-only slot-attempt receipts alongside the existing
0070 fenced leases. The dedicated authenticated Plan resumption worker reads
only due receipts produced by the new path; saved output is reused and unknown
provider submissions are held rather than replayed. The original plan, slot and
stage are carried to fresh workflow authorization. The migration and cron have
not been deployed; important remaining safety and acceptance work is recorded in
handover/next-session.md.

Video start now holds unknown provider submissions as active queued jobs with
reserved credits. Hard timeout cannot release that barrier. Accepted handles
are conditionally re-recorded after a lost DB acknowledgement, and polling
reasserts credit settlement; unknown provider expenditure is recorded separately
from Voom credit state. Operator reconciliation, provider-spend races and a complete
integrated recovery journey are still pending (see handover).

Workflow image submissions now keep their active job and reserved credits if
submission or delivery acknowledgement is uncertain; a stale processing image
is not automatically retired and re-submitted. This is only an interim safety
hold, not a complete recovery path. Local migration 0112 atomically attaches
images against a pre-provider content-version and asset-path fence; uncertain
reservations still need actionable reconciliation.
See `handover/next-session.md`; do not deploy this incomplete candidate.
