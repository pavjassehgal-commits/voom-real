# Wave 1 Slice 2 — navigation simplification

Branch: `feature/wave-1-linkedin-setup`. Starts at Slice 1 `9157c5275842075b55875291dbc3e0772a94b976`;
Production base remains `374fe11230e38855e92c849fc5e469413606652e`.
Source: the complete local `~/Downloads/3-final-plan.html`, section 1 menu and phone mockup.

## Delivered navigation

Six primary links, exactly in this order: **Home, Plan, Create, Library, Results, Brand**.
No Workspace/Automation/Manage/System headings. **Channels** and **Settings** appear below
the workspace card. Existing Plans & billing and the topbar account menu remain available.
Phone tabs follow the five-tab mockup: Home, Plan, Create, Library, Results. Brand and the
utilities are in the existing menu drawer, which now dismisses when a destination is chosen.

| Previous sidebar entry | New location | Existing URL |
| --- | --- | --- |
| Today | Home (`/app/home`) | `/app/today` retained |
| Brand | Brand | `/app/brand` retained |
| Create | Create | `/app/studio` retained; existing create/reels aliases retained |
| Calendar | Library → Calendar | `/app/calendar` retained |
| Content | Library → Content (`/app/library`) | `/app/content` and `/app/content/[id]` retained |
| Performance | Results (`/app/results`) | `/app/performance` retained |
| MARA | Plan → MARA | `/app/mara` retained |
| Marketing Plan | Plan | `/app/plan` retained |
| Approvals | Plan → Approvals | `/app/approvals` retained |
| Automations | Plan → Automations | `/app/automations` retained |
| Channels | Footer Channels | `/app/connections` retained |
| Campaigns | Hidden from primary navigation as the blueprint directs; deferred to later promotion/weekly-note flow | `/app/campaigns` retained for existing bookmarks and search results |
| Contacts | Hidden from primary navigation as the blueprint directs; deferred from the new customer flow | `/app/contacts` retained for existing bookmarks and search results |
| Settings | Footer Settings | `/app/settings` retained |

Instagram, TikTok, YouTube and LinkedIn pages remain reachable through the existing Channels
hub and deep links. Billing stays in the workspace and account menu. No social connection,
account or business controls were removed. Email/YouTube backend capabilities are unchanged;
this navigation slice does not implement a cross-product visibility flag or change those screens.

## Implementation boundaries

New Home/Library/Results route files re-export the existing pages under the same protected
shell, using exactly the same owner-scoped loaders. `/app` now opens Home. Legacy URLs remain
resolvable; no redirects discard their parameters or content IDs. Library tab changes retain
the current URL path, so `/app/library?tab=drafts` does not jump back to `/app/content`.

The sidebar and phone tabs use a common blueprint list. A separate parent-selection helper
maps old and nested paths to their new destination without changing the existing page-ID
helper. Approvals/MARA/Automations select Plan; Calendar/content details select Library;
provider pages select Channels; billing selects Settings. Context links appear on both the
parent and legacy child pages, allowing navigation back without a browser Back dependency.

The Plan badge uses the existing owner-scoped `useWorkflowCounts().attention`, the same
needs-you count as the bell. No count definition, account boundary, approval action, publishing
path, TikTok consent barrier, entitlement rule or database migration changed.

This is navigation consolidation. Library still has existing list/calendar views; Plan still
has its existing tools rather than the later combined two-stage approval workflow. Neither
of those broader redesigns is claimed as complete.

## Validation

- `node --test tests/wave-1-navigation.test.mjs tests/wave-1-navigation-browser.test.mjs tests/voom-2-shell.test.mjs`
  — **49 passed, 0 failed, 1 skipped**.
- Coverage: exact hierarchy and phone tabs, 26 active-path cases, retained route files and
  route mappings, protected-shell reuse, Plan/Library tools, server-rendered sidebar/phone
  links, shared attention badge and drawer-dismissal wiring. Old shell assertions updated
  to the new authorized menu; other shell checks retained.
- `npm run typecheck` — passed.
- Targeted ESLint on changed TS/TSX and test files — passed without warnings.
- `git diff --check` — passed.
- Real-browser test: **not run**. Local loopback listener denied (`EPERM`). No environment
  troubleshooting or elevated execution attempted. The test reports this as an explicit skip.
  It is prepared to check desktop/phone layouts, overflow, contextual links, active selection,
  shared badge and drawer dismissal using locally stubbed reads.

Exact pending browser command, in a Mac terminal that permits loopback:

```sh
cd /Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-1-linkedin-setup && node --test tests/wave-1-navigation-browser.test.mjs
```

Logs: `/tmp/voom-wave1-nav-tests.log`, `/tmp/voom-wave1-nav-typecheck.log`,
`/tmp/voom-wave1-nav-lint.log`. No unrelated browser/database/application suites repeated.

## Next

No product decision blocks this menu. Run the pending browser command before release.
Next implementation slice: resumable three-screen setup, ending on a real first week.
Starter gift size and Free-plan Assisted entitlement must be resolved before changing the
new-account mode or granting credits. No Production/staging writes, push or deployment.
