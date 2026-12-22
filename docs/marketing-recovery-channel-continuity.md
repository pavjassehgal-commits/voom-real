# Marketing recovery: channel continuity

Rules implemented after independent acceptance of `0525ba8`. Code:
`lib/voom/workflow/channel-defaults.ts`, `channel-readiness.ts`,
`channel-planner.ts`, `rolling-plan.ts`. Tests:
`tests/marketing-channel-continuity.test.mjs` (real workflow, real SQL).

1. **New automated drafts** go only to channels the customer has not opted out
   of and that are connected and usable now.
2. **Existing drafts** leave a plan only through an explicit opt-out (deselecting
   a channel is recorded as one by migration 0111), a rejection, or the existing
   one-post-per-date rule. A disconnected, expired or unconfigured channel never
   detaches, deletes or duplicates a draft. While it is unusable its drafts keep
   their dates and start no media, approval card or scheduling. After
   reconnection the same drafts continue and only open dates are filled.
3. **First week.** During setup (`businesses.onboarding_completed = false`) the
   customer's own build request may draft for chosen channels before any account
   is connected. It is `planning_only`: no media, credits, approval or queue rows.
   Eligibility is read from the saved business row, never from the request.
   Scheduled runs, the coordinator, recovery workers, full-stage runs and paused
   accounts do not get it, and it ends when setup is completed.
4. **TikTok** is plannable through the native connection or through PostOnce when
   the account is connected and the business holds an active release. This is
   planning eligibility only: release, consent, plan limits, stops and every send
   gate are unchanged. An unreadable connection pauses planning.
5. With channels chosen but none connected, Plan says so
   (`no_connected_social_channels`) and points to Connections.
