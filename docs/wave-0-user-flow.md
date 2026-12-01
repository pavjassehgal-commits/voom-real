# Wave 0 — initial checkpoint (b014c299)

Acceptance gaps were subsequently found. See `wave-0-completion.md` for the follow-up implementation, migration requirement and current validation gates. The following records the initial checkpoint, not final acceptance.

Base: Production `f588ec15164b08ce866f9fc662842602da3909fe`.
Branch/worktree: `fix/wave-0-user-flow`, `.worktrees/wave-0-user-flow`.
Local implementation only. Email E1 and Release B are paused and untouched.

## Investigation and minimum fixes

| Report | Production evidence | Correction / boundary |
| --- | --- | --- |
| Editor Close | SocialEditorModal loading/error and loaded headers call history.back rather than the modal context. | Reuse Phase 1A modal close handlers. TikTok's inner-sheet Cancel behavior stays intact. |
| Unsaved approval edits | CampaignEditorModal sends status-only Approve or explicit Send even when local fields differ from the saved email. | Reuse Phase 1A saved-field guard and Save → review → Approve/Send instruction. Failed saves retain text; preview identifies unsaved content. No automatic save-and-approve and no email authorization/server changes. PostEditor already checks dirty fields before its version-bound approval; retain that path. |
| Business-local schedules | Social editor, email editor and TikTok sheet convert datetime-local through device Date; saved calendar detail hardcodes Dubai rather than the business timezone. | Reuse Phase 1A editor-schedule helper and four modal corrections. Business timezone comes from the owner-scoped business; unchanged schedules preserve the exact instant, including DST folds/seconds. Reject invalid dates and DST gaps. Existing server expiration guards stay. |
| Attention / switching accounts | Release A already provides shared identity/category precedence. Shell cache is module-global, has no owner boundary and drops changes arriving during a read. Notifications claim Nothing waiting while loading or on failure. | Keep count definitions unchanged. Owner-scope responses/cache, discard late results, coalesce one follow-up per in-flight change, clear on sign-out/switch. The account observer performs a full navigation on owner change to discard old page caches/editors, not Release B's refresh controller. Same-owner token refresh does nothing. Notification errors show Counts unavailable. |
| Caption rewritten with image | Image generation always writes newly generated title/content; the editor applies all returned fields, including text typed during the request. | Regeneration skips copy persistence. Existing-image requests automatically preserve copy; editor image-only requests also preserve manually written copy on the first image. A visual response updates the saved post/version/visual without replacing local editor text. Initial Create with MARA keeps its original copy-generation path. |
| TikTok draft limits | CreateContentModal already offers TikTok manual drafts; SocialEditorModal has native video upload and the consent sheet. Standalone AI TikTok generation is not offered. | No broken manual draft path established. Do not add a new AI video/provider capability in Wave 0. Preserve consent, privacy, disclosures and explicit publishing. |

The original File 3 document was not located by title; this scope follows the five explicit defects in the assignment. Calendar standalone visibility remains Release A's implementation.

## Affected implementation references

- `components/voom/modals/SocialEditorModal.tsx`: header dismissal, load and save time conversion.
- `components/voom/modals/CampaignEditorModal.tsx`: payload, saved-field comparison, requireSavedReview, loadPreview, save, markStatus and both explicit Send handlers.
- `components/voom/modals/TikTokPostSheet.tsx`: load and post schedule conversion; consent/settings checks remain.
- `components/voom/modals/SavedCalendarDetailModal.tsx`: business-local formatDateTime.
- `lib/voom/editor-schedule.ts`: editorScheduleInput/editorScheduleInstant.
- `lib/voom/store.tsx`, `lib/voom/types.ts`: initialize owner identity and business timezone from the server-loaded business.
- `lib/voom/workflow-counts.ts`, `components/voom/shell/Topbar.tsx`: owner-scoped cache and useWorkflowCounts.
- `app/api/voom/workflow/route.ts`: authenticated owner marker on badge responses only.
- `lib/voom/account-boundary.ts`, `app/app/Providers.tsx`, `app/app/layout.tsx`: auth identity boundary and provider reset.
- `components/voom/modals/NotificationsModal.tsx`: truthful loading/error subtitle.
- `app/api/posts/[id]/generate/route.ts`: image-regeneration copy-write suppression.
- `components/voom/modals/PostEditorModal.tsx`: generateImage/applyPost retain local editor fields.

