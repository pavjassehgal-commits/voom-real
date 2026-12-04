# Wave 2.3 — Unified editor, slice 1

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

## Not done (next slices)

1. **Go back to a version** — needs a server action that re-points `post_draft_assets`
   at an older generation inside the existing version-checked path (0059 trigger then
   withdraws approval). No migration expected; verify against staging first.
2. **One editor shell** — call sites (Studio, Calendar, Content, Approvals, Create,
   Plan) still choose `PostEditorModal` vs `SocialEditorModal`; route them through
   `editorSurfaceFor()`, and move LinkedIn editing out of `LinkedInWorkspace` into the
   shared frame (keeping its consent step).
3. Shared header/footer frame and the "When" field wording across channels.
4. Plan stage 2 "Change picture" button opening the editor with the change box.
5. LinkedIn picture shapes (blueprint Step 3) — depends on LinkedIn image publishing.

## Creative Director (Track B) hand-off

Track B implements a `ChangeRequestPort` (server route + client adapter) and the
account switch (Meeting point 3). Track A never imports `lib/creative/**`. Prices
come from the server; the credit ledger enforces them. A returned version must be
written through the version-checked draft path so approval is withdrawn.
