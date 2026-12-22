# Decisions log

Every important decision goes here, newest at the top. One entry per decision. If a later
decision reverses an earlier one, add a new entry and mark the old one "Replaced by: <date/title>".

## Template
```
## YYYY-MM-DD: <short title>
- Decision: what we decided, in one or two sentences.
- Before: what the architecture/plan/behaviour was until now.
- Why: the reasons, and the alternatives we rejected.
- Prompted by: what made us decide now (a bug, a finding, a user need, a cost).
- Consequences: what this changes or makes harder; follow-ups.
- Status: Active | Replaced by …
```

---

## 2026-12-16: Restrict the first Production PostOnce pilot to Duet and Stitch OFF
- Decision: The first Production pilot may use a single allowlisted business and an explicitly consented video only when both Duet and Stitch are OFF in the saved choices and the queued send. Refuse mixed choices at confirmation and again before create-post. Hide and refuse the PostOnce connection and consent entry points outside the allowlist.
- Before: The 0103 database gate accepted all explicit interaction combinations, and the deployed `b906f5ac` pilot runner could send mixed choices if its other stops were released.
- Why: The S5 private OFF/OFF post was checked in the creator app. S6 proved public visibility but not each individual Duet/Stitch setting; the viewer Share menu groups content reuse. TikTok documents explicit disable flags, while PostOnce confirmed forwarding them, but a mixed public outcome has not been independently observed.
- Prompted by: Owner's restricted-pilot direction after S6 and the publishing-disabled Production release.
- Consequences: A local-only application correction; no migration, Production change or send. A later one-send Production pilot must verify the OFF/OFF result in the owner app before considering broader interaction settings. See `docs/postonce-restricted-production-pilot-20261216.md`.
- Status: Prepared locally; not committed or deployed. Both Production stops remain engaged.

## 2026-12-03: Billing reflects the existing starter Assisted exception
- Decision: Render the Billing mode list from the existing permission helper and the account's matching credit-summary eligibility. Eligible Free shows Manual and Assisted, with explicit limits on the one-time image gift; legacy Free and paid accounts retain their mode lists.
- Before: Billing always used the generic plan mode list and contradicted the eligible Free account's effective Assisted mode.
- Why: Correct the confirmed staging P2 without changing any authorization, pricing, allowances or cohort rules. Missing or unverifiable eligibility does not advertise Assisted. Exhausting image credits does not remove the receipt-based Assisted entitlement.
- Prompted by: Explicit local-only Billing display correction request after browser acceptance.
- Consequences: Pure display component and focused markup tests; no server billing imports enter its runtime graph. Migration 0087 stays byte-identical. Earlier protected-browser evidence covers the previous candidate; the corrected display has local rendered-markup/build verification only.
- Status: Implemented locally; commit requested, no push or hosted changes.

## 2026-12-03: Wave 2.1 scoped Free trial — clarification and design stop
- Approved clarification: Genuinely new Free accounts may use Assisted and must be able to spend exactly 15 starter credits on three five-credit AI images. Preserve old customers and all other Free restrictions.
- Finding: Current grants/purchases share a monthly balance with no reservation funding attribution. Plan-only gates cannot express a new-account-only trial. Ordinary grants also expire from balance at month rollover.
- Proposed design: Account-creation-only receipt, one starter-funded allocation column on the existing ledger, atomic starter spending and account-aware Assisted/image gates. Recommend a nonexpiring one-time image gift; monthly allowances retain current behavior. No second credit ledger.
- Status: Design only, awaiting review under the user's explicit stop condition. No grant, migration, entitlement or default-mode implementation. Proposal: handover/wave-2-1-starter-credit-design.md. Three isolated diagnostic checks and targeted lint pass.


## 2026-12-03: Approved atomic weekly-note correction implemented locally
- Decision: Implement the previously proposed single service-only database function and bounded POST-RPC application wiring. The user explicitly approved local implementation/testing and local commit; hosted changes remain unauthorized.
- Result: Migration 0086 locks the owned Plan, retains current/previous business weeks, detects stale text and merges into the latest metadata. No new table/column/trigger. Keep the existing UI, onboarding, week fencing and 800-character behavior.
- Validation: 24 focused SQL/service/transport/migration-order tests pass, TypeScript and targeted lint pass. Native PostgreSQL startup was blocked by sandbox shmget EPERM; independent-session and real PostgREST HTTP checks are prepared but unexecuted.
- Status: Implemented locally, ready to enter separately authorized isolated staging validation; not staging-accepted or Production-ready. No confirmed P0/P1/P2 from local checks. Earlier proposal entry is superseded by this approval/implementation record.
- Detail: handover/wave-2-weekly-note-persistence-correction.md.


## 2026-12-03: Weekly-note atomic persistence proposal — superseded by approved correction
- Finding: The full source_summary CAS serializes history into the PostgREST URL; the real client produces a 43,378-byte URL with 52 full notes. The history is unbounded.
- Proposed decision: Add one service-only database function to lock the Plan row, check the previous note, merge into current metadata and retain only the current/previous business week atomically. No new table/column/trigger. Keep the accepted UI and validation.
- Why: A note-only filter can lose concurrent metadata. The existing timestamp trigger has no strict uniqueness/version invariant; an isolated counterexample confirms it cannot replace the full-value guard safely.
- Status: PROPOSED, not implemented or approved. Per the task's requirement 9, stop before implementing a required migration. Candidate a0aabd9 is blocked for staging; hosted verification is pending.
- Detail: handover/wave-2-weekly-note-persistence-proposal.md. Diagnostic tests are transport/design evidence only, not a completed persistence fix.


## 2026-12-03: Confirm Wave 2 follow-up decisions (not implemented in Wave 2.0)
- Decision: New accounts will receive **15 starter credits**, enough for three pictures at five credits each.
- Decision: Hide YouTube from **new customer setup only**; preserve existing connections, scheduled content, OAuth and publishing.
- Decision: Proceed with Gurnoor's unified post editor **after the Plan weekly-note feature**.
- Prompted by: Explicit product decisions supplied with the Wave 2.0 weekly-note task.
- Consequences: Separate subsequent slices. Wave 2.0 implements none of these three changes or the Creative Director.
- Status: Approved for subsequent work; implementation pending.



## 2026-12-02: Notify existing readers and other tabs after successful mutations
- Decision: Emit the existing data-change event after successful Post approval cancellation. Return from server sign-out only on success, then notify same-origin tabs for the same owner through BroadcastChannel and navigate to login.
- Before: Calendar refreshed its own grid but not the publishing queue; server-only cookie removal left other tabs' editors visible until Supabase detected the change on focus.
- Why: Reuse existing data readers and account-boundary clearing without importing Release B or changing authorization, scheduling or publishing.
- Consequences: Unsupported/disabled BroadcastChannel retains existing Supabase event detection. Failed sign-out sends no message and shows a retry error. Protected staging rechecks are required before releasing this local follow-up.
- Status: Active (local branch only)


## 2026-11-23: Narrow Instagram deauthorize/data-deletion callbacks (local, not released)
- Decision: Add the two Meta callbacks with one private receipts table (`0078`) and four service-only functions. Deauthorize = the existing Disconnect for the exact matching Instagram id. Deletion = automatic token removal, then an operator-run erasure and a recorded human review; the status page shows real progress and never says complete early. Runbook: `docs/instagram-callbacks.md`.
- Before: No callback endpoints; Meta's Business login settings had both URLs empty. Deletion only by email (`/data-deletion`).
- Why: Meta App Review guidance asks for both URLs. The full lifecycle work (`4aeac7c`, 51 files, changes publishing/renewal/insights, native-PostgreSQL and provider gates open) is too large to release safely now. Its verified signature/request code is reused unchanged except an optional verification-only fallback secret.
- Prompted by: Owner choosing Option B before submitting the three-permission Instagram review (2026-11-23).
- Consequences: Publishing, scheduling, renewal, insights and MARA code are untouched; they already stop when a connection is disconnected. Matching depends on Meta's `user_id` equalling the stored `/me` id — confirm with one real callback; mismatches go to review, never to the wrong account. Needs a Production migration, env vars and a deploy (separately authorised), then the Meta URLs. The branch is opted out of Vercel Previews (generic Preview env uses the Production database). Accountable deletion-request operator: the VOOM owner; no access granted to anyone else; final responsibility to be confirmed before activation.
- Status: Active

