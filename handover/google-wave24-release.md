# Google release on accepted Wave 2.4 — 5 December 2026

Supersedes candidate 9f8cf70d6c4d7a8161bfb1efdb1e9c98a6f0941d: DO NOT DEPLOY that stale candidate or follow its Wave-2-excluding instructions.

Baseline is owner-recorded accepted Production 0d3a54ca605843fd77791e276fa390ff5ad0f105. It resolves in the independent root repository, whose feature/track-a-home-attention branch is clean at this commit. The security checkout uses another Git object database; its missing object was a repository-visibility problem, not evidence that Wave 2.4 did not exist. The branch was imported locally without touching the root checkout. No old-deployment source export or reverse engineering.

The baseline includes Wave 0/1, Wave 2.1 starter/Billing, Wave 2.2 YouTube visibility, Wave 2.3 unified editor/LinkedIn scheduling, Plan weekly-range correction and Wave 2.4 Home attention. Every application file, package, config, test and all 77 original migrations remain byte-identical. Nine Google application files already match tested security commit f57f561fcf83121ba7004c91c94e2ff26d354a22, so no runtime application change is needed. Exact existing controlled-admission SQL, installed 0091 record and accepted evidence are added; earlier recovery/enrollment candidates are excluded.

0091 is already installed per accepted receipt and must NOT be reapplied. Its added repository copy is a record only. Controlled wrapper remains exact tested UNNUMBERED proposed SQL, uninstalled and disarmed. No database operation, provider/gate/account/YouTube configuration change, deployment or promotion is performed here. Reuse 17 hosted and 41 local passes. Focused integration is source/ancestry/migration/hash comparison, not a repeated security suite. See docs/evidence/google-wave24-integration-20261205.json.

## Protected deployment prerequisites

Before running the deployment action, use the existing authenticated Vercel session to confirm voom-real protection covers unpromoted Production deployment URLs (Preview-only coverage is insufficient). Record and retain the currently serving Ready rollback deployment. Prior recorded reference is dpl_C4AjnFV6be7dJmLhyyGREJghkobh; do not assume this remains current without readback and do not reconstruct its source. If protection or rollback retention cannot be confirmed, stop without uploading or changing project settings.

The command below deploys a fresh exact git archive with immutable source metadata, Production environment and NO domain promotion. It forces Google OFF at build and runtime and does not alter existing project variables or YouTube configuration. No .env files, uncommitted files or local builds enter the archive. Run only after the prerequisites above are satisfied, from this candidate worktree on a host with Vercel API connectivity.

```sh
candidate_sha=$(git rev-parse HEAD)
git merge-base --is-ancestor 0d3a54ca605843fd77791e276fa390ff5ad0f105 "$candidate_sha" || exit 1
test -z "$(git status --porcelain)" || exit 1
release_export=$(mktemp -d /tmp/voom-google-wave24.XXXXXX) || exit 1
git archive "$candidate_sha" | tar -x -C "$release_export" || exit 1
node /Users/pavjassingh/.npm/_npx/67eb4586ca667318/node_modules/vercel/dist/vc.js deploy "$release_export" --project prj_byJR2n9pihh5MjJClI4LCcismLtE --scope team_hmdP3CVyiO6E5v7oa3t3IeDg --prod --skip-domain --env VOOM_GOOGLE_AUTH_ENABLED=false --build-env VOOM_GOOGLE_AUTH_ENABLED=false --meta gitCommitSha="$candidate_sha" --meta acceptedApplicationBaseline=0d3a54ca605843fd77791e276fa390ff5ad0f105 --meta googleSecurityCommit=f57f561fcf83121ba7004c91c94e2ff26d354a22 --yes --json
```

Read back deployment ID, Ready state, exact gitCommitSha, protection and unchanged serving alias. No promote/alias command is authorized. DNS was unavailable in the previous preparation; do not claim deployment success or invent an ID.

## Later activation — not authorized or executed here

Preparation app flag is false; Supabase Google stays disabled, oauth_open=false, wrapper uninstalled. The eventual one-identity callback requires separately authorized disarmed wrapper installation (coordinated free migration number, never reapply 0091), hook readback, target-absence check and atomic ten-minute arming. Only then use a separately authorized pinned flag-on deployment and Google provider activation on the intended same origin. General admission remains false. Required Production origins: https://voom.today and https://spqkkbznzxxkdtexyqzh.supabase.co; allow https://voom.today/auth/callback; Google client callback https://spqkkbznzxxkdtexyqzh.supabase.co/auth/v1/callback. Reuse the unchanged detailed policy/rollback procedure in handover/google-controlled-admission.md, but its historical old-source investigation requirement is superseded. Close the test window and disable Google after observation.