## Reuse and exclusions

Selectively copied four editor components, editor-schedule and editor regression tests from
Phase 1A `4c76c6e39e29fbcb3beb9f6d52f31384682fea3c`. No cherry-pick, H1 server reset,
approval fallback change, email E1, migration or Release B infrastructure was imported.
Reviewed Release B's badge follow-up idea; implemented a small standalone account-scoped
cache, not its router refresh, Plan loader, cross-tab protocol or prefetch policy.

No provider implementation, billing rules, publishing workers, approval RPCs, queue behavior,
Calendar projection or attention category definitions are changed. All generation tests use
fake AI/media providers; no paid generation is executed.

## Validation

- Focused Wave 0 editor, timezone, attention/account and fake-provider tests: **69 passed**.
- Existing focused approval-safety suites: **95 passed**. Version-bound social approval, Pause-all and scheduling protection code are unchanged.
- `npm run typecheck`: passed. `npm run lint`: no errors, 16 existing warnings (same rules/messages as untouched Production; one line number shifts). `git diff --check`: passed.
- Full suite against exact baseline: Production **2,762 tests: 2,688 passed / 32 failed / 42 skipped**. Final candidate **2,805 tests: 2,730 passed / 33 failed / 42 skipped**. All 32 baseline failure names remain; no new product assertion failure was established.
- The extra full-suite failure is the unchanged `tests/brand-website.test.mjs:213` assertion that a local HTTP response must lose to a 1 ms timeout. Independently repeated the exact named probe eight times in each worktree: candidate failed 4/8; untouched Production failed 2/8 with the same Missing expected rejection assertion. No Brand Kit implementation/test change was made.
- The first full run identified two additional source guards pinning the old editor/cache implementation. Updated these guards to retain navigation/refresh exclusions and follow the badge model into the new cache; behavioral editor/cache tests cover the intentional changes. Both guards pass in the final full run.
- Existing baseline failures include cron/migration/source guards, LinkedIn/native-video expectations, workflow performance, browser cleanup and evidence/trend fixtures. This candidate does not claim a green full suite. Logs are local `/tmp/voom-wave0-{baseline,final-full}.tap`; rerun commands: `node --test --test-reporter=tap tests/*.test.mjs` in the candidate and untouched baseline worktrees.
- No live browser, paid generation, provider publishing, hosted data or database operation was performed. Controlled React handlers and fake-provider routes are local regression evidence, not staging QA.

New regression files: `tests/customer-editor-safety.test.mjs`,
`tests/wave0-attention-account.test.mjs`, `tests/wave0-image-copy.test.mjs`.
Existing attention, Production-readiness and Release A source guards were updated only
where ownership of the tested code intentionally moved; original count, navigation
and refresh assertions remain. Shell/workspace fixtures receive a synthetic owner.

## Remaining risks and staging checks

- Email server approval-version safety remains the separate paused E1 project. This change only prevents local unsaved edits from being mistaken for saved approval; it does not fix the stale-tab email authorization vulnerability.
- An account change closes old-account editors by full navigation. Unsaved local typing is not transferred to another account; saved drafts remain in their original account. Same-owner content refresh does not close editors.
- Browser QA is still required; controlled React-handler tests are not live-browser claims.
- Protected staging: Close during loading/error/success with unchanged history; dirty Approve/Send and failed-save/reopen; business/device timezone mismatch, midnight/year, DST gap/fold, unchanged scheduled instant and expiration; two owners in one browser plus sign-out/another-tab auth changes, late badge reads and rapid mutations; notification error/retry; mock image regeneration retaining saved and in-flight text; TikTok manual draft/upload/consent smoke without publishing.
- Independent review before protected staging. Any future GitHub push, PR or deployment requires separate authorization.