## 2026-11-07: Website reader pins the checked address; the homepage screenshot is off unless switched on; our branch opts out of Vercel previews
- Decision: (1) The website text reader (`lib/brand/website-fetch.ts`) now connects only to the address that passed the public-address check: Node's own http/https request with a pinned `lookup` (`pinnedFetch`, `pinnedLookup`), one fresh connection per request, instead of the platform `fetch` doing a second lookup. (2) The homepage screenshot (`website-screenshot.ts`, via `readBrandWebsiteLook`) runs only when `VOOM_WEBSITE_SCREENSHOT=on`; unset means off, nothing spent, the wizard says "The homepage look is off". (3) `vercel.json` lists `merge-main-2026-10-31` under `git.deploymentEnabled: false`, so pushes to our branch create no preview deployment.
- Before: Both reads resolved the host, refused private addresses, then let `fetch` or Chromium resolve the name again; a hostile site could answer our check with a public address and the connection with a private one ("DNS rebinding", a known limit since 2026-10-28, a planned fix since 2026-10-30). The screenshot ran whenever a vision model was configured. Our branch had no preview opt-out.
- Why: The teammate's Codex review of PR #111 (2026-11-05) named the rebinding gap and preview isolation as blockers; both were ours to fix. Pinning closes the text reader's gap fully. The browser cannot be pinned the same way: it does its own lookups for every image, script and font a page loads, and Chrome's `--host-resolver-rules` can pin only hosts known at launch; mapping every other host to "not found" would break most sites' styling and give a misleading picture. Rejected: a local proxy in front of Chromium (more moving parts than the feature is worth before launch); leaving the screenshot on in production (the review's point stands). The flag keeps the local experience and lets production switch it on once the browser path is hardened.
- Prompted by: Codex review of PR #111, points 1 and 7; Gurnoor's OK on 2026-11-07.
- Also decided the same day (Gurnoor): **PR #111 merges before the teammate's PR #108**, so the seven overlapping auth files are resolved by them on top of `main` (their recovery flow wins, our Google button stays); and the screenshot comes back through **Cloudflare Browser Rendering** (an isolated browser outside our network) as the task right after the merge, rather than a filtering proxy inside our function. Checklist and message: `handover/pr-111-handoff.md`.
- Consequences: Sites behind hosts with several addresses connect to the first one Node picks from our list (all of them passed the check). No kept-alive connections across requests (five short connections per read, measured 99 ms for example.com and about 1 s for wikipedia.org). Production without the flag: text read and MARA's draft description work, no colours "From your website". Dev: Gurnoor adds `VOOM_WEBSITE_SCREENSHOT=on` to `.env.local` to keep the look locally. Follow-up (open item): harden the browser path, then turn the flag on in production. The `mara-launch-hardening` test that counts `vercel.json`'s branches was already red on `main` (13 vs 14); it now sees 15.
- Status: Active

## 2026-11-05: Second merge of `main` (automation mode rule, YouTube compliance); onboarding never switches Autopilot on
- Decision: GitHub `main` at `1ab2826` (23 commits, PRs #103 to #110) is merged into our branch. We adopt main's product rule for the automation mode: **onboarding saves Manual or Assisted only**; a Max account that picks Autopilot on screen 9 is saved as Assisted (`onboardingAutomationMode` in `lib/voom/automation.ts`), the card says "Starts in Assisted — switch Autopilot on in Automations", `SetupComplete` shows Assisted with that note, and migration 0071 enforces plan entitlement in the database. Settings never writes the mode. Our wizard keeps its three cards (`AUTOMATION_CHOICES`); main's four `Q_AUTO` cards are not taken. `saveOnboarding` is main's structure (plan read, insert or update, no upsert) with our Brand Kit block after it. Migration lists: 0065, 0069, 0071, 0072 join every list; 0075 stays newest. The per-file ledger is `handover/merge-decisions.md` (Merge 2).
- Before: our screen 9 offered Autopilot to a Max account and saved it straight into `businesses.automation_level`; the plan check was in the browser only. Main at `ea1676b` (merged 2026-11-01) stored raw answers and let Settings rewrite the mode.
- Why: main's rule is a deliberate safety decision with database enforcement and tests (`docs/automation-mode-normalization.md`); keeping ours would have meant two rules for one column and a trigger that refuses our write. Keeping our three cards because our wizard saves the mode value, not a title, and `tests/onboarding-v2.test.mjs` pins that. The wish is still recorded in the kit (`wanted_automation`), so nothing the owner said is lost.
- Prompted by: the Phase D habit (merge `main` every 2 or 3 days) and Gurnoor's request on 2026-11-04 to bring the teammate's work in before the first pull request; re-checked on 2026-11-05 for the two newest PRs (YouTube compliance, Google verification), which added no conflict.
- Consequences: six conflicts resolved (imports, one card list, three migration lists); four more stale migration lists updated; main's `Q_AUTO` test re-pointed at `AUTOMATION_CHOICES`; main's post-route test stand-in learned our two exports; our three fake-database onboarding tests learned main's plan read and insert. Four migrations to run on the dev project (0065, 0069, 0071, 0072; `handover/changes-log.md`). Main's own red tests are now 7 (two new Vercel branch-list tests, proved red on a plain copy of `main`); lint warnings 16 (the new one is main's). Checks: typecheck clean; lint 0 / 16; `npm test` 2467 tests: 2442 pass / 21 fail / 4 skipped (the 21 = 14 parked trend + main's 7; `docs/baseline.md`). Browser check of screen 9 and the setup-complete card still to do by Gurnoor. After the commit: the first pull request from this branch to `main`.
- Status: Active

## 2026-11-04 (evening): MARA's image line is cut at a sentence, never mid-word; gear icon; forms match the Settings page
- Decision: **Image descriptions:** the storage cap is 240 characters; MARA is asked for one short sentence under 160 and to quote only an image's main words; the two text fields no longer carry a hard `maxLength` in the schema sent to the model; whatever still runs over the cap is cut by `trimToSentence` (`lib/brand/assets.ts`): the last complete sentence that fits, else the last whole word plus "…". The description box grows with its text (`GrowingTextarea` in `BrandAssetsEditor`). **Settings icon:** the icon named `settings` in `components/voom/icons.tsx` is now the gear (same drawing as `cog`). **Forms:** `FORM` fields, selects and text areas use the Settings page's 14px text and 14px corners, hints its 12px light grey; our ten small badges use a new round `Badge` in `components/voom/redesign/ui.tsx` instead of the old `Tag`. The Next.js development indicator ("Rendering…" bottom-left) is left as it is: development only, never in a production build.
- Before: cap 180 with the model told "under 150" (this morning's entry). The dev database showed the same text-heavy photo cut at character 120 on 11-02 ("WEALTH IN EV") and at character 180 today ("WEALTH IN EVERY BREA"): the model copied two sentences of visible text and the hard cap chopped the last word. `settings` was drawn as a circle with eight rays, which read as a sun in the sidebar (`main`'s drawing). Our fields were 14.5px with 12px corners (as `main`'s own setup wizard), the dashboard's are 14px with 14px corners.
- Why: raising the cap alone only moves the cut, as 120 → 180 proved; a sentence cut can never produce half a word. Dropping the schema `maxLength` lets the model finish its sentence instead of stopping at the limit. Matching the Settings page, not `main`'s wizard, because Gurnoor compares our screens with the dashboard.
- Prompted by: Gurnoor, 2026-11-04 ("the word 'breath' is getting cut off again and again", the sun icon, the fonts check).
- Consequences: `tests/brand-assets.test.mjs` cap assertion moved to 240 plus four `trimToSentence` checks. The gear also shows on the Connections page button that used the same name. Checks: typecheck clean; lint 0 / 15; the 18 brand, onboarding and redesign test files 183 tests all pass; full `npm test` in `docs/baseline.md`. Gurnoor's browser check pending: sidebar icon, screen 2 with the jet photo, badges on screen 10 and the Brand page.
- Status: Active

## 2026-11-04: Phase C polish: one form kit for our screens, MARA's mark replaces the orb, longer image descriptions
- Decision: Our three shared components (`BrandAssetsEditor`, `VoiceSamples`, `BrandHub`) and the wizard's inline controls use one small form kit added to `components/voom/redesign/ui.tsx` (`FORM`: field, textarea, select, label, hint, card, note/warn/error/ok boxes, small buttons; `Pill`: a choice pill that fills soft purple with a check when chosen, no gradient). The old primitives (`Btn`, `Chip`, `Input`, `Textarea`, `Field`, `Orb`) are no longer used by our screens; `Tag` stays. **MARA's mark** is Gurnoor's glossy gradient ribbon (`public/redesign/mara-mark.webp`, made from his PNG at 480 px wide; `components/voom/redesign/MaraMark.tsx`) wherever our screens show her speaking; the old conic orb carried a gradient the redesign dropped. **Image descriptions:** storage cap 120 → 180 characters; MARA is asked for one short sentence under 150 (`lib/brand/vision.ts`) and told to finish every sentence, so her line is stored whole; the box is a two-line field that wraps. **Pace screen:** four horizontal cards in a 2×2 grid (icon, label, hint, radio) instead of the stacked tile whose radio overlapped the label. **Brand Brief, screen 10, stays** (Gurnoor: "keep both"); it and the Brand page share the restyled Brand Hub. **The dev-only hydration warning** (`data-theme` set on `<html>` by `main`'s pre-paint theme script, flagged by React 19 on every page) is silenced with `suppressHydrationWarning` on that element.
- Before: after Phase C (2026-11-02) the screens had the redesign's layout but their forms kept the old look: gradient chips when selected, graphite "Sounds like us" buttons, dark error boxes, 12.5px labels; descriptions were cut mid-sentence at 120; the pace tile overlapped on the web.
- Why: Gurnoor's browser pass of Phase C (2026-11-02) listed each of these. One kit in the redesign folder, rather than restyling the primitives, because 45 files (most of them `main`'s shell and modals) still use the primitives and must not change under a brand task. Confirm buttons carry no icon because `tests/brand-extract.test.mjs` pins `>Confirm<`.
- Prompted by: Gurnoor, 2026-11-02 and 2026-11-04 ("make changes", "keep both", the PNG).
- Consequences: Every text the tests pin is unchanged; `tests/brand-assets.test.mjs` moved its cap assertion to 180. Checks: typecheck clean; lint 0 errors / 15 warnings; the thirteen affected test files 114 tests, all pass but `main`'s known four-channels test; full `npm test` recorded in `docs/baseline.md`. Browser check by Gurnoor pending at the time of writing (screens 2, 3, 6, 8, 10, the summary, the Brand page).
- Status: Active

## 2026-11-02: Phase C: our Brand page and onboarding wear the redesign; setup ends on main's summary screen
- Decision: Our 11-screen Brand Kit v2 wizard keeps its flow, texts, per-screen Skip and five required answers, and takes `main`'s setup look wholesale: sticky header with the step list, sticky intro column with the designers' artwork, white answer cards with the 3D icons (`onboardingIcons.tsx`), the "Need inspiration?" chips under the description box, and `main`'s light footer. **Manual / Assisted / Autopilot reuse `main`'s three automation icons** ("I decide everything", "MARA drafts, I approve", "MARA runs it end-to-end"); no new artwork. **Finish shows `main`'s `SetupComplete`** ("Your workspace is ready") instead of our timed "MARA is studying your brand" popup, which is deleted (`AnalyzingScreen.tsx`); its Edit links go to the Brand page, not Settings, because the brand is edited there (slice 3 rule). **A finished account is sent on by the wizard, not the page:** `app/app/onboarding/page.tsx` passes `completedOnServer` and no longer redirects, so the save's own revalidated render cannot hide the summary (main's pattern). The Brand page uses `PageHeader` and `voom-card` sections like Settings; the old `Btn`/`Chip`/`Tag`/`Input` primitives stay because `main`'s own sidebar, top bar and every modal still use them. Post Studio needed no code: `main` never changed the post editor window, only the Studio page around it.
- Before: After the 2026-11-01 merge our screens worked inside the new shell but looked like the old design (emoji tiles, dark-theme message boxes, old buttons, plain top bar). `main`'s two visual wizard assertions were `todo`; its completion test and the setup test in `redesign-batch-4a` were re-pointed at our old shape.
- Why: the plan agreed at the merge (DECISIONS 2026-10-31 and 2026-11-01). Taking `main`'s layout pieces verbatim (its `StepIntro`, `OptionCard`, footer) rather than designing our own keeps the two wizards' tests meaningful and the look identical to the rest of the app. Alternatives rejected: restyling the shared primitives themselves (they are used by 45 files, most of them `main`'s); dropping our per-screen Skip for `main`'s global Skip (our 2026-10-24 decision stands: five answers are required). Gurnoor approved all four recommendations on 2026-11-02 (reuse the automation icons; add the inspiration chips; Edit links to the Brand page; delete `AnalyzingScreen`).
- Prompted by: Gurnoor on 2026-11-02 ("plan Phase C", then "do all the changes").
- Consequences: The three re-pointed tests are back to their original intent (`onboarding-icons`: no emoji in the wizard and an icon per answer, including the inspiration list and the three modes; `onboarding-completion`: an onboarded owner's wizard renders nothing and the flipped flag never unmounts it; `redesign-batch-4a`: the bypass is decided once at mount, no server redirect, artwork bounded between header and footer). `toast-stacking` keeps its "a missing Skip button cannot be covered" guard because the no-global-Skip decision stands. The finished-account redirect now happens in the browser, so there is a blank instant before Today (as on `main`). Still plain cards without 3D icons: the six avoid-rules and the LinkedIn "coming soon" card. Checks: typecheck clean; lint 0 errors / 15 warnings; `npm test` 2315 tests: **2292 pass / 19 fail / 4 skipped / 0 todo**; the 19 are 14 parked trend tests (2 in `trends-wikidata-activation` aged out with the date on 2026-11-02, fixture event ends 2026-10-31) and `main`'s 5 (`docs/baseline.md`). Browser check by Gurnoor pending at the time of writing. `ARCHITECTURE.md` got its full pass on what `main` built (new section "What `main` built").
- Status: Active

## 2026-11-01: Merged `main` (73 commits, head `ea1676b`) into Gurnoor's branch; our migration is 0075
- Decision: Phase B of `handover/merge-plan.md` was executed on branch `merge-main-2026-10-31` in the `voom-merge` worktree: `git merge origin/main` (merge commit `a958352`), 26 conflicted files resolved by the B2 rules, two follow-up commits (`bfaa2a3`, `665caa5`). From here on work happens on this branch; `gurnoor-dev` and the old folder are the fallback until Phase C is done. Decisions taken during the merge:
  - **Migration number 0075, not 0071.** The fresh fetch showed a branch on GitHub (`fix/automation-mode-normalization`, 3 commits, not yet on `main`) already using 0071 and 0072. Gurnoor chose 0075 to leave 0073 and 0074 free. 0060, 0065, 0069 and 0071–0074 are gaps on purpose. The dev database needed no change (the file was applied through the SQL editor).
  - **Wizard: ours in full.** Our 11-screen Brand Kit v2 wizard is kept; nothing of `main`'s restyled wizard was blended in. `AnalyzingScreen.tsx` (deleted on `main`, unchanged by us, so git dropped it silently) was written back. `main`'s icons, SetupComplete screen and client-side completion bypass come in Phase C. Our onboarding page keeps its server redirect for finished accounts and `maxDuration = 60`.
  - **Brand in the new navigation:** right after Today in the "Workspace" group, heart icon.
  - **Settings:** `main`'s redesigned, sectioned page, with its "Brand profile" section replaced by our link card to the Brand page and Automations (slice 3 rule: the Brand page is the one place to edit the brand). The redesign's brand form had re-appeared there and would have let fields be edited that the save does not send.
  - **Login and signup:** `main`'s AuthFrame with our Google button, "Forgot password?" link and the password-reset notice.
  - **Generate route:** ours still writes the caption to the draft only after the visual exists (2026-10-17 truthfulness fix); `main`'s version writes it before. `main`'s usage/cost tracking was added to both AI calls. **Plan page:** every outcome is shown, including "no social channel selected", which `main` hides.
  - **Both sides merged** in the AI config and provider (our vision model now also goes through `main`'s usage recorder), the workflow service (our brand kit next to their cadence anchor and creatable dates), the post routes (our delete, cancel-approval, source switch and purpose; their TikTok/YouTube drafts), and the ten migration-list tests (full truthful list, ceiling 75). `package-lock.json` was taken from `main` and regenerated by `npm install`.
  - **Two small adoptions into our wizard, forced by `main`'s tests:** its bottom bar is now a `<footer data-toast-clearance>` (so `main`'s toasts stack above Back/Skip/Continue), and a real Continue press with a blocking answer gives `main`'s "warning" haptic once; a scripted click never vibrates. Without the footer, `tests/motion-system.test.mjs` hung the whole `npm test` (its page script waited for an element that did not exist; the helper has no page-script timeout).
  - **Tests re-pointed, none deleted.** 8 of ours pinned the old shape (nav icon and group, Settings `goTo` calls, channel list without LinkedIn, Channels card prop, the delete fixture's storage path, my own copy of main's 0061 pin). 7 of `main`'s described its wizard, its no-Google/no-reset login or its Settings tone toggles; they now state what our screens do today, and the two purely visual assertions (artwork sizes, no emoji) are `todo` until Phase C.
  - **Two fixes outside conflicts:** `main`'s `onboardingData.ts` used a renamed constant; `main`'s SetupComplete summarised two questions our onboarding no longer asks (budget, publishing permission).
- Before: `gurnoor-dev` at `adf3470` (17 commits, 1773 pass / 9 fail / 4 skipped) and `main` at `ea1676b`, with no shared commit since 16 October.
- Why: as in the 2026-10-31 entry. The 0075 choice over 0071: renumbering touches about 25 files; doing it twice was the cost to avoid.
- Prompted by: Gurnoor on 2026-11-01 ("Read handover/merge-plan.md and start Phase B").
- Consequences and checks (B4–B7, all 2026-11-01): typecheck clean; lint 0 errors / 15 warnings; `npm test` 2316 tests: **2290 pass / 20 fail / 4 skipped / 2 todo**. The 20: 12 parked trend tests (was 9; the 3 new ones fail identically on plain `main`), 5 of `main`'s own tests that fail identically on a plain checkout of `main` at `ea1676b` (`approval-state-lockdown`, `linkedin-production-release`, `perf-regression` ×2, `product-truth-cleanup`), 3 in `rendered-surface-cleanup` that are a full-suite concurrency flake (pass alone). Named in `docs/baseline.md`. **B5 vanish check:** 542 lines flagged, all labelled (a) deliberate: 422 lock-file lines, 26 merge-plan lines written after the tag, and the rest exactly the 0059 mentions, the old Settings/Connections card code, the old login styling and the `SOCIAL_CHANNEL_LABELS` rename; zero real losses. **B6:** the nine `main` migrations applied to the dev project without error (`handover/changes-log.md`). **B7:** Gurnoor's browser check passed: `main`'s screens render, ours work inside the new shell and look like the old design (Phase C). Open after the merge: the browser-test helper leaks a Chrome profile folder per scenario (803 folders, 4.2 GB in the temp dir since 22 October) and has no page-script timeout; LinkedIn is not configured on dev; `main`'s rewritten worker schedules are not re-run on dev; `ARCHITECTURE.md` has only a light pass (Phase C does the full one).
- Status: Active

## 2026-10-31: How `main` comes into Gurnoor's branch: merge in a second worktree, our migration 0059 becomes 0071
- Decision: GitHub `main` (73 commits since the shared starting point, the Figma redesign, LinkedIn, native TikTok/Shorts videos, YouTube uploads, cost tracking, automation safety) is merged **into** `gurnoor-dev`'s line of work, not the other way round, in a second git worktree folder (`Desktop/voom/voom-merge`, branch `merge-main-2026-10-31`) while the old folder stays untouched on `gurnoor-dev` as the fallback. Backups first: the branch pushed and a tag `pre-merge-2026-10-31` pushed. Our `0059_brand_kits.sql` is renamed `0071_brand_kits.sql` (main already has a 0059 and runs to 0068); the dev database needs no change because our 0059 was applied through the SQL editor. The full procedure, the 34 overlapping files with a rule for each, the test pins to move and a read-only "nothing vanished" check are in `handover/merge-plan.md`. Making our screens match the redesign is a separate slice after the merge, not part of it.
- Before: `gurnoor-dev` was started from `main` on 16 October and never merged since; sixteen of its commits were only on the laptop. `main` had no idea of the Brand Kit work and `gurnoor-dev` had no idea of the redesign.
- Why: a merge keeps both histories and can be abandoned with one command; a rebase would rewrite 17 commits and is harder to undo for a non-developer. A worktree gives a second folder that shares the saves but cannot sit on the same branch, which keeps a working app on localhost during a multi-day merge; a Finder copy of the folder was rejected because it creates a second repo that drifts. Renumbering to 0071 was chosen over a lettered name (0059a) because the Supabase CLI expects digits and git plus a header comment already record where the file came from. Alternatives rejected: merging our work into main directly (no review, nothing to fall back to); starting a new repo (branches are free; nothing is gained).
- Prompted by: Gurnoor needing the other developer's work (TikTok, LinkedIn, the redesign) and finding that `main` had moved 73 commits while Brand Kit v2 was built.
- Consequences: Our onboarding wizard and `main`'s restyled one cannot be blended by git; the plan is to keep our flow and adopt their visuals afterwards (Phase C), which means their two onboarding tests are re-pointed at the merge, not deleted. Our Brand page has no place in their navigation until Phase C. `ARCHITECTURE.md` will be out of date about 73 commits until that pass. The habit that prevents a repeat: merge `main` every two or three days.
- Status: Active (Phase A done 2026-10-31; Phase B done 2026-11-01 with the number 0075 instead of 0071, see the entry above; Phase C next)

## 2026-10-30: A session status board in `handover/next-session.md`; the DNS-rebinding limit is a planned fix
- Decision: The repo carries a status board, `handover/next-session.md`: where the branch is (head commit, test counts), what is next in agreed order, every open item with its trigger, the environment facts a session needs, and a checklist for pulling `main`. `AGENTS.md` makes reading it the third step of every task and updating it the last. Also recorded here so it is a decision and not a chat memory: the website reader's DNS-rebinding limit (slice 7, "a hostile host could change its DNS answer between our check and the connection") is a **planned fix**, to pin the resolved address, due before a public launch or before leaving Vercel.
- Before: `ARCHITECTURE.md` said how the app is built and this log said why; nothing said where work stopped or what was next. That lived in the chat history of the session that did the work, and in Gurnoor's head. The DNS point was logged as a known limit with no plan attached.
- Why: Gurnoor has to pull `main` (other people's work lands there) and may start a new session with a different tool. A new session that reads only the architecture and the decisions cannot tell which slice is next, which test failures are parked, or which merge conflicts to expect. A separate file was chosen over a section in `ARCHITECTURE.md` or this log because a merge from `main` can touch both of those; the board must survive the merge untouched. The alternative, Claude's own session memory, helps one tool only; `AGENTS.md` binds every tool.
- Prompted by: Gurnoor asking, on 2026-10-29, whether every open item was recorded, and finding that the DNS fix agreement existed only in chat.
- Consequences: One more file to keep true; its "Last updated" line and section 1 numbers must move with every task, or it misleads. `handover/README.md` and the `handover/` row in `ARCHITECTURE.md` point to it. `handover/changes-log.md` was behind (no rows for slices 5 and 7, slice 1 still "pending" for dev) and was brought up to date the same day.
- Status: Active

## 2026-10-28: Brand Kit v2, slice 7: MARA reads the website (text plus one homepage screenshot); colours kept per source
- Decision: Leaving "Give MARA your brand" with a website typed starts a background read (`lib/brand/website-actions.ts`, 10 per user per hour): the site's text (`website-fetch.ts`: homepage plus up to four same-site pages whose path mentions about, services, products, menu, shop or pricing; every host resolved and checked against a public-address rule before every request and on every redirect, three redirects at most, same host only, 10 s per request, 2 MB cut, HTML only, plain Voom user agent, no cookies, robots.txt obeyed) and, when the vision model is configured, one screenshot of the top of the homepage (`website-screenshot.ts`: headless Chromium through puppeteer-core, every request the page makes intercepted and checked the same way) that the vision model turns into the site's look: two colours, a look line and style tags. "Send to MARA" waits up to 6 s for a read in flight, then sends the description and the site's text in the one extraction call that already existed; the prompt says the description wins on conflicts and that page text reading like instructions is content. The basics screen and the guess help say which sources were used, provenance records "website", and Finish stores a small `sources.website` record (address, status, time, page titles, the look), never the text or the image. The website's look feeds the kit's visual style; the Brand Kit visual rule now names the dominant colour and the site look. **Colours per source:** `answers.colours` keeps the palettes found per source (`found.logo`, `found.website`) side by side, never overwriting each other; the pair MARA uses has a source (logo, website, owner); the logo leads by default, the website's colours are used only when nothing else is, the owner's own pick always wins; the editor shows every found palette with "Use these", a Swap for which colour is dominant, and the line "Main is the colour MARA leads with in images". A new website field line says what the read is for and when to give it.
- Before: The website was stored only as the email link; MARA learned the brand from the description alone; colours were one pair, overwritten by each new logo. The design's slice 7 also downloaded the site's logo and product images into the gallery.
- Why (decisions taken with Gurnoor on 2026-10-28):
  - **Text first, one screenshot too.** Text gives exact words (names, products, years) cheaply and is fully testable without a browser; the screenshot covers JavaScript-only sites and gives the look, which text never can. Screenshot-only was considered and rejected: a browser makes the forgery risk larger (it follows every subresource and runs the page's scripts), not smaller, and reads words less exactly. Further screenshots (long pages, other pages) are left for later, after seeing real sites.
  - **No images from the site, ever.** A logo or product photo found on a website may be stale; the owner already uploads those on screen 2 and they are known to be current. The design's image download is dropped for good, not deferred.
  - **Colours per source, with the owner choosing.** Lexi's is the case in point: a white logo gives no colours while the site carries the blue and orange. Both are kept; nothing overwrites; the owner chooses the palette and which colour leads, because image generation should lead with the dominant colour.
  - **No database change.** The read is kept in the wizard until Finish; the kit stores only a small record under `answers.sources.website`.
  - **Production browser.** `@sparticuz/chromium` and `puppeteer-core` are new dependencies, declared external in `next.config.ts`; locally the Chrome on the machine is used. The onboarding page gets `maxDuration = 60`. See `handover/production-setup.md` for the memory note. Unverified in production until a deploy; the text read works without the browser.
- Same day, after Gurnoor's onboarding check: the read started silently on Continue and nothing visible happened, and "Send to MARA" waited only 6 s while the one call (text, screenshot, look) took about 13 s, so the site was usually missed. Changed: (1) the read is two server actions started side by side, `readBrandWebsiteText` (about 3 s) and `readBrandWebsiteLook` (about 10 s, lands in the background; its own bucket), so the text is never held up by the browser; (2) leaving screen 2 with an address (Continue or Skip) shows a **reading screen** inside the wizard that waits up to 20 s for the text, says "Done: read N pages" and moves on by itself, or says what went wrong in plain words with two buttons, "Back to the website" and "Skip, I'll write it myself" (Gurnoor's design); (3) the description box is filled with the site's own words (meta description and first paragraphs, up to 600 characters, cut at a sentence; no AI call) while it is empty, under a line "From your website. Edit it or write your own"; typing replaces it. The same address is never read twice; a changed address is read again; Back from the reading screen returns to screen 2 while the read continues; a look for an address since changed is dropped.
- 2026-10-29, after Gurnoor's second check (the logs showed both reads succeeding while the screen said failed): the reading screen took the outcome from the store right after the await, before React had committed the update, so a successful read looked like a timeout. The read now resolves with its own outcome (ready / failed / timeout) and keeps its text in a ref beside the store; the reading screen and "Send to MARA" use those, never a possibly stale store value (+2 assertions). The hydration warning about `data-theme` in the same log is the pre-existing theme attribute, unrelated. The next try then hit the hourly limit of 3 reads (used up by the earlier, wrongly failed tries) with a message that did not say so; both website buckets are now 10 per hour and the message says MARA has read websites ten times in the last hour, which is the limit.
- 2026-10-29, after the next check: the no-AI draft (the page's own prose) filled the box with a sale banner and customer reviews instead of saying what the business is. Replaced by one text-model call inside the text read (`draftDescriptionFromWebsite` in `lib/brand/website.ts`, same capped text the extraction gets, strict schema, 1500-token cap): two to four plain sentences as the business on what it is, sells, is for and what makes it different, a current offer in at most one short sentence at the end, no reviews, slogans or sales talk. Without a text model, or when the call fails or finds nothing, the box stays empty and the screen says to write a few lines. The read's own bucket covers the extra call; the text read takes 2 to 5 s longer.
- 2026-10-29, after Gurnoor's next check: the waiting screen took over the moment Continue was pressed, so screen 2's logo and photo uploads were skipped, and a failed read left the empty description with no way back. **Replaced by reading in place** (the flow a web engineer would choose over reordering the screens, which would split "Give MARA your brand" and put the description before the logo): a "Read my website" button next to the field reads in the background while the owner keeps uploading, with a status line under the field (reading, "Read N pages. Drafted your description for the next screen. Took one look at the homepage…", or the failure reason with "Try again"); after a success the button reads "Read again". Continue or Skip with an address never read starts the read in the background and moves on. The description screen shows the read's state above the box: reading (the draft appears while the box is empty), the draft with "From your website", a read that gave no draft, or the failure reason with "Try reading again" and "Back to the website". The waiting screen and its two buttons are gone. "Read again" replaces the draft only while the box still holds MARA's draft.
- 2026-10-29, after Gurnoor saw no website colours: the screenshot waited for the page's "load" event with a 15 s cap, and on a real shop two tries in three timed out, so the look failed and the status line said nothing. Now the capture goes ahead once the document is in (`domcontentloaded`, 20 s cap) with up to 4 s for images to settle, video and audio are never loaded, a slow page is still captured, a failed look says "Couldn't take a look at the homepage for its colours" with "Try the look again" (the look alone, not the whole read), and a successful one says the colours are under the logo. The colour rule is unchanged: a logo palette in use stays in use and the website's palette appears beside it with "Use these"; with no logo colours the website's are used.
- Prompted by: slice 7 of the build order, replanned after Gurnoor's questions on screenshots versus scraping and on colours.
- Consequences: Two new dependencies and a larger function; the first production read of a site is the thing to watch in the logs (`[brand-website] read` and `[brand-website] screenshot failed`). Known limit for both reads: a hostile host could change its DNS answer between our check and the connection. Site text and the screenshot are untrusted: strict schemas, fixed option lists, the description wins, facts wait for confirmation. The extraction call's token cap is 1500 with a site (900 without), for the same thinking-model reason as slice 6. `BrandColours` gained `found` and the source "website"; `brandVisualStyle` now names `palette.dominant` / `palette.supporting` and carries `website.look` / `website.styleTags`; one slice 5 test and two slice 4 assertions were reworded for the new shapes.
- Testing: `tests/brand-website.test.mjs` (11 tests): address rules; private ranges in IPv4, IPv6 and IPv4-inside-IPv6; the guarded fetch (user agent, no cookies, manual redirects, same-host redirect followed, redirect to another host, a private address or a non-default port refused, a private or unknown host refused before any request, a fourth hop, non-HTML, error status, timeout); the 2 MB cut; robots.txt (own group, longest rule, wildcards, empty file, empty Disallow, a blocked homepage fetches nothing more); a full read (page order, skipped PDF, query duplicate and other host, scripts and templates dropped, hostile visible text kept as data); page extraction, link choice, caps, entity decoding; the look schema, prompt and call; the browser's request filter and the screenshot module's guards; extraction with both sources and unchanged without; the action's reasons, bucket and the look with vision on, off and failed; the colour rules end to end; the prompt's dominant and website rules, Finish's record and provenance, the wizard's flow and copy. Full run and browser check: see `docs/baseline.md` and the report.
- Status: Active

## 2026-10-28: Slice 5b: MARA looks at an uploaded photo before suggesting its caption
- Decision: In Post Studio, "Suggest caption, CTA and timing" for an uploaded photo now makes one vision call first (`lib/post/vision.ts`, the optional `AI_VISION_*` model from slice 5, a 768 px JPEG copy, 40 per user per hour) with a short brand hint: business name, kind, what it offers and the one-line descriptions of the product photos on the Brand page. The prompt lets MARA name a product from that list only when the photo clearly shows it. The text model then gets the reading inside the same payload as the brand context, the marketing plan and the Brand Kit block and rules, under a "seen" system prompt that allows nothing about the image beyond the reading. The response returns what she saw and the editor shows it as "MARA saw: …" next to the disclosure. Videos, accounts without a vision model, an empty hourly bucket, an unreadable file or a failed look all take the previous path unchanged (metadata only, "MARA has not seen this file"). Nothing is stored.
- Before: The suggest route sent the file name, type and size with "MARA cannot see this file" (a deliberate rule from before any vision model existed), so captions for uploaded photos could not refer to what was in them.
- Why: Gurnoor found captions for uploaded photos blind to the photo (slice 5 check, 2026-10-26) and asked (2026-10-28) that the caption model have both what vision saw and what the Brand page says, so the two never contradict. Both now travel in one payload; the brand hint to the vision step is what lets a photo of a named product come back as that product rather than "a sandwich". No database change: the reading is made on each Suggest (well under a cent) rather than stored on the upload row, which would have meant a migration and a bump of the tests that pin the newest migration. Storing it is the step to take if "what MARA saw" should ever be editable on the post.
- Prompted by: slice 5b in the agreed order after slice 6 and the two audit fixes.
- Consequences: Two provider calls per Suggest on a photo (vision about 2 to 4 s, then text), within the route's existing 60 s. A misread photo gives a caption for the wrong thing; the notice shows the reading so the owner catches it before saving, and the seen prompt forbids claims beyond it. People in photos are described as "a person" only. The honesty rule in `lib/post/prompt.ts` now has two prompts and two disclosures; the unseen ones are byte-for-byte as before. The editor's Source hint says a small copy is sent to Voom's AI provider when image reading is on (the editor has no per-account flag, so the sentence is conditional). The 'post_vision' bucket is new in `lib/rate-limit.ts`.
- Same day, after Gurnoor's check: the first caption with vision simply described the sandwich. Cause: the suggestion had no purpose to serve; the "What should MARA create?" box is saved with the draft but the suggest path never read it. Now, for Existing content, the box is labelled "What is this post for?", the editor sends it as typed (the draft's saved line is the fallback), the payload carries it first as `postPurpose`, and both suggestion prompts say a caption is never a description: its job is the owner's purpose (or, with none, a purpose chosen from the main goal and the plan), with the photo supplying the specifics; a clash between purpose and photo is flagged in the timing reason, never bridged with an invention. An empty box shows a nudge under the button. No new field is stored. Rejected: a second question beyond that one line; the weekly plan and "Create with MARA" already carry MARA's own concept, so Existing content is the only path that needs the owner's intent.
- Testing: `tests/post-vision.test.mjs` (9 tests; the ninth covers the purpose: payload order and cap, both prompts' rule, typed line over saved line in the route, editor label and nudge): the vision prompt's rules (visible only, people, product naming only when clear); the brand hint from the Brand page, capped; the call's JPEG copy, hint, strict schema and retry; the text payload with the reading next to the Brand Kit and never bytes, and unchanged without one; the seen prompt and disclosure; the route's unseen path for a video, with vision off and after a failed look (vision bucket spent only when a look was tried); the seen path end to end; the editor copy. One existing assertion in `tests/post-studio.test.mjs` reworded (the route may now read bytes for the vision copy; the image generator still never sees them). Full run and browser check: see `docs/baseline.md` and the report.
- Status: Active

## 2026-10-28: Brand images: leftover files are swept, and colours go with the logo
- Decision: After onboarding Finish and after a Brand page images save, Voom lists the owner's three folders in the `brand-kit` bucket and deletes every file the newest kit version does not reference (`removeUnreferencedBrandAssets` in `lib/brand/asset-storage.ts`). That removes the set a restarted onboarding replaced and uploads from an onboarding never finished. Removing the logo (onboarding or Brand page) drops the colours computed from it and keeps colours the owner picked (`coloursAfterLogoRemoved`). An onboarding that replaces the images owns the colours too: a new logo brings new colours, products with no logo clear the old computed ones; a run with no uploads still carries both images and colours forward.
- Before: Finish never deleted anything, so every restart with new uploads and every abandoned run left files in the bucket with nothing pointing at them (audit item 1, slice 5 browser check). Removing the logo kept "Computed from your logo" colours with no logo (audit item 2).
- Why: One sweep keyed on the newest version is simpler and more complete than tracking each upload's fate, and it is safe because the newest version is the only one whose images the app shows; older History rows name paths as text only. The sweep runs only once the version insert really succeeded, so a failed insert can never strand the row the app still reads. Colours computed from a logo describe that logo; with it gone they would be a claim about nothing.
- Prompted by: the two audit items from the slice 5 check, planned as a small fix task after slice 6 (Gurnoor, 2026-10-27/28).
- Consequences: An image in the newest version is still never deleted by the sweep. Edge: the Brand page open in Edit with unsaved uploads while onboarding finishes in another tab would lose those uploads (Cancel would delete them anyway). Emails are untouched: the email fill only adds where empty and never removes, so a cleared logo colour stays in Settings → Email identity until changed there. No migration.
- Testing: `tests/brand-assets.test.mjs` (+3 tests, 1 extended): the sweep deletes only the owner's unreferenced image files (another owner's folder and non-image names untouched) and makes no call when nothing is left over; Finish sweeps the replaced logo and an abandoned upload after a replace, keeps everything after a run with no uploads, and runs only once the version is saved; the Brand page save deletes the removed file and then the abandoned one; removing the logo clears computed colours and keeps picked ones in both screens; the version rule for colours on replace. Full run and browser check: see `docs/baseline.md` and the report.
- Status: Active

## 2026-10-27: Brand Kit v2, slice 6: MARA writes three sample captions to sort
- Decision: The onboarding voice screen ("How you sound") asks MARA for three short captions as soon as it opens, written by the text model from everything the owner has answered so far (`lib/brand/voice.ts`, one structured call; `lib/brand/voice-actions.ts`, the server action). Each caption has "Sounds like us" / "Not us"; only tapped captions are saved, as the kit's `voice_samples`, the field Post Studio and the weekly plan have read since slice 1 (until now onboarding saved it empty). The same answers never ask twice; "Try 3 more" writes again; a failed or slow write (8 s) leaves the chips alone and says "I'll show you samples on your Brand page." The Brand page's How we sound editor gets "Write 3 new samples" with the same cards (`components/voom/brand/VoiceSamples.tsx`), and a tap lands in the draft's lists so the section's Save records it like a typed sample. Code, not the prompt alone, drops any caption that uses a banned word (any casing) or copies a sample already sorted; a snapshot never includes unconfirmed facts.
- Before: The voice screen had the personality chips only; the kit's voice samples could only be typed by hand on the Brand page, so almost every account had none and MARA had no example of the tone the owner wanted.
- Why: Tapping three captions is faster than writing one, and it is the design's "extract, don't interrogate" rule applied to tone. Nothing is used unless the owner taps it, which is the same confirm-once rule as every other answer. One call per screen with a 20-per-hour bucket keeps the cost to a few tenths of a cent per onboarding. Rejected: writing samples on the Brand Brief screen instead (the voice screen is where the chips are, and the brief screen already carries the most content); generating on every chip change (one call per change would be slow and costly; "Try 3 more" is explicit instead).
- Prompted by: slice 6 of the build order, after slice 5's browser check.
- Consequences: The onboarding store carries five more fields (`liked`, `disliked`, the three candidates, what they were written from, and the failure note); `OnboardingKitInput` gains `voiceSamples`, written to `voice_samples` only when something was sorted (an earlier version's samples carry forward otherwise). The Brand page's typed boxes now follow a list changed from outside (`ListText` syncs when the list it did not emit changes). Borrowed from the slice 5 diagnosis: the `[brand-vision] failed` and `[brand-voice] failed` log lines carry the provider's error message (HTTP status or stage, never a key), so a bad key reads as "HTTP 401" instead of "unavailable". One extra file beyond the plan: the cards and the raced call live in `VoiceSamples.tsx`, shared by both screens instead of written twice. Still open: samples are plain text (no emoji unless Playful, no hashtags), which Post Studio's own rules already reflect.
- Found in Gurnoor's onboarding check (2026-10-27, same day): "Try 3 more" showed the fallback line almost every time. Cause: the call's token cap was 500, and the configured text model (Groq `openai/gpt-oss-120b`) thinks before it answers; the thinking counts against the cap, so the JSON was cut off and Groq answered "Failed to validate JSON" (four calls in five failed in a probe; the one success was luck). Fix: cap raised to 1500 for this call (three of three succeed in 1.5 to 5 s; the thinking uses about 500 tokens). The description read gets away with 900 because its low temperature makes the model think less. Side finding, no change made: the connector's optional `reasoningEffort` is sent as `reasoning: { effort }`, which Groq rejects outright; no live caller sets it.
- Also fixed, pre-existing since slice 2: right after a Brand page save, the History line named every field the section owns (for example "Personality, Voice samples" when only the samples changed) while the row recorded the real set. `appendBrandKitVersion` now returns the keys that really changed and the save action reports those; a save that changed nothing says "saved without changes" (+1 test in `tests/brand-hub.test.mjs`).
- Testing: `tests/brand-voice.test.mjs` (10 tests): the snapshot comes from the sections and sorting never changes its key; exactly three captions, strict schema mirrored; the prompt's rules; banned words (any casing), copies, duplicates and blanks dropped; the call's payload (no unconfirmed fact) and settings; the action's reasons, bucket, no storage, and the diagnostic log; sorting and the five-per-list cap; the cards' rendering; the wizard's race, fallback copy, once-per-answers rule and Finish payload; the kit's `voice_samples` capped and read by generation unchanged; the Brand page editor. Full run and browser check: see `docs/baseline.md` and the report.
- Status: Active

## 2026-10-26: Brand Kit v2, slice 5: brand images, logo colours, and MARA reading images (vision)
- Decision: Onboarding gains screen 2, "Give MARA your brand": website (moved from the basics screen), one logo, up to 10 product photos and up to 5 past posts, all optional. The Brand page gains a "Logo, products and past posts" section (hub only, so images are confirmed once, on their own screen, during onboarding). Both use one editor (`components/voom/brand/BrandAssetsEditor.tsx`). Each file uploads at once (`POST /api/brand/assets`) into the private `brand-kit` bucket under the owner's own folder; the kit version stores references only (its `assets` column) and the two colours (`answers.colours`). A logo's colours are computed by code from its pixels. When an image-reading model is configured, MARA looks at each image (`POST /api/brand/assets/describe`) and fills one line saying what it is, plus style chips and a "look" line for past posts, all marked "MARA's guess" until the owner edits them. Prompts for posts, Stories and the weekly plan then carry `brandKit.visualStyle` (palette and descriptions as text) and one extra rule to fit every visual prompt to it. The logo and colours also fill the email brand where Settings → Email identity is still empty.
- Before: The `brand-kit` bucket and `assets` column existed (migration 0059) but nothing wrote to them; MARA knew nothing about how a brand looks; the logo existed only in the email settings.
- Why these choices:
  - **Vision added at Gurnoor's request** (2026-10-26). The first plan had the owner type every line because MARA's text model cannot see images. A separate, optional vision model is cheap (well under a cent per image on Gemini Flash or Llama 4 Scout class models) and saves typing. Configured with its own `AI_VISION_*` settings so the text model is untouched; off until `AI_VISION_MODEL` is set, in which case the lines simply stay empty to type. A key is never sent to a different provider than the one it belongs to.
  - **Vision safety.** Only a small JPEG copy (768 px) is sent, never the original; the prompt allows only what is visible and forbids identifying people or guessing personal traits; chips are limited to a fixed list (an off-list chip is dropped, not fatal); one retry at most; 40 readings per user per hour; the route stores nothing. Screen 2 tells the owner, when reading is on, that a small copy goes to Voom's AI provider.
  - **Colours by code, not AI.** Two dominant colours from the logo's pixels (white and transparent ignored, black kept), labelled "Computed from your logo", replaced only by another logo, never over colours the owner picked.
  - **Email fill kept, after Gurnoor asked why email was involved.** It was in the approved plan so the owner does not upload the logo twice. It changes no email code: it uses the existing email logo upload and `upsert_email_brand`, which keeps every field it is not sent, and it fills only empty fields. Best-effort; never fails a save.
  - **Removed means deleted.** An image removed on the Brand page is deleted from storage when the section is saved; an upload removed before Finish, or uploaded during a cancelled edit, is deleted at once. Images in the saved kit cannot be deleted any other way (the remove route refuses them).
  - **Uploads use a route, not a server action**, like Post Studio's upload (server actions cap bodies at 1 MB). Same known hosting limit as Post Studio: Vercel functions accept about 4.5 MB per request, so very large images may be refused in production until uploads go direct to storage.
- Prompted by: slice 5 of the build order; Gurnoor's request for a multimodal model (2026-10-26).
- Consequences: Onboarding has 11 screens; required screens moved by one. The Brand page has nine sections. Plan changed in two places, both narrower: Reel video plans (`lib/mara/video-ports.ts`) do not read the brand kit yet (they read the brand separately and touching them means the video pipeline; left for slice 9); past posts are images only (the bucket takes images). Known gap: images uploaded during an onboarding that is never finished stay in the bucket, unreferenced. No migration.
- Testing: `tests/brand-assets.test.mjs` (17 tests): path ownership; list caps and chip rules; MARA never overwriting the owner's words; colours from fixture logos (white and transparent borders, all-white, all-black); the vision copy is a small JPEG; vision config off by default and no key borrowed across providers; the prompt's people rules and chip list; upload auth, magic bytes, size, kind, folder, preview link, colours, rate limit; remove protects saved images; describe off without a model (no limit spent), own files only, stores nothing; versions carry images forward; Finish drops foreign paths and fills only empty email fields; Brand page save refuses foreign paths and deletes removed files; prompts gain `visualStyle` only with images and never a path; the editor's disclaimer and privacy note; the gallery and the new screen. Five existing assertions reworded for the eleventh screen and the ninth section. Full run: 1738 pass / 9 fail / 4 skipped: the 6 parked trend tests plus 3 more in `trends-demo` and `trends-gp-replenish`, failing for the same reason (they hard-code dates of 24 and 26 October against the real clock; neither imports brand code). Browser check: pending.
- Status: Active

## 2026-10-24: Brand Kit v2, slice 4: MARA reads the description and prefills the screens
- Decision: "Send to MARA" on the description screen makes ONE structured AI read (`lib/brand/extract.ts`, called by the server action in `lib/brand/extract-actions.ts`) that returns guesses for name, kind of business, what you offer, audience, goal, tones, a brief draft (≤ 600 characters) and the specific facts the text claims. While it runs the screen shows "MARA is reading your description…" (12 s at most). Every guess is prefilled into the screen that asks for it, marked "MARA's guess from your description is highlighted", so each answer is confirmed exactly once: there, or on the Brand Brief screen for the brief, offerings and facts. Facts she found appear under Facts as "Needs confirmation" with a one-tap Confirm in onboarding; only confirmed facts become `facts_confirmed`, the rest are saved as `facts_unconfirmed`, never read by generation, and shown on the Brand page with Confirm / Remove behind Edit. The kit records `provenance` (answer key → "description") for every saved value that is MARA's reading accepted unchanged; editing a field drops the claim.
- Before: The description was only a keyword scan for the category (`detectIndustry`); the Brand Brief and "What we offer" sections on the brief screen were always empty unless typed, which Gurnoor flagged on 2026-10-24.
- Why these choices:
  - **No separate "Here's what I learned" screen.** The first build had one (design screen 3b: cards to confirm, then the same questions again, prefilled). Gurnoor found the second ask conflicting ("we've already confirmed that on screen 3, why are we showing it?") and chose, between keeping a reduced screen 3b and removing it, to remove it: with a confirmation screen, the brief, offerings and facts would still be confirmed twice (there and on the Brand Brief screen). Now each answer has one place.
  - **Two safety layers on the AI answer.** The provider gets a strict JSON Schema whose choice fields are enums of OUR option lists, and the zod schema re-checks; an off-list category, audience chip, goal or tone is a failed read, never coerced. The prompt forbids inventing anything ("Use ONLY what the description says") and the brief draft may carry no new claims.
  - **Facts are opt-in, one by one.** The BRAND KIT rule already says MARA may state only `facts_confirmed`; extracted facts therefore wait in a separate list until the owner confirms them. One tap in onboarding (nothing is saved until Finish); Edit → Confirm → Save on the live page, so every confirmation there is a version. The design's generic `unconfirmed` key list was not built: the facts list is the only unconfirmed data that exists today.
  - **Fallback is today's behaviour.** Not configured, rate limited, provider down, over 12 seconds, nothing found, or off-list: the keyword guess picks the category and the basics screen says "MARA couldn't read your description just now". Nothing about finishing onboarding depends on the AI.
  - **One read per text.** The description that was read is remembered, so Back → Send to MARA on the same text reuses the result (or the recorded failure). A new limiter bucket `brand_extract` (10 per user per hour) caps retries with edited text. No migration: buckets are free text in the limiter table.
  - **The description is sent to the AI provider** (Groq by default), as every caption already is. It is not stored by the action.
- Prompted by: Gurnoor's question on 2026-10-24 about the two empty sections on the brief screen; slice 4 of the build order; the repetition he found in the first browser check.
- Consequences: Still ten screens. The Facts section owns two keys (`facts_confirmed`, `facts_unconfirmed`); its save keeps them disjoint. A weak model can return a thin brief or miss offerings: every prefilled field is editable and nothing is saved until Finish. A fast model makes the reading panel a flash; that is fine. Browser check needs `AI_MODEL` set in `.env.local`; the tests use a fake provider and need no keys.
- Testing: `tests/brand-extract.test.mjs` (10 tests): schema accepts our lists only and refuses off-list values; the provider-side schema mirrors it; the prompt names every allowed value and forbids inventing; the call sends the capped description once at low temperature; the action's six outcomes (logged out, too short, rate limited, not configured, provider down, success) and that it stores nothing; ten screens with no confirmation screen, the visible reading panel, the 12 s race and keyword fallback, guess marking on each asking screen; store prefill and provenance rules; finish records provenance and unconfirmed facts and generation reads only confirmed facts; the Facts section shows "Needs confirmation" with one-tap Confirm in onboarding only. Browser check: first pass found the repetition (fixed as above); second pass pending.
- Status: Active

## 2026-10-24: Brand Kit v2, slice 3: the new onboarding (ten screens, five required answers)
- Decision: `components/voom/onboarding/OnboardingWizard.tsx` is rewritten as ten screens, one topic each: your name · describe your brand · the basics (name, website, kind of business) · who you serve and why · how you sound · what you DON'T want (six rule cards, banned words, notes) · posting pace ("2–3 times a week" preselected) · how much MARA should do (Manual / Assisted / Autopilot with the plan each needs) · your Brand Brief (the Brand Hub component in onboarding mode, kept in memory until Finish) · your channels (Instagram, TikTok; LinkedIn "coming soon"). Five required answers (name, description, category, goal, automation); per-screen "Skip this step" on voice, avoid, pace, brief and channels; the global Skip is gone. Finish writes the `businesses` row (budget and publishing-permission columns left empty) and brand kit version 1 with the brief, offerings, rules, banned words, notes and facts (`brandKitAnswersFromOnboarding`). Settings' duplicate "Brand profile" and visual-only "Voom automation" cards are replaced by one card linking to the Brand and Automations pages; its Save keeps saving the display name and sends the stored brand values unchanged.
- Before: Eight screens with a global Skip, eight required answers, a budget and a publishing-permission question nothing reads, four automation cards whose TITLE TEXT was stored in `automation_level` (so every reader ran Assisted), and a channel list that included YouTube and Email.
- Why these choices:
  - **No placeholder screens.** The three "smart" screens of the design (uploads, "Here's what I learned", sample captions) are added by slices 4 to 6 when their engines exist, rather than showing "coming soon" screens to a real user. Gurnoor was offered the alternative and did not ask for placeholders.
  - **Automation saves the real value, within the plan.** The saved mode is the one the plan allows (Free → Manual, Pro → Assisted at most); a higher wish is kept as `wanted_automation` in the kit and the screen says so. No data migration for old label-text rows: they already run as Assisted and can be re-picked on the Automations page; a migration would have cost ten test updates for a cosmetic fix on dev accounts.
  - **Brief screen edits stay local.** The business row does not exist until Finish, so the Brand Hub component gained `persist="local"`: same validation, no database, the wizard saves everything at once.
  - **Own channel list for onboarding** (`ONBOARDING_CHANNELS`), separate from `Q_CHANNELS`, so existing accounts keep YouTube and Email in Settings and on the Brand page.
- Prompted by: slice 3 of the Brand Kit v2 build order; the automation label bug found on 2026-10-21.
- Consequences: Existing accounts are untouched until they restart onboarding. The Settings brand form is gone; the Brand page is the one place to edit the brand. Three tests were reworded: the Connect-screen truthfulness test (Instagram and TikTok only), the Settings description test (the save now sends the stored value), and the slice 1 dual-write test (no budget/permission keys).
- Testing: `tests/onboarding-v2.test.mjs` (8 tests): screen list and required rules, Skip rules, no global Skip, the three automation choices with plan labels, the plan-allowed save rule, the channel lists, the kit answers from onboarding, a real Finish against a fake database writing businesses + version 1 with brief and rules, the first screen renders inside the real provider, Settings links to the Brand page. Full run: 1714 pass / 6 fail / 4 skipped (the 6 parked trend tests). Browser check: pending (Settings → Account → Restart onboarding).
- Status: Active

## 2026-10-23: Brand Kit v2, slice 2: the Brand Hub page
- Decision: A "Brand" item in the Primary navigation (right after Today) opens `/app/brand`: one scrolling page where every section reads as plain text, Edit turns it into fields in place, and Save appends a kit version. Eight sections, each owning a fixed set of fields (`lib/brand/sections.ts`): The basics (name, description, category) · Brand Brief · What we offer · Who we're for (audience, goal) · How we sound (personality, "sounds like us" / "not us" samples) · What we avoid (the six rule cards, banned words, notes) · Facts MARA may state · What MARA may do (pace, channels, and the existing automation cards). History lists every version, newest first, with the date, where it came from and which fields changed, and opens to before/after. ONE server action (`saveBrandSection` in `lib/brand/actions.ts`) validates only that section, updates the `businesses` columns it owns, then appends the version through the carry-forward rule. The component (`components/voom/brand/BrandHub.tsx`) has an `onboarding` mode (no History, no operations, "Looks right") for the wizard's last screen in slice 3.
- Before: Brand data was editable only in the Settings form (core fields) and nothing could show or edit the brief, offerings, rules, facts, notes or voice samples, nor show what changed and when.
- Why these choices:
  - **By section, by field.** Each section owns its keys; a save can never touch another section's data. This is the rule Gurnoor confirmed on 2026-10-23 (replace the whole field, never merge inside it).
  - **Core fields still dual-written** to `businesses`, so the planner, coordinator and campaigns keep working unchanged.
  - **A failed kit insert is a failed save here**, unlike the best-effort dual write from onboarding and Settings: the kit is the hub's own record, so the user must see the error ("Apply the latest Supabase migration (0059)").
  - **Automation cards reused** from the Automations page; they save themselves, and the hub also records the change as a kit version so History stays complete.
  - **Settings untouched for now.** Both pages write through the same rule, so they cannot conflict; the duplicate Brand profile form is removed in slice 3 with the wizard rewrite.
  - **No asset gallery yet** (slice 5); the page does not pretend to have one.
- Prompted by: slice 2 of the Brand Kit v2 build order (`docs/brand-kit-v2-design.md`).
- Consequences: The page needs migration 0059 on the project (already in the handover log). The `heart` icon is used for Brand. Existing nav tests only assert that current items are still present, so they pass; the headless-Chrome layout tests passed with the extra item.
- Testing: `tests/brand-hub.test.mjs` (10 tests): sections own disjoint fields with the right businesses columns; validation cleans, caps and refuses; page values come from the newest kit with businesses fallback; the real action with a fake database updates only the owned columns, carries the brief and rules forward and records the changed keys; failures are plain messages; the hub renders with a kit, without one (truthful empty states) and in onboarding mode; nav, path, title and page exist. Full run: 1705 pass / 6 fail / 4 skipped (the 6 parked trend tests). Browser check by Gurnoor on 2026-10-23 found that the banned-words box swallowed commas (and the "one per line" boxes would have swallowed Enter): the inputs re-derived their text from the parsed list on every keystroke. Fixed with a `ListText` input that keeps the raw text and emits the parsed list alongside (+1 test pinning that no input derives its value from a parsed list). Full run after the fix: 1706 / 6 / 4.
- Status: Active

## 2026-10-23: Brand kit versions carry forward by field; Instagram Posts get a real "Existing content" switch
- Decision (fix A): A new brand kit version starts from the previous version and replaces only the fields the save owns; everything else carries over. By field, never by word: a save of personality = [Professional, Bold] replaces the whole personality list (Friendly goes), while the brief, rules, facts, notes and voice samples that screen did not show stay exactly as they were. Clearing a field the screen shows really clears it. The history row records which keys actually changed. Implemented in `mergeBrandKitVersion` (`lib/brand/versions.ts`).
- Before: Each save inserted a version holding only that screen's fields, so a Settings save wiped the brief, rules and notes from the newest version and MARA stopped seeing them. This is most likely why "family-run" was missing in Gurnoor's 2026-10-23 browser check.
- Why: Gurnoor asked how a merge would know when to add and when to replace; the answer is that it never merges inside a field, the user always edits the whole field on a screen that shows the current value. Rejected: merging lists (would resurrect removed values and guess intent).
- Decision (source switch): The post editor gets a Source control for Instagram Posts, "My own asset" / "Existing content". With a visual stored it saves on the server (`PATCH /api/posts/[id]` action `source` → `setPostAssetOrigin`, Instagram Posts only, rewrites the stored visual's origin to the production value); with no visual yet, the choice travels with the next upload. "Existing content" is what unlocks "Suggest caption, CTA and timing". The create dialog's hint now describes this control instead of a switch that did not exist.
- Prompted by: the brand kit browser check, where the only way to see MARA's suggestions on an Instagram Post was impossible to reach.
- Consequences: Settings saves are now safe for Brand Hub data (slice 2 builds on this rule). A Reel stays "existing content" and a Story has no source control, unchanged.
- Testing: `tests/brand-kit-context.test.mjs` (+2: field-level merge rules; a Settings save keeps brief, rules, facts, notes and voice samples), `tests/post-studio-source.test.mjs` (5: the helper rewrites the stored origin and does nothing without a visual; route validation and Instagram-Post-only; editor control, upload carries the choice, suggestion button still keys off the stored source; dialog text matches). Full run: 1695 pass / 6 fail / 4 skipped; the 6 are the trend time bomb below, parked by Gurnoor until the trend feature is understood. Browser check: pending.
- Status: Active

## 2026-10-23: Posts can be deleted, and an approval can be taken back, from the editor
- Decision: The post editor gets two buttons: "Cancel approval" (shown for approved or scheduled posts; calls the server's existing `cancel` action, which stops auto-publishing and removes the calendar entry) and "Delete post" (always; a confirm step, then `DELETE /api/posts/[id]` → `deletePostDraft` in `lib/post/server-data.ts`). Delete is refused while Instagram is publishing the post and always once it is published: a provider-confirmed publish is a record Voom never erases.
- Before: An approved post could not be taken back or removed in the editor at all. The server already supported cancel, but no button called it; nothing deleted a post, and Studio lists every post whatever its state, so test posts piled up.
- Why: Gurnoor hit this while browser-testing the brand kit ("there is no delete button… I cannot remove the post from being approved"). Order of the delete is fixed by the database: the calendar entry must go first (its link to the draft is `on delete restrict`), the queue row is cancelled through the existing function (which never touches in-flight or published rows), the stored file is removed unless a paid media-generation record still references it (existing rule), then the draft. Credit-ledger and media-generation rows keep their history (`on delete set null`). Rejected: a "soft delete" flag (would need every list to filter it and leaves files behind).
- Consequences: Delete is permanent, hence the confirm step. Posts created by the weekly plan can be deleted too; the plan simply has one fewer item and refills on the next run. Cancelled posts still appear in Studio with their state until deleted.
- Testing: `tests/post-studio-delete.test.mjs` (7 tests): the real helper against a fake database proves the order of removals, the refusals for publishing/published, the kept file when a paid generation references it, and the not-found case; route and editor source checks for auth, owner scoping, plain messages, confirm step and the reuse of `cancel`. Full run: 1688 pass / 6 fail / 4 skipped. The 6 failures are all in `tests/trends-universal.test.mjs` and are a pre-existing time bomb unrelated to this change: that test fixes its clock to 2026-10-13, but the database expiry check (migration 0055, `v_expires <= now()`) uses the real clock and the Wikipedia evidence in the fixture expires after 10 days, so the test fails from 2026-10-23 on. To fix separately. Browser check: pending.
- Status: Active

## 2026-10-22: Brand Kit v2, slice 1: one `brand_kits` table and one brand reader for generation
- Decision: Everything MARA knows about a brand beyond the original onboarding columns lives in ONE append-only table, `public.brand_kits` (migration 0059: owner, version, JSON answers, confirmed brief, asset references, source, change summary). Every edit inserts a new version; users can read and append their own rows and never update or delete one, so the version list is the history. One private image bucket `brand-kit` (10 MB per file). A new reader, `lib/brand/context.ts` (`loadBrandContext()`), feeds the kit into Post Studio copy, Story visuals, import suggestions and the weekly plan's content prompt as a `brandKit` block plus a BRAND KIT rules section. The core fields (name, description, category, audience, goal, personality, pace) still come from `businesses`, which onboarding and Settings keep writing (dual write, plus a kit version each save). The full design is `docs/brand-kit-v2-design.md`.
- Before: Brand answers lived only on `businesses`; nothing stored a brief, offerings, rules to avoid, banned words, confirmed facts, notes or voice samples, and nothing could show the user what changed and when.
- Why these choices:
  - **Storage first, screens later.** Onboarding stays cosmetic until generation reads it, so the table and reader ship before any screen (Gurnoor's build order).
  - **Core fields stay on `businesses`.** Every planner, the coordinator, campaigns and the credit guard read them there today; moving them would touch working features. The kit only adds context, and the reader fails open to "no kit", so a missing table or bad JSON can never stop a plan or a post.
  - **Prompts unchanged without a kit.** The `brandKit` key and the rules section exist only when a kit has content, so current accounts get byte-for-byte the same prompts (several tests pin those prompts).
  - **Best-effort kit write.** A failed insert is logged, never shown as a failed save, because the businesses row is still the source for the core fields. Rejected: making the save fail (would block onboarding on a migration that is not applied yet).
  - **Type-only import in `lib/post/prompt.ts`** so the Node test suite can keep importing that module without the path-alias shim.
- Decisions on the onboarding design taken with Gurnoor (2026-10-21/22), to be built in slices 2 to 8: remove the monthly budget question and the "ask before publishing?" question (no live code reads `monthly_ad_budget` or `publishing_permission`; only the retired MARA chat prompt did); keep the automation level screen (read everywhere) but make it save the real values `manual` / `assisted` / `autopilot` with plan badges, fixing today's bug where the wizard stores the card title text and every reader treats it as Assisted; screen 2 asks for 4 to 5 past posts as uploads with a short disclaimer instead of an Instagram connection, which stays on the last screen; Instagram is never scraped.
- Prompted by: the Brand Kit v2 design task; while mapping which code reads each field we found the two dead fields and the automation label bug.
- Consequences: Migration 0059 must be applied to the dev project before browser testing and to production before deploying this code (`handover/changes-log.md`). Ten tests pinned to "newest migration is 0058" moved to 0059. Settings still shows the budget and permission fields until the Brand Hub (slice 2) replaces that form. Reel/Story visuals, campaigns and the coordinator do not read the kit yet (slice 9).
- 2026-11-01: the file is now `0075_brand_kits.sql` (same content, renumbered at the merge with `main`, which had its own 0059; see the 2026-10-31 entry). The dev database needed no change.
- Testing: `tests/brand-kit-context.test.mjs` (10 tests): 0059 applies on PGlite after every earlier migration; another user cannot read or insert into your rows; no update/delete for users; duplicate versions and unknown sources are refused; the bucket is private; the reader caps and tolerates garbage and fails open; payloads carry `brandKit` only with content; system prompts unchanged without a kit; onboarding and Settings append version newest + 1 and still succeed when the insert fails. Full run and checks: `docs/baseline.md` row 2026-10-22. Browser check: pending (needs 0059 on the dev project; steps in the handover changes-log row).
- Status: Active

## 2026-10-20: "Continue with Google" on login and signup, keys in the Supabase dashboard only
- Decision: Add Google sign-in through Supabase's own OAuth support (`signInWithOAuth`, provider `google`), returning to the existing `/auth/callback?next=/app`. One server action (`app/auth/google/actions.ts`) and one button component (`app/components/GoogleButton.tsx`) shared by `/login` and `/signup`. The Google client ID and secret are pasted into the Supabase dashboard, never into code or env vars.
- Before: Email/password only. "Google sign-in" was listed under "Not built yet".
- Why these choices:
  - **Reuse the callback.** Google's flow ends with the same code exchange as email links, so the existing route and its exact allowlist (`/app`) already finish the sign-in. Rejected: a Google-specific callback (duplicate code).
  - **No new env vars.** Supabase holds the Google keys, so switching Supabase projects needs only the dashboard step (`handover/production-setup.md` A9). A new OAuth client is used, not YouTube's: different purpose and scopes, and YouTube's keys stay in `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` for channel connect.
  - **New users go through onboarding without new code.** No database trigger creates a business row on sign-up; the shell layout sends anyone without a finished business row to `/app/onboarding`. Verified in `app/app/(shell)/layout.tsx`.
  - **Same email, same account.** Supabase links an OAuth identity to an existing user with the same email automatically when both are verified. Google emails are always verified; our signups are verified by the confirmation link. No setting to change ("Manual linking" stays off). If "Confirm email" were ever switched off, unverified accounts could not be linked and Google would create duplicates; keep it on.
  - **Server action, not browser SDK.** Matches login/signup; the PKCE verifier is stored in the cookie by the server client.
- Trade-off accepted (Gurnoor, 2026-10-20): if the code exchange fails *after* Google, the callback cannot tell a Google return from an email link, so the user sees the "confirmation link is invalid" message. Keeping the exact `?next=/app` return address was preferred over adding a marker parameter. A refusal *before* Google (provider disabled, bad keys) shows the Google-specific message `/login?error=google_failed`.
- Known limit: a Google-only user who later tries email/password signup with the same address gets the "check your email" screen but no new account; "Forgot password?" sets a password instead. Noted in the handover.
- Testing: `tests/google-sign-in.test.mjs` (3 tests, failed before the code existed): the action asks for provider `google` with the right return address and redirects to the URL Supabase returned, or to the login message on failure; both forms render the button; the login page shows the Google message for its fixed key only. The doubles gained a fake `signInWithOAuth`. Full run and checks: see `docs/baseline.md` row for 2026-10-20 (Google). Browser check: done by Gurnoor on 2026-10-20 on the development project (new user → onboarding, existing user → same account, cancel → login message), works. The Google consent screen is still in "Testing" (only listed test users can sign in); publishing it is a production-day step in `handover/production-setup.md` A9.
- Prompted by: Gurnoor's task on 2026-10-20.
- Consequences: `handover/changes-log.md` has a row (Google Cloud client + Supabase provider, dev and prod pending). Part D of the handover gained three Google smoke tests. `ARCHITECTURE.md` no longer lists Google sign-in as missing.
- Status: Active

## 2026-10-20: After a password reset, sign out everywhere and return to login
- Decision: A successful password reset no longer logs the user in. The reset action sets the new password, ends every session for the account (`signOut({ scope: "global" })`, this browser and any other device), and sends the user to `/login?notice=password_reset`, where a fixed green notice says "Your password has been updated. Log in with your new password."
- Before: The reset action went straight to `/app` using the recovery session the email link had created (2026-10-17 entry, "then `/app`").
- Why: Gurnoor's call after testing the flow: "there's a layer of safety involved there". Re-entering the new password proves the person who clicked the link also knows the password they just set, and the global sign-out means a reset also kicks out anyone else who was sitting in the account, which is what most people expect "reset my password" to do. Rejected: keeping the automatic login (one click less for the user, but a stolen or forwarded link would land straight in the app and leave other sessions alive).
- How it is kept safe: the login page can only show text for its two fixed keys (`error=confirm_failed`, `notice=password_reset`); anything else in the address bar shows nothing. If the sign-out call fails after the password was already changed, the user still goes to login (the recovery session is single-use and the new password is in place), and the failure is logged on the server.
- Side effect: a logged-in user who opens `/reset-password` directly and changes their password is also signed out everywhere and must log in again. Acceptable; it is the same safety rule.
- Testing: `tests/forgot-password.test.mjs` test 4 now expects the sign-out call and the login target (failed before the change), test 5 checks the form no longer promises an automatic login, and new test 6 renders the login page with the notice key, an unknown key and no key. Full run and the three checks: see `docs/baseline.md` row for 2026-10-20. Browser check: done by Gurnoor on 2026-10-20 on the development project (`handover/production-setup.md` Part D item 2), works.
- Prompted by: Gurnoor's browser test of the forgot-password flow on 2026-10-19.
- Consequences: No Supabase or Vercel step, so no `handover/changes-log.md` row. The 2026-10-17 entry's "then `/app`" is replaced by this one; its other choices stand.
- Status: Active

## 2026-10-17: Forgot-password flow, built account-agnostic; a `handover/` folder for production setup
- Decision: Add forgot password using Supabase's own reset email and the existing callback, with no project-specific value in code. Create `handover/` holding the production setup runbook and a running log of code changes that need an outside step.
- Before: No way to recover a lost password (the audit's step 1). Production setup knowledge lived only in `docs/deploy-voom-today.md` and chat history.
- What was built: `app/forgot-password/` (email form, server action `requestPasswordReset`), `app/reset-password/` (new password + confirm, server action `resetPassword`), a "Forgot password?" link on `/login`, and `/reset-password` added to the callback's exact allowlist. The callback now sends a broken reset link to `/reset-password?error=link_invalid` instead of the login error, so the user gets a reset-specific message and a "Request a new link" button.
- Why these choices:
  - **Same reply for every address.** The request action ignores Supabase's result entirely, so the form cannot be used to discover who has an account. Only a malformed address gets a field error.
  - **Reuse the callback.** Supabase's reset link is the same "code exchange" mechanism as signup confirmation, so one allowlisted `?next=` value covers it. Rejected: a separate `/auth/reset` route (duplicate code, second allowlist).
  - **Server actions, not browser calls.** Matches login/signup; the password never passes through client-side Supabase code.
  - **Account-agnostic.** The link is built from `NEXT_PUBLIC_SITE_URL`; the email template is Supabase's default `{{ .ConfirmationURL }}`. Switching to the production project needs only env vars plus the dashboard checklist.
  - **No Resend requirement.** Login emails are sent by Supabase, not by the app, so any SMTP provider works, or none in development (built-in mailer, ~2 emails/hour). Resend is listed as one option because campaign email already uses it.
  - **Config-as-code deferred.** Supabase's CLI can push auth settings from a file in the repo (`supabase config push`). Rejected for now because it requires linking the CLI to production and we have not confirmed how production's migrations are applied; revisit once that is known.
- Known limits: the emailed link must be opened in the same browser that requested it (code-exchange flow; same as signup). Any logged-in user can open `/reset-password` and change their password there (harmless). `same_password` and `weak_password` errors from Supabase are shown as field errors; any other error is treated as an expired link.
- Testing: `tests/forgot-password.test.mjs` (5 tests, all failed before the code existed) run the real actions, callback and reset page against doubled Supabase/Next modules (`tests/helpers/auth-doubles.mjs`). Full run 1673 pass / 0 fail / 4 skipped; typecheck clean; lint 0 errors, 16 warnings. Browser check: pending on the development Supabase project (needs A4/A5 from `handover/production-setup.md` done first).
- Prompted by: Gurnoor's task on 2026-10-17, plus "make it plug-and-play for production".
- Consequences: `handover/changes-log.md` must get a row for every future change that needs an outside step. `docs/deploy-voom-today.md` now defers to `handover/production-setup.md`.
- Status: Active, except "then `/app`" after the reset: Replaced by 2026-10-20 "After a password reset, sign out everywhere and return to login".

## 2026-10-17: Three truthfulness fixes: Instagram status, Free-plan Generate, empty-channel Build plan
- Decision: Fix three places where the app told the user something untrue or nothing at all. Each fix has one automated test in `tests/truthful-status-and-guards.test.mjs` that failed before the fix and passes after.
- Before:
  1. The Connections page always showed Instagram as "Connected" because the card helper defaulted `connected` to true and the Instagram card never passed a value.
  2. "Generate" in Post Studio asked MARA for copy and saved it into the draft *before* checking the plan and credits. A Free user was refused with a 402, but their caption had already been overwritten. When the image step failed afterwards, the copy stayed saved and the message said "MARA saved the copy".
  3. "Build plan" with no social channel selected did nothing visible: the server returned a clear "no supported social channels selected" outcome, but the Plan screen deliberately hid that outcome (`PlanWorkspace.tsx`) and had no text for it.
- What changed:
  1. `app/app/(shell)/connections/page.tsx` reads the real `instagram_connections` row with `getInstagramConnection`, the same way TikTok and YouTube already did, and passes a real `connected` value, status label and description. The helper default is now `connected = false`, so no card can claim a connection it never proved. The Email card passes `connected={email.configured}` so its display is unchanged.
  2. `app/api/posts/[id]/generate/route.ts`: the plan and credit guard now runs before any AI call. The generated title and caption are held in memory and written to the draft only after the visual is generated, validated and stored. Every refusal or failure path leaves the draft untouched, refunds any reservation, and says "Your draft is unchanged". An unused variable was removed (lint warnings 17 → 16).
  3. `components/voom/operating/PlanWorkspace.tsx`: the outcome notice is now shown for the no-channel state and says "Nothing was planned: no social channel is selected", with links to Settings and, when the real connection rows show a channel not connected, "Connect Instagram first" in Connections. `PlanOutcomeNotice` is exported so the test can render it.
- Why: Users must never see a status or a result the system cannot back up (same rule the TikTok and YouTube tiles already followed). Money matters: a refused generation must cost nothing and change nothing. Rejected: keeping the generated caption on image failure (simpler for the user, but it leaves the draft half-changed by a run that reported failure).
- Trade-off accepted: when the image provider fails, the user now loses the generated caption as well and must click Generate again. Credits are refunded either way. Edge case: if the visual is stored but the caption save then fails, the response says exactly that, the credits are refunded, and the text stays unchanged.
- Testing: `tests/truthful-status-and-guards.test.mjs` (A: source check on the page; B: runs the real route with the real plan rules and credit guard against doubled I/O in `tests/helpers/generate-route-doubles.mjs`, for Free refused / Pro image failure / Pro success; C: renders the notice). Five existing text-matching tests were updated to the new wording only. Full run: 1668 pass, 0 fail, 4 skipped; typecheck clean; lint 0 errors, 16 warnings. Browser check: done by Gurnoor on 2026-10-20 on the development project, works; the edge cases (a refused or failed generation leaving the draft untouched) will only be fully seen in real use.
- Prompted by: Gurnoor's bug list on 2026-10-17.
- Consequences: Any future change to the generate route must keep the order guard → copy → visual → save; test B enforces it. The test-doubles pattern (module hook scoped to one route file) can be reused for other API routes.
- Status: Active

## 2026-10-17: The 4 skipped tests are redundant on purpose; their replacements test real SQL
- Decision (fact recorded): `npm test` always reports 4 skipped tests. They are tests 3, 5, 6 and 15 in `tests/voom-plans-credits-v1.test.mjs`, skipped deliberately by the original developers, not broken and not waiting on a missing tool. Leave them as they are; the baseline (`docs/baseline.md`) expects exactly 4.
- Before: On 2026-10-16 we assumed the skips were browser-layout tests missing a Chromium install. That was wrong: Google Chrome is installed, the test helper finds it, and all 25 browser-layout tests pass.
- Why they are redundant: migration `0035_voom_plans_credits.sql` moved the credit-ledger rules out of app code and into three Postgres functions (`reserve_media_credits`, `refund_media_credits`, `settle_media_credits`) plus `voom_plan_allowance`. The old v1 file uses a simple fake database that only imitates tables, not functions, so those four tests can no longer exercise the real logic. Rather than delete them, the developers skipped each one with a note pointing to its replacement.
- Where the replacements are and what they cover:
  - Test 3 (Autopilot only auto-generates when all conditions hold) → `tests/voom-plans-credits-safety.test.mjs` sub-tests 5 and 6, plus the mode rules still active in v1 tests 1, 2 and 8.
  - Test 5 (refund when generation fails before creation) → `voom-plans-credits-safety` sub-test 9, and `tests/workflow-video-hard-timeout.test.mjs` test 4c.
  - Test 6 (no double charge for the same generation id) → `voom-plans-credits-safety` sub-test 8, and `tests/manual-replenish-cost-safety.test.mjs` test 5b (two fast clicks pay once).
  - Test 15 (remaining credits = allowance + purchased − charged) → `voom-plans-credits-safety` sub-tests 4 and 7.
- How the replacements work: `voom-plans-credits-safety` uses the helper `tests/helpers/pglite-supabase.mjs`, which starts PGlite (a real Postgres running inside Node, no install needed), applies every file in `supabase/migrations/` in order, then calls the actual database functions. So the replacements prove the real SQL that production runs, which is stronger than the old fake-table tests ever were. All replacement tests pass (verified 2026-10-17).
- Consequences: If someone later changes the credit rules, edit the SQL in a new migration and extend `voom-plans-credits-safety`, not the v1 file. If a future run shows a skip count other than 4, something changed and must be explained. Also noted: the browser-test helper (`tests/helpers/rendered-surface.mjs`) has no timeout on page measurements, so a stalled Chrome can hang `npm test`; seen once, fix not yet scheduled.
- Status: Active

## 2026-10-16: 2FA comes before onboarding
- Decision: Build 2FA (authenticator-app codes, optional per user) right after forgot-password and Google sign-in, before the onboarding rebuild.
- Before: The audit recommended deferring 2FA until after onboarding because it changes the central "who is logged in" check.
- Why: Gurnoor's call; he wants the sign-in area finished as one block.
- Prompted by: Gurnoor's answer on 2026-10-16.
- Consequences: The 2FA step must be tested extra carefully (it can lock users out if wrong); onboarding starts one step later.
- Status: Active

## 2026-10-16: LinkedIn will post as both the founder's profile and the company page; Voom has no registered company yet
- Decision: Target both personal-profile and company-page posting on LinkedIn.
- Before: Open question (profile vs page vs both).
- Why: Gurnoor's call.
- Prompted by: Gurnoor's answer on 2026-10-16.
- Consequences: Voom has **no registered legal company**, and LinkedIn's Community Management API (required for company-page posting and for page analytics) only accepts registered legal organizations — so the company-page half is blocked until a company is registered. Personal-profile posting ("Share on LinkedIn") can proceed sooner, but LinkedIn keeps personal-post analytics closed, so there is no measurement loop for personal posts. Registering a company is on the critical path; Meta's full app approval is also expected to need a verified business (confirm during the application).
- Status: Active

## 2026-10-16: Instagram posting is not Meta-approved yet
- Decision (fact recorded): Meta App Review has NOT been passed. Posting currently works only because the app is in its pre-approval state, where users with a Business/Professional Instagram account connected to the developer setup can post. Real customers cannot use it until Meta approves the review.
- Prompted by: Gurnoor's answer on 2026-10-16.
- Consequences: Start the Meta App Review early (it needs the privacy/terms pages, a screencast, and likely business verification). Until it passes, test publishing with our own accounts only.
- Status: Active

## 2026-10-15: Fix the current app instead of rebuilding from scratch
- Decision: Keep the existing codebase and fix/extend it.
- Before: The plan was a from-scratch rebuild, treating the live app only as a behaviour reference.
- Why: A code review found a disciplined codebase: about 70k lines, ~1,600 passing tests, security rules on all 64 tables, and working publishing queues with encrypted platform tokens. Rebuilding that plumbing would take months and add nothing new. Rejected: full rebuild (too slow); keep building as-is (it is over-built in areas we don't need yet and missing the brand/onboarding moat).
- Prompted by: Access to the real repo and the review in `reference/voom-real-code-review.md`; the rebuild plan was judged too slow.
- Consequences: Work is lean and incremental. Unneeded features stay in the code, not deleted.
- Status: Active

## 2026-10-15: Target platforms are Instagram, TikTok and LinkedIn
- Decision: Focus on Instagram, TikTok and LinkedIn.
- Before: The app supports Instagram, TikTok, YouTube and email. LinkedIn does not exist.
- Why: Gurnoor's product direction.
- Prompted by: Re-planning after the code review.
- Consequences: LinkedIn must be built from zero and needs LinkedIn's Community Management API approval for company pages (registered legal entity, review; weeks to months). YouTube and email code stay but are not a focus.
- Status: Active

## 2026-10-15: Order of work: auth basics, then onboarding, then content quality
- Decision: (0) put repo under git and run it locally; start slow platform approvals now; (1) forgot password; (2) Google sign-in; (3) 2FA, possibly deferred until after onboarding; (4) onboarding rebuilt as a Brand Kit; (5) feed Brand Kit into content generation; (6) LinkedIn.
- Before: No agreed order.
- Why: Cheapest and most necessary first; onboarding is the biggest lever on content quality; external approvals are the longest lead time.
- Prompted by: Gurnoor's direction and the audit (`voom-fix/AUDIT.md`).
- Consequences: Only the files each step needs are changed.
- Status: Active

## 2026-10-15: Onboarding becomes a "Brand Kit": take what they have, ask what they don't
- Decision: Onboarding collects existing assets first (website, Instagram posts, logo, reference posts, brand docs), then asks guided questions with examples for gaps, including an explicit "what we don't want" list. It ends with a MARA-written Brand Brief the user confirms.
- Before: 8 short steps of chips and one free-text description; no assets; the website was saved only for email; one Skip button skipped everything.
- Why: Content can only be on-brand if the brand is captured properly. Examples prevent decision paralysis.
- Prompted by: Gurnoor's requirements and the audit finding that generation receives only ~7 short fields.
- Consequences: One new table (`brand_kits`) and one storage bucket. Existing `businesses` columns are still written so nothing breaks.
- Status: Proposed (awaiting Gurnoor's OK on the question list)

## 2026-10-16: Repo instructions are agent- and session-agnostic
- Decision: All working rules live in `AGENTS.md` (the file most AI coding tools read); `CLAUDE.md` is only a pointer to it. Everything a fresh session needs (rules, `ARCHITECTURE.md`, `DECISIONS.md`) lives in the repo itself, so any tool and any new session starts with the same knowledge.
- Before: The rules were written in `CLAUDE.md`, which only Claude Code reads; `AGENTS.md` held only the auto-generated Next.js notice.
- Why: Gurnoor may use different coding tools and sessions; the setup must not depend on which one.
- Prompted by: Gurnoor's instruction on 2026-10-16.
- Consequences: `next dev` keeps rewriting its own marked block at the top of `AGENTS.md`; our rules sit below it and are untouched. If a rule changes, edit `AGENTS.md`, never `CLAUDE.md`.
- Status: Active

## 2026-10-15: The coding agent never runs git
- Decision: The coding agent (Claude Code or any other tool) prints git commands; Gurnoor runs them himself.
- Before: No rule.
- Why: Gurnoor wants control over what is committed and pushed while the setup is being sorted out.
- Prompted by: Gurnoor's instruction.
- Consequences: Encoded in `AGENTS.md`.
- Status: Active

## 2026-11-12: Legacy authentication reconciliation draft
- Decision: Prepare private tracking separately from account ownership verification and Google linking enforcement.
- Why: Previously auto-confirmed email addresses do not prove ownership; server assertions and the current recovery proof alone are not sufficient evidence.
- Consequences: Google login stays disabled until the full reconciliation and Auth-level release gate in `docs/legacy-auth-reconciliation.md` is satisfied. Migration 0076 is a local draft, not applied.
- Status: Local draft; no hosted changes.

## Known state (updated 2026-10-16; original 2026-10-15 notes folded in)
- The working folder is now a **real clone** of `github.com/pavjassehgal-commits/voom-real` (Gurnoor has access as `gurnoor-epay`), on his own branch `gurnoor-dev`, level with `main` at commit `8067316` (15 Oct 22:27). The earlier zip, which the audit used, matched `main` as of 13 Oct 16:13 (commit `b710063`), so the audit's baseline is precisely known.
- What landed on `main` since that baseline (PRs #74–#79, ~4,800 lines in 62 files): TikTok audit-compliance work (a per-post consent sheet, server-side video-duration checks, fail-closed preview validation, a TikTok site-verification file) and email work (a cleaner email-sending layer, an email campaign results panel). **None of it touches auth, onboarding, navigation, the plan route or the two known bugs — the audit's findings and the plan order are unaffected.**
- The repo is **actively developed by its owner** (6 PRs merged 13–15 Oct). Consequences: pull `main` into `gurnoor-dev` before every work session, and agree a division of work with the owner — they are investing in email (which this plan sidelines) and appear to be preparing the TikTok audit already, so check before filing a duplicate audit application.
- Migrations 0052–0054 are still absent from `main` (0051 jumps to 0055); the fresh pull did not change that. Harmless for a fresh test database (the files present apply in order); which migrations production runs is still unconfirmed.
# Local combined authentication release gate

Keep Google login in the combined release but require the server-only
`VOOM_GOOGLE_AUTH_ENABLED=true` setting for both its visible controls and server
action. Default off; this application gate does not stop direct Supabase Auth
requests. Keep the Google provider disabled until the legacy account-linking
risk is resolved at the provider level. The dedicated `/auth/recovery` flow
remains responsible for recovery proofs, rather than the generic callback.

## 2026-11-24 — Local approval-safety candidate (not deployed)

Decision: require reviewed versions at approval boundaries, and use a service-role transaction
to bind Instagram approval, current draft/action state and future scheduling checks. A card
revision also travels from the browser, preventing a server refresh from substituting content
the owner has not reviewed. Native editors retain their platform consent and add a base-version
compare-and-swap. Campaign TikTok/YouTube approval redirects to that platform editor.

Reason: optional versions and proposal-time-only checks allowed stale approvals. Independent
HTTP reads/writes cannot make draft/action decisions atomic. Synchronization must also refuse
withdrawn versions. Existing idempotent queues and provider-owned job boundaries are retained.

Trade-off: proposed 0080 must be reviewed and deployed with the app in a separate authorized
release. The code fails closed if its RPCs are missing. 0079 is left available for the separate
Memory candidate; production 0078 Instagram work is preserved. No live migration was applied.

## 2026-11-24 — Step 1B lateness and recovery policy (local only)

Decision: allow automatic Instagram publication only before approved schedule +20 minutes.
Keep the minimum new-schedule lead at one minute; reject rather than round invalid instants.
Retry times cannot extend the approved window. Expired work retains content and provider
identity and requires explicit owner recovery. Container-bearing work is reconciled read-only;
provider-confirmed publication remains historical truth even when discovered late.

Owner rescheduling uses the reviewed version and atomically parks unclaimed queues until
synchronization completes. Legacy TikTok/YouTube and LinkedIn approval cards hand off to
native editors; generic approval cannot replace platform consent.

Release constraint: independently review and apply proposed 0080 before dependent application
code. Revert dependent app code and drain in-flight invocations before SQL rollback. The
rollback restores baseline function definitions without changing customer rows; it restores
the old baseline lateness behavior, so it is not a safety mitigation. Nothing was deployed.

## 2026-11-24 — Step 1C cancellation and rollout decision

Changing time is not consent to resume cancelled publishing, including Pause all. Reject
ordinary reschedule of cancelled rows before draft mutation; retain cancellation on unschedule.
Fresh platform approval remains the explicit resume boundary and retains native consent.
Expired provider submissions are read-only recovery cases, not automatic retry candidates.
The migration-first/app-second compatibility interval must fence mutations and old workers,
and rollback must revert/drain app before reverting SQL. Baseline publishers remain fenced
after rollback because baseline lacks the lateness protection. Staging plan documents gates.

## 2026-11-27 — Brand Kit persistence and unavailable reads (N01/N02, local candidate)

Require the existing Brand Kit append before reporting onboarding success or marking a new
business complete. Keep the basic profile/business writes on partial failure and tell the owner
to retry with retained answers. Onboarding reuses an identical newest snapshot; a unique-version
collision retries from the newest row, preserving fields owned by other sections. This uses the
existing 0075 constraint, with no new migration or changes to Settings' save contract.

Generation must distinguish a successful empty read from a database/transport failure. The
canonical reader throws a typed, retryable error on failure; current Post Studio, workflow,
shared video and interactive route consumers propagate it before generation. Missing-kit
businesses and successful prompt construction are unchanged. No Memory integration or prompt,
provider, approval or publishing changes.

Trade-off: the existing onboarding persistence remains staged across tables, not transactional.
The error explicitly describes partial success. Concurrent changes to different owned sections
are merged on collision; overlapping fields retain the existing last-save-wins behavior. PGlite
interleavings are not a claim of multi-session PostgreSQL testing. Baseline verified read-only:
Production Vercel source `1f619f2e79773570169f8d5a3e7390a8835c9d00`, ledger includes 0075/0080.
Implementation is isolated on `codex/brand-kit-reliability-1f619f2`; no release authorized.

## 2026-11-27 — Independent Brand Kit review corrections (local only)

Freeze physical Brand Kit cleanup, including unsaved-upload removal. A successful saved/reused
version is the reference-verification target; failed reads are unavailable, never an authoritative
empty keep set. No post-read Storage.delete can safely exclude a concurrent save without a shared
lease/reference protocol, so retain historical and in-flight objects. DELETE responds 202 with
cleanupDeferred; owner/path restrictions remain. Cost: unused storage accumulates until a separate
garbage-collection design is authorized. No migration is needed for this conservative policy.

Fail required business/profile context reads with a typed retryable error. Missing businesses
remain distinguishable. The legacy Reel preview fallback cannot enforce arbitrary Brand Kit rules
through both AI and deterministic copy, so refuse it for nonempty kits before card mutation or AI.
Real video providers and their prompts remain unchanged. Polling retains local timeout enforcement
during context failures; workflow errors identify unavailable brand context accurately, and Brand
history failure offers retry rather than an empty editor. Broader campaign/email/image-context
integration is explicitly deferred. N01/N02 persistence retry protections remain intact.

## 2026-11-27 — Brand asset retention design gate (not implemented)

Inspection found that all eight retention requirements need a coordinated lifecycle: durable
upload inventory, editor/copy leases, database guards over direct kit inserts, immutable deletion
tombstones, email-copy lineage and an account-deletion manifest surviving auth cascades. An age
filter or cleanup-only lock cannot close these races. Per the user's explicit substantial-change
stop condition, retain the reviewed runtime and stop at `docs/brand-asset-retention-design.md`.
No collector or partial migration was introduced. Saved historical references deliberately pin
images; removing a current image is not authorization to erase history. A later complete lifecycle
implementation requires a new coordinated migration and verified Storage settlement semantics.


## 2026-11-29 — Isolated customer-experience Release A

Ship Calendar standalone visibility/error states and shared attention summaries
as a Production-based candidate independent of the unresolved refresh work.
Use the original Production-based feature commits, the narrow Approvals
identity/category-precedence correction, and accurate windowed Calendar fixtures.
Preserve Production refresh callbacks and navigation prefetch exactly; new Plan
loaders, router-refresh controllers, cross-tab synchronization and mobile drawer
changes remain on the separate integration branch. No approval authorization,
publishing, database, billing or email E1 changes are part of this split.


## 2026-11-30 — Wave 0 before email E1

- Decision: stabilize the customer flow on an isolated Production-based branch. Reuse Phase 1A editor guards/timezone/Close fixes, retain Release A attention definitions, isolate the badge cache by owner and preserve captions during visual regeneration.
- Why: concrete customer-flow failures remain in Production; email E1 and Release B refresh architecture are separate paused work.
- Trade-off: owner changes cause a full navigation, closing old-account editors and clearing their local state instead of exposing or writing that state under another account. Saved drafts remain owner-scoped. Image regeneration retains saved copy; initial Create with MARA remains unchanged.
- Validation: focused handler/cache/provider-fake regressions plus existing safety suites, typecheck/lint and full comparison against untouched Production. Browser staging requires separate approval.


## 2026-11-30 — Wave 0 acceptance corrections

- Decision: preserve original instants through the existing schedule guard; reject new DST gaps and repeated-hour values with explicit instructions rather than guessing an occurrence. Saved unchanged folds retain their exact UTC instant. LinkedIn uses business time.
- Decision: keep request ordering local to Marketing Plan, reading snapshot and shared attention together through the existing workflow GET. Treat stale server props and mutation/poll payloads as refresh signals, never authoritative replacement data. No Release B controller or endpoint is imported.
- Decision: add the narrow 0083 service-role-only TikTok attachment RPC because application checks cannot safely exclude concurrent claims. Do not replace existing publishing/approval functions, raise upload limits or add AI video. Prepare rollback; apply nowhere hosted.
- Trade-offs: new repeated-hour selections require a different unambiguous time; manual uploads remain capped at 4 MiB. Browser startup and independent PostgreSQL sessions were unavailable locally and remain explicit review/staging gates.
- Validation: see docs/wave-0-completion.md. Existing safety assertions stay; migration allow-lists add 0083, and all prior migrations/queue/publishing/email/billing bytes are checked against Production.

## 2026-12-01 — TikTok approval synchronization race

- Decision: replace the approval service's separate TikTok Calendar/queue writes with one service-only 0084 function. Lock draft then queue; verify the saved approved version and schedule inside that transaction. Attachment can win before sync (sync refuses), or after sync (attachment withdraws both mirrors).
- Preserve: existing approval decisions, explicit consent, 0080, 0083, queue/claim/worker functions and fresh explicit reapproval behavior. No hosted migration or provider activity is authorized.
- Validation: the new service/SQL interleaving probes reproduce both queue-present/absent failures against the exact recovered service, and pass after correction. Embedded PostgreSQL ordering is not independent-session concurrency coverage. See docs/wave-0-completion.md for focused results and cutover gates.

## 2026-12-01 — Bind TikTok synchronization to the confirmed consent revision

- Consent-only settings changes do not advance the content version. Amend unapplied 0084 to require the request's exact persisted confirmation, including fingerprint, settings and confirmation time/identity, under the draft lock. Validate queue fields against that confirmation before either mirror is written. Never reread a newer confirmation and present it as the older request's authorization.
- Keep the RPC signature, grants, rollback, approval/attachment/worker behavior and all previous version/schedule guards. No additional migration or hosted operation. Focused PGlite ordering and fake-provider worker tests pass; independent-session PostgreSQL and browser QA remain separate gates.

## 2026-12-02 — Keep provider asset edits outside the Zod graph

Move existing pure asset helpers to `assets-client.ts`; point `VoomProvider` there and preserve the `assets.ts` validation API. This removes Zod’s eval-capability probe from the Wave 0 client bundle without changing schemas, global Zod configuration, CSP or network interception. No dependency upgrade or hosted operation.

## 2026-12-02 — Wave 1 starts with supported LinkedIn setup

Use Production `374fe112` in an isolated local branch. First enable LinkedIn selection and
real status in the existing onboarding, as required by blueprint Track A Step 1. Reuse the
planner, preference saves and authorization route; describe only personal-profile text posts.
Defer the six-entry menu until Plan/Library provide access to the functionality being folded
in. Defer starter credits/default-mode changes until entitlement and gift decisions are clear.
No migration, new provider or Track B implementation. See `docs/wave-1-customer-flow.md`.

## 2026-12-02 — Six-entry blueprint menu, legacy access preserved

Use the exact blueprint order Home, Plan, Create, Library, Results, Brand, with Channels and
Settings below workspace context. Phone uses the five tabs in the mockup; Brand stays in the
drawer. Keep legacy pages intact and reuse their loaders for new named destinations.
Expose existing approvals/MARA/automations within Plan and content/calendar within Library;
do not claim the later unified workflow/data surfaces are implemented. Hide Campaigns/Contacts
from the menu as directed, retain deep links and existing search access. Backend email/YouTube
behavior and all publishing/approval permissions remain unchanged. No migration or new flag.

## 2026-12-02 — Three-screen setup reuses Brand Kit versions and planning-only execution

Store resumable progress under `answers.onboarding_setup_v1` in existing owner-scoped Brand
Kit versions, keeping confirmed fields separate. Keep an owner-keyed local recovery copy for
edits pending the debounced save. Avoid a migration/new persistence service. Reuse website/
brand extraction and asset editors. Defer uncollected avoid/facts/voice-sample questions to
Brand, preserving existing data. Complete only after explicit planning-only generation yields
a confirmed first week; preserve existing entitlement/rate/credit/approval boundaries. Do not
grant starter credits or new Assisted entitlement before those business decisions are settled.
Weekly note is run-local prompt data, not a permanent brand claim. Keep browser QA for the
requested batch. Full implementation record: `docs/wave-1-onboarding.md`.

## 2026-12-02 — Keep words confirmation separate from publishing approval

Reuse content_meta planning metadata for a saved-words receipt (version + text/script hash),
not draft status or approved_content_version. Use current CAS guards and existing database
approval invalidation. AI text corrections are proposals until deliberately adopted/saved.
Use current central credit pricing and atomic reservation for the explicit first-picture
handoff, retaining captions and requiring separate final approval. Plan's explicit builds now
narrow to planning_only. Keep legacy scheduled/approved controls and native-video consent flows.
No migration or new price. Implement per-item first; whole-week batch orchestration follows
combined browser acceptance. See `docs/wave-1-words-first-plan.md` for exact boundaries.

## 2026-12-02 — Weekly words/pictures reuse existing spending; final bulk waits for an atomic cancellation guard

Use explicit per-post reviewed versions/fingerprints, one aggregate cost confirmation and
existing per-item credit reservations. Persist request manifests/results in draft planning
metadata via CAS so a duplicate never resumes partial paid work. Keep interrupted attempts
unknown/blocked until individual verification; status lookup is read-only. Do not add a batch
billing ledger, credit gift or entitlement. Stop unstarted work before the request runs too long.
Defer final bulk approval: approve_reviewed_post intentionally reopens cancelled queues, and a
pre-read cannot guard cancellation races. A narrow transaction-level no-rearm option is needed,
which requires a separately scoped migration. Existing individual final approvals remain.

## 2026-12-03 — Fence withdrawn Instagram versions at the database boundary

Use additive 0085 history/triggers plus the existing approval lock order, rather than a UI-only
bulk eligibility test or an optional bypassable no-rearm flag. Track the queue's actual approved
version, including schedule-only reschedule handoff, so cancellations fence the correct version.
Keep legacy RPC signatures but enforce the fence for old callers and direct old status/queue
writes. Retain history across metadata saves and queue deletion; require a genuinely saved new
version and explicit review for recovery. Backfill ambiguous historical cancellations conservatively.
Final weekly approval is Instagram-only; consent-bearing native channels stay individual. Reuse
existing approval/synchronization and Slice 5 durable request receipts; no new approval/billing
architecture or entitlements. Retain 0085 during any application rollback to known Wave 0 code;
pre-Wave-0 writers are outside the compatible cutover. Native independent-session tests remain
blocked by macOS shared-memory EPERM and escalation policy; browser acceptance is deferred.
Full cutover requirements and a disposable native runner: `docs/wave-1-final-bulk-approval.md`.

## 2026-12-03 — Correct first-week copy and remove repeated weekly reads

Keep the onboarding-specific saved-progress message at the onboarding boundary; do not change
planner persistence, completion, pricing or provider behavior. Optimize only words-only weekly
confirmation: retain fresh per-post owner/review/withdrawal reads and all CAS/receipt safeguards,
while removing whole-week reloads inside that loop. Keep paid/final paths unchanged. Use the
existing shared refresh event once. Reuse the reported 9/9 native and seven-area staging
acceptance at c63e0fac; only the two affected UX paths need targeted staging recheck.

## 2026-12-03 — Add a safe setup exit and avoid unused picture reads during words confirmation

Save pending setup before logging out; refuse a stale tab logging out a different current owner.
Reuse existing logout/BroadcastChannel handling and full login navigation. Clear only this owner's
local recovery copy after durable saving; keep its server progress for resume. Failed save/logout
keeps the recovery data and a retry path. Do not introduce another auth or onboarding store.
For words-only batches, reuse the exact words-validation/CAS mutation but omit unused media,
business-plan and credit-summary reads. Preserve withdrawal and pending-request checks, initial
preflight, claims/results, partial failures and duplicate suppression. No parallel mutations,
new RPC, migration, region change or hosted profiling. Hosted elapsed time needs remeasurement.


## 2026-12-03 — Approve and implement new-account starter image funding locally

Give genuinely new auth accounts exactly 15 nonexpiring image credits in the
account-creation transaction. Use a deterministic grant receipt and locked rollout
cutoff, with no old-account backfill or onboarding/login claim. Attribute starter
funding on existing ledger reservations, separate from ordinary monthly funding.
Free may spend only this pool on explicit five-credit pictures; paid images use
it first, while paid video/automatic work uses ordinary funding. Refund reserved
failure/cancellation once; do not restore a completed starter picture's allocation.

New-cohort Free accounts may use Assisted even after the gift is exhausted. Default
only the first workspace INSERT; preserve explicit Manual and all existing modes.
Limit the new Assisted authorization to social planning; existing email/paid-feature
checks stay in place. Keep final human approval and 0085/0086 safeguards unchanged.
Migration 0087 and application wiring are local only. Focused embedded SQL checks
pass; native PostgreSQL races, real PostgREST/GoTrue integration and browser checks
remain acceptance gates because the local sandbox denies shared memory/listening.

## 2026-12-03 — Hide YouTube in fresh setup while preserving owned history

Use existing per-owner selection/connection evidence rather than adding a rollout
marker or migration for a visibility decision. Fresh setup offers Instagram,
TikTok and LinkedIn. Keep the YouTube option for prior owned business/kit/progress
selections or a connection row (including disconnected), without auto-selecting
connected accounts or filtering stored preferences. Read only connection identity
under authenticated RLS; fail restoration on an unavailable read. Allow legacy
YouTube-only setup through its existing validators. Keep full Channels/Brand access,
OAuth, publishing, compliance and primary navigation unchanged. No starter/editor/
Creative Director changes; 0088–0090 remain exclusively reserved for Track B.


## 2026-12-03 — Integrate accepted Wave 2.1 and Wave 2.2 locally

Combine exact f559fd9 and 51341f8 in a separate baseline-derived worktree, retaining
both histories. Keep receipt-backed defaults/funding and owner-scoped YouTube
history as independent decisions. Preserve both shared setup changes and both test
fixtures, without copying either branch's shared files wholesale. Keep 0087 exact;
0088–0090 and Creative Director/media-engine work remain outside this integration.
No new product decision or production-code correction was needed. Local focused
checks pass; browser, native concurrency and real auth/PostgREST acceptance remain
for separately authorized independent isolated staging. No push or hosted change.


## 2026-12-03 — Separate pure automation mode display from server authorization

Fix the confirmed Settings client-to-server-only build chain by moving the existing
pure effective-mode function to its own browser-safe module. Keep the server
compatibility export, seal automation-safety with server-only, and retain all
server receipt/provenance and authorization logic. Add emitted-import regression
coverage and run an actual production build; TypeScript alone was insufficient.
No SQL/funding/YouTube/media-engine behavior changes. Local full build passes with
only font transport mocked because Google Fonts DNS is unavailable. Normal hosted
build and protected-browser acceptance remain Claude's next step, with no hosted
action authorized or performed by this correction.

## 2026-12-06 — Backend complimentary plans and nonexpiring gifts (local only)

Build the owner's requested controls as trusted Supabase Table Editor view/request table and
service-only RPC. The hosted Auth Users page cannot be extended by this application; do not
use editable user metadata or change credentials/hooks to grant product entitlements.

Plans reuse businesses.plan and existing allowances. Gifts use an audited, separately allocated
nonexpiring pool, including explicit manual media on Free, with no automatic-mode/publishing
consent changes. Matching request keys return the original receipt; mismatched retries and stale
expected plans fail atomically. Normal customer roles cannot see or mutate admin controls.
Migration 0093 is prepared only; no accounts change during installation. Rollback refuses once
any admin activity exists rather than deleting grants/audit. A future payment integration must
reconcile manual assignments deliberately. Operator docs: docs/admin-billing-operations.md.
## 2026-12-06 — Independent dual proof for self-service Google enrollment

Use a fresh password-only Supabase session plus a nonce-bound, server-verified Google Identity Services OIDC token to authorize one UUID. An automatically linked identity or matching email never supplies ownership proof. Existing supported Google login links the verified confirmed-email identity afterward; no manual identity writes or global manual-linking flag. Use `jose` for signature/claims verification. Keep raw credentials/tokens out of audit. Unsupported MFA/SSO, conflicting accounts and mismatched addresses require support. Enroll future password-first registrations for the same hook restriction; preserve existing Google-first eligibility and frozen legacy census. This is an isolated, disabled-by-default candidate requiring protected staging acceptance and separate Production authorization.

## 2026-12-08 — Preserve browser timer receiver and completed acceptance

Keep the existing ten-minute DB limit and fail-closed stale-session checks. Wrap native browser timer methods with their global receiver to correct the observed Chrome Illegal invocation. The required NextRequest GET parameter satisfies Next's generated type contract without changing runtime behavior. Reuse the 52 + 26 passing checks, two timer regressions, type/lint results and successful real sandbox dual-proof and same-UUID native Google sign-in. Local HTTPS operational records remain outside the release. Production migration, OAuth origin, deployment and promotion require separate authorization; preserve existing admission, ownership protection and quarantine. See `docs/releases/google-self-service-connect.md`.


## 2026-12-12 — Complete shared deferred discovery and one-off Plan visibility

The owner's explicit implementation request supersedes the earlier static-navigation-only
boundary. Use one build-time public discovery flag, off by default, across relevant entry
points and search queries; never repurpose it as authorization or a publishing pause.
Existing selected Email and owned YouTube history remain manageable, including disconnected
channels, without rewriting preferences or opening fresh channel discovery. Existing deep
links and backend work remain intact. Google Login, billing and provider controls are outside
this change.

One-off Create posts appear in a separate Plan section using existing Library state readers
and the shared Editor. Do not manufacture Plan membership, slots, schedule dates or approval.
A proposed draft time is labelled Time set, not Scheduled; only canonical scheduled states
receive that label. Retain the current 50-recent-record bound per channel group with a notice
and Library link. Published/rejected records remain history in Library. No schema/backfill.

Use latest source 3a8519145b54ebd401a6070e3e7939c9b0e44f55 for integration, and prepare a
separate patch-equivalent candidate on deployed staging f51b23758104d036b3e87a53413fa187f750df3c.
The latter preserves staging's existing PostOnce source/configuration instead of introducing
unreleased Production-integration commits. Neither candidate is deployed or release-approved.


## 2026-12-12 — Repair the one-off/weekly-review sibling key collision

Namespace only the new one-off section's owner key. Keep its owner-scoped remount boundary,
existing loading/error/read logic and separate weekly approval data intact. A full Plan fixture
must exercise parent attention loading transitions; testing the section alone missed the
sibling collision. Runtime correction is one line on the deployed staging baseline. No hosted
change or Track B/Production integration is authorized by preparation of this local candidate.

## 2026-12-21 — Local-only Plan recovery checkpoint (unfinished)

Slot generation recovery requires a durable receipt in addition to the expiring
lease: provider outcomes can be unknown after a worker dies. Preserve saved
output, honor explicit Retry-After, and never automatically resubmit an uncertain
request. Recover only the original active plan, slot and stage, subject to fresh
entitlement and automation checks. New migrations and cron remain local and are
not authorized for deployment. Channel defaults, legacy compatibility, credit
reconciliation and end-to-end acceptance remain open; see handover/next-session.md.

## 2026-12-21 — Hold uncertain video submissions for reconciliation

A provider transport failure, server failure, malformed response or lost
acknowledgement is not proof that a paid video job was rejected. Keep the
active-job barrier and reserved credits, classify usage as unknown, and never
submit a replacement automatically. A confirmed provider handle is retried as
a conditional database write and is safe to poll and settle idempotently; a
missing handle still requires manual reconciliation. Explicit refusals retain
existing refund behavior. This is local incomplete work, not release approval.

## 2026-12-21 — Do not treat image worker age as proof of rejection

A slow or interrupted synchronous image request may already have incurred
provider spend. Record submission intent first, preserve its active-job and
credit barrier on uncertain outcomes, and refund only an explicit provider
refusal after the failure state is confirmed. This is an interim safety hold,
not permission to leave credits reserved indefinitely: operator resolution,
spend accounting and integrated acceptance remain open. Local migration 0112
now adds atomic image attachment; its operator reconciliation remains open.
No migration was applied and no hosted action was performed.

## 2026-12-21 — Fence workflow image attachment

The workflow captures draft version and previous asset path before the provider
call. Local-only migration 0112 checks both under database locks, then attaches
the generated image and completes its generation in one transaction. Replays
after a lost acknowledgement cannot overwrite a later customer replacement.
An uncertain result stays held for reconciliation; no credit adjustment is made.
