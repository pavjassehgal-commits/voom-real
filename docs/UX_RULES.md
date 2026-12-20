# Voom UX Rules

Permanent rules for every coding agent working on this repository. They come from the
Phase 4B customer-experience audit (`PHASE4B_UX_AUDIT.md`, December 2026). Read this
file before building or restyling any screen. When a rule changes, change it here in
the same commit. `AGENTS.md` points here.

Scope: presentation layer only. These rules never override authentication, tenant
isolation, credit accounting, publishing/approval safety, media providers, or
`lib/postonce` decision logic.

## 1. One primary action per view

Every screen has at most one primary button, styled `BTN.primary` (purple
`voom-create-btn` gradient, `components/voom/redesign/ui.tsx`). Secondary actions use
`BTN.quiet` / `BTN.outline`; destructive actions use `danger`. If two things on a
screen look primary, the screen is wrong.

## 2. No black/graphite CTAs

`bg-text` fills are for selected states and media wells only — never for an action a
customer must find. The legacy `Btn` in `components/voom/ui/primitives.tsx` keeps its
graphite `primary` only until its remaining call sites migrate to `BTN`.

## 3. Never expose infrastructure names

Provider plumbing (PostOnce, direct TikTok app names, internal job ids, queue states)
must not appear in customer-facing copy. Customers see one flow: "Connect TikTok",
"Publishing to TikTok". Exceptions: `app/privacy`, `app/terms`, and required
consent/disclosure text (keep those verbatim).

## 4. Actions follow state

Buttons are derived from the content state (draft → approved → scheduled →
publishing → published). Never render an action the current state cannot honour, and
never offer both "Save" and "Approve" as equals for content that autosaves. The pure
mapping lives in `lib/voom/editor/state-view.ts`; the visual ladder is
`components/voom/editor/EditorState.tsx`.

## 5. Autosave by default; explicit Save only for versioned objects

Forms that persist on edit (onboarding, drafts) get an autosave indicator — never a
"Save progress" button. Brand-Kit-style versioned sections keep explicit Save, and
the label names the outcome ("Saved · v4"), never a bare "Save".

## 6. Sticky primary actions

Any scroll container taller than the viewport pins its action bar. `ModalFoot` in
`components/voom/ui/Modal.tsx` is sticky for every dialog; page-level footers use the
`StepFooter` pattern (`components/voom/create/CreatePreview.tsx`).

## 7. Every async interaction shows three states

Pending: the control is disabled and shows a present-continuous label
("Saving…", "Approving…", "Scheduling…"). Success: one sentence in a `role="status"`
region saying what changed. Failure: `role="alert"` with the reason and a retry path;
nothing is ever silently lost. Buttons must be disabled while their request is in
flight (double-submit guard) in addition to any in-flight ref.

## 8. Milestones celebrate once

Scheduled, Approved, Published, Setup-complete and plan-built get the success
moment: animated checkmark (`components/voom/feedback/SuccessCheck.tsx`, motion-safe),
a `role="status"` message, a success haptic, and the confirmation chime
(`lib/voom/sound.ts`) only when the customer has enabled it in Settings → Appearance.
No confetti on routine saves.

## 9. Validation sits where the problem is

Errors render beside the affected input (the `error` prop on `Field`,
`components/voom/ui/primitives.tsx`), the first invalid control receives focus, and a
blocking reason also appears in the next-step line. Never fail a click silently.

## 10. One glossary

UI copy uses: Home, Plan, Create, Library, Results, Brand, Channels, Settings.
"Marketing Plan" and "Performance" are existing page headlines only. State words are
exactly: draft, approved, scheduled, publishing, published, needs attention,
reconnect. `StatusChip` is the only status renderer. Legacy routes stay
redirect-only; never add synonyms.

## 11. Long tasks never trap the customer

Anything longer than ~5 s runs in the background with a visible shell indicator;
modals may show detail but must stay closable. Never block navigation behind a
generation or upload.

## 12. Mobile floor

44 px touch targets (`min-h-11`), tables wrapped in `overflow-x-auto` with a
`min-w`, primary actions full-width under 640 px, no hover-only affordances, and no
horizontal page overflow at 375 px.

## 13. Accessibility floor

Focus ring on every interactive primitive (the global `:focus-visible` rule in
`app/globals.css` — outline follows the control's own shape; do not set a fixed
`border-radius` on it). Escape closes dialogs unless unsaved changes require a
confirm (content editors opt out via `escapeToClose={false}`). Labelled progressbars,
`aria-live`/`role="status"` for autosave and job updates, and `prefers-reduced-motion`
(and Settings → Motion) disable all non-essential animation.

## 14. Copy is pinned by tests

When a test pins an exact string, update the assertion deliberately in the same
change. Never weaken or delete a test to go green; distinguish stale assertions from
genuine defects and say so in the report.

## 15. Coordinate before touching shared surfaces

Gurnoor owns Track B (Creative Director / media-engine). Do not modify or duplicate
`lib/creative*`, `api/creative`, or media-engine surfaces from UX work. Feedback
chrome that wraps generation (chips, panels, the optional mini-game) is coordinated
first.

## 16. Interaction stability is part of the interface

Every modal, drawer and confirmation uses `lib/voom/dialog-boundary.tsx` (or its
`DialogBoundary` component): one topmost focus trap, a labelled modal surface,
inert/hidden background siblings, Escape/backdrop behavior that respects unsaved
work and in-flight operations, nested reference-counted page locking, and focus plus
scroll-position restoration. A nested editor must not release its parent's lock or
restore focus behind it. Long surfaces keep one deliberate, touch-scrollable content
region; sticky headers/actions stay inside that region, and nested controls only get
independent scrolling when the interaction requires it.

Use the visual viewport for constrained overlays when the on-screen keyboard changes
the available height. Keep safe-area padding on fixed/sticky actions and reachable
44 px touch targets. Preserve native momentum/touch scrolling, text selection,
pinch-to-zoom and focus scrolling; do not add scroll delays, global `touch-action`
restrictions, or decorative movement as a workaround. Use `min-width: 0` and
shrinkable grid tracks for mobile content, and test actual rendered scroll widths—not
just the outer page width.

Before changing a loading transition, reproduce it with delayed, realistic data and
measure which element moves. Reserve stable space or keep the authoritative initial
period when that is the cause; do not mask an unconfirmed shift with a redesign.
Profile before optimizing. Browser/device emulation is useful regression evidence,
not a substitute for real iPhone Safari, keyboard, safe-area or assistive-technology
checks; report the two kinds of evidence separately.
