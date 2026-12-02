# Wave 1 customer flow — local kickoff, 2 December 2026

Baseline: `374fe11230e38855e92c849fc5e469413606652e`.
Branch: `feature/wave-1-linkedin-setup`.
Read the complete `/Users/pavjassingh/Downloads/3-final-plan.html` (25 November blueprint).
Scope is Track A customer flow; Creative Director/Creative Lab is Track B and is not built here.

## Blueprint compared with baseline code

| Area | Already present | Remaining blueprint work |
| --- | --- | --- |
| Setup | Website/description extraction, uploaded brand assets, guessed answers, channel selection, saved Brand Kit, completion summary | Three screens, save progress as the owner goes, optional weekly note, build a real first week at Finish; new-account Assisted and starter gift |
| Navigation | Working routes for Today, Plan, Create, Calendar, Content, Performance, Brand, Channels | Six primary entries; Home/Results labels; one visibility switch for email/Campaigns/Contacts/YouTube; mobile tabs |
| Today/Home | Real workflow and channel reads; Wave 0 shared attention model | One actionable needs-you list and deferred setup checklist |
| Plan | Rolling seven-day plan, cadence, executable cards, authoritative attention refresh | Words-first stage, instruction-based idea changes, weekly note, explicit costed bulk picture creation, second review stage |
| Studio/Create | One-off drafts, format picker, real post/social editors; Wave 0 cancellation and unsaved-edit protections | Simpler one-off composer and a unified editor across supported channels, including LinkedIn |
| Calendar/Content | Saved, standalone, social and workflow entries; Wave 0 schedule protections | One Library surface rather than two destinations |
| MARA/Approvals/Automations | Separate overview, approval workspace and automation controls | Fold into Plan without losing access to controls or changing approval authority |
| Pictures | Existing providers, brand context, credit guards; editor image requests already use preserveCopy | Creative Director, layered changes and version strip belong to Track B; agree handoff before wiring |
| Results | Existing Performance and feedback helpers | Rename and simplify results-to-next-plan experience |

This is a code inspection, not a new hosted acceptance audit. Wave 0 deployment is supplied
by the user; no hosted status was queried and no Wave 0 suites were repeated.

## Practical sequence

1. Enable LinkedIn in current setup (this slice).
2. Add the common feature-visibility switch and six-entry shell. Provide working paths inside
   Plan to existing approvals/MARA/automation controls and a Library entry that preserves both
   Calendar and Content access before removing their separate navigation links.
3. Three-screen setup with resumable saved answers, weekly note, and real first-week creation.
   Resolve starter gift and account-mode entitlement rules before changing new-account defaults.
4. Plan words-first stage: free idea/caption edits, weekly note, cost preview and explicit
   picture-generation handoff. Preserve approved copy; agree Track B input contract:
   approved idea, approved caption, weekly note, channel, shape.
5. Finished-post review within Plan and Home's single actionable attention list. Preserve
   reviewed-version approval checks and provider-specific consent.
6. Unified editor/one-off composer and combined Library; finish mobile navigation. Track B
   change box/version strip waits for a real engine contract.
7. Results feedback improvements. Later TikTok upload and payment are outside this slice.

## First slice and acceptance

LinkedIn is implemented in the existing planner and authenticated status route but disabled
as Coming soon in onboarding. Enabling this supported channel removes a real setup dead end
without new architecture or a database change.

- Setup offers selectable Instagram, TikTok and LinkedIn; YouTube/Email preferences elsewhere survive.
- LinkedIn selection saves to both business preferences and Brand Kit answers through existing saves.
- LinkedIn is described as text posts to a personal profile, not images or company pages.
- Connection status uses the existing owner-scoped LinkedIn status endpoint.
- Connected, disconnected, unconfigured and failed reads are handled by the existing card UI;
  unavailable status never claims Connected. Connection still happens after setup.
- No publishing, OAuth, billing, SQL, security, cron or TikTok barriers change. No migration.

Changed: onboarding channel vocabulary and wizard status/description row; existing onboarding
save test now includes LinkedIn; focused browser scenario covers selection/deselection and four
status states at desktop/phone widths with all requests stubbed locally.

## Validation and remaining decisions

Log paths: `/tmp/voom-wave1-focused.log`, `/tmp/voom-wave1-typecheck.log`,
`/tmp/voom-wave1-lint.log`. Only focused checks; unrelated suites not run.
Browser harness cannot bind loopback in this execution sandbox (`listen EPERM 127.0.0.1`);
its test explicitly skips with that reason. No infrastructure troubleshooting attempted.

Blueprint proposals still needing a product decision: 30 starter credits, prices for picture
changes/full redo, and how Free-plan entitlement should support the new Assisted default.
YouTube visibility is specified as hidden in the blueprint; this is not permission to disable
its backend or alter compliance. No such changes are part of this slice.

Next: run the committed local browser test in a Mac terminal that permits loopback, then take
slice 2 (navigation/visibility with preserved access to existing controls). No hosted writes.

Final local result: 12 focused tests passed, 0 failed, 1 browser test skipped for the
loopback restriction. `npm run typecheck` passed; focused ESLint passed without output;
`git diff --check` passed. Browser interactions are not claimed as validated.
