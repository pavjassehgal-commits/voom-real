# Wave 2.3 — Unified editor (slices 1 and 2)

Baseline: `a9e1e10` (Production and `origin/main` on 2026-12-05). Branch
`feature/wave-2-3-unified-editor`, local only. No migration, no hosted change.

Blueprint (`3-final-plan.html`, Track A Step 3): "One editor for every channel,
with room for the change box and version strip. Done when: there is one place to
approve and one editor." Editor rules: close means close; approve saves first;
every version is kept; the change box sends "this post, this sentence" to the
engine (Meeting point 2).

## Done in this slice

| Area | What changed |
|---|---|
| Channel contract | `lib/voom/editor/channel-rules.ts`: one browser-safe rule table per kind (caption limit, schedule-in-editor, approval path, picture versions). Unknown kinds fail closed. |
| Approve saves first | Instagram: dirty editor shows **Save and approve**; the click saves against the version the owner opened (stale → 409, nothing approved), then approves exactly the version the save produced. A schedule-only change of an approved post keeps the approval and is not re-approved. YouTube uses the same wording; its save+decision is already one version-checked request. TikTok keeps its per-post confirmation sheet. |
| Unsaved-state bug fix | Changing **Format** or **Source**, or a finished **video job** reloading the post, overwrote unsaved title, caption, CTA, hashtags, brief and schedule. Now only Save/Approve responses refresh typed fields. |
| Version strip | `GET /api/posts/[id]/versions` (owner-scoped, bounded, read-only, signed previews, no paths/prompts/costs). `VersionStrip` shows v1…vN with "in use"; tapping an older one previews it only. Instagram Posts only. |
| Change box boundary | `lib/voom/editor/change-request.ts` defines `ChangeRequest`, `ChangeRequestResult`, `ChangeRequestPort`, `UNAVAILABLE_CHANGE_PORT`, validation (saved version only, never while dirty, 500-char sentence, fixed free layer ops). `ChangeBox` renders only when a port is available, so customers see no change today. `PostEditorModal` accepts an optional `changePort`. |

## Behaviour change to sign off

Wave 0 accepted "Instagram approval refuses unsaved caption". The blueprint says
"Approve saves first". Slice 1 follows the blueprint with an explicit, version-checked
"Save and approve". Tests that pinned the old rule were rewritten to the new contract
(`wave0-editor-acceptance`, `calendar-request-state`, `mara-security`). Revert point:
`approveReviewedPost` in `PostEditorModal.tsx`.

## Done in slice 2 (minimum shippable editor)

| Area | What changed |
|---|---|
| Go back to a version | `PATCH /api/posts/[id]` `{action:"restore_version", versionId, contentVersion}` → `restorePictureVersion()` (`lib/post/versions.ts`). Owner-scoped reads; exact content-version check (stale → 409, nothing written); refused while Instagram is publishing/published or a container exists; only a completed PNG/JPEG/WebP generation of this owner and draft with bytes; re-points `post_draft_assets` (same 0021-legal row MARA ingestion writes), runs the calendar/queue sync and requires a newer content version, else fails closed (503). The 0059 media trigger withdraws approval and unclaimed jobs, so a restored post is reviewed again. No provider call, no credit, nothing deleted. |
| Preview vs restore | `VersionStrip`: tapping a version only previews ("Previewing vN… nothing has changed"); a separate "Use vN for this post" button restores and states the approval consequence and "No credits are used". Typed text survives a restore; a refusal re-reads the saved post and shows the reason. |
| One editor entry point | `components/voom/editor/UnifiedEditor.tsx` + `editorSurfaceFrom()` (kind → editor flag → channel). Studio, Calendar, Content library/details, Create, Create content, Approvals and Plan all open it. Unknown drafts show "Can't edit this here" instead of a guessed editor. Fixes Approvals opening LinkedIn drafts in the Instagram editor. |
| LinkedIn in the shared editor | `LinkedInEditorModal.tsx`: same frame (title/status, text, When, Close/Save/Approve). Uses the existing version-checked LinkedIn routes and RPCs unchanged; approval covers the exact saved text with an explicit consent tick; claimed/submitting/published/uncertain are locked; connecting stays on the LinkedIn page. Kind renamed in the rules table to `linkedin_text` (text only). |
| Plan "Change picture" | `change_picture` action (picture posts with media, review stages only, outline, never primary) opens `UnifiedEditor kind="instagram_post"` and refreshes the plan on change. Opening it changes and spends nothing. |
| Change box | Still switched off (`UNAVAILABLE_CHANGE_PORT`). No `lib/creative/**` import. |

## Deferred (safe after launch)

1. Change box engine (Track B, `ChangeRequestPort`).
2. LinkedIn picture shapes — depends on LinkedIn image publishing.
3. Shared header/footer polish and "When" wording alignment across channels.
4. Removing an orphaned *upload* object after a restore (kept deliberately; storage GC follow-up).

## Manual staging acceptance (shared staging `qcdpegwjofrqnfudyrqq`, test owner only)

Preconditions: branch deployed to a protected Preview pointed at **staging** (not the generic Preview env); Instagram/TikTok/YouTube publishing not dispatched; TikTok B1/B2 still revoked. Use a test owner whose Instagram post has ≥2 completed MARA pictures.

1. **Save and approve (Instagram)**: edit caption → button reads "Save and approve" → click → one save then approval of the returned version; reopen shows the new caption, Approved. In a second tab change the post first → the first tab's "Save and approve" gets 409 and nothing is approved.
2. **Owner reschedule**: on an approved scheduled post change only the time → approval kept, queue time updated, no second job.
3. **Preview vs restore**: tap v1 → preview only, "nothing has changed", no network write (DevTools). Tap "Use v1 for this post" on an approved post → message says approval withdrawn; post shows Draft/needs approval; queue job cancelled; calendar mirror removed; credits balance unchanged.
4. **Restore refusals**: restore from a stale tab → "changed since you opened it", nothing changed. A post in publishing/published → refused.
5. **Unsaved text**: type a caption, then restore a version / change format → typed caption still present.
6. **Entry points**: open the editor from Plan, Approvals, Calendar, Library, content details, Studio and Create for Instagram, TikTok, YouTube and LinkedIn drafts → each opens the right editor; LinkedIn drafts from Approvals open the LinkedIn editor (not Instagram).
7. **LinkedIn**: edit text → Approve disabled with "Save your text first"; Save → tick consent → "Approve and schedule" with a future time → queue row scheduled; no LinkedIn call until the worker (do not let it run on staging if dispatch is not isolated).
8. **TikTok / YouTube**: TikTok still requires its post sheet; YouTube "Save and approve" is one version-checked request.
9. **Plan "Change picture"**: visible only on picture posts awaiting review; opening + closing changes nothing; restoring there refreshes the Plan card.
10. **Tenant isolation**: as a second test owner, `PATCH /api/posts/<owner A draft>` with `restore_version` → 404, nothing changed.
11. **Change box**: not visible anywhere.

## Creative Director (Track B) hand-off

Track B implements a `ChangeRequestPort` (server route + client adapter) and the
account switch (Meeting point 3). Track A never imports `lib/creative/**`. Prices
come from the server; the credit ledger enforces them. A returned version must be
written through the version-checked draft path so approval is withdrawn.
