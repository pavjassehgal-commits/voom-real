# Running the complete test suite

The suite uses only local stand-ins and throwaway databases. It needs no secrets, and never contacts Production or staging.

## What you need

- **Node 24** and `npm ci`. The baseline used v24.19.0.
- **Google Chrome** in its usual macOS location, `/Applications/Google Chrome.app`. The browser tests drive it with a temporary profile.
- **PostgreSQL 17**, for the 17 tests that must run on a real server. Install it once, outside the repository:

```bash
mkdir -p ~/voom-pg17 && cd ~/voom-pg17 && npm init -y && npm install embedded-postgres@17.6.0-beta.15 pg@8.13.1
```

- **Full Git history.** Some tests compare files with earlier commits, so a shallow clone or an exported folder will fail.

## Run it

```bash
VOOM_PG17_PREFIX=~/voom-pg17 npm run test:all
```

This runs every file, six at a time, and fails if any test fails **or is skipped**. A file that runs longer than 10 minutes is stopped and reported as a failure. Use `VOOM_TEST_LANES=3` on a slower machine. To run matching files only, add part of a name: `npm run test:all -- calendar onboarding`.

`npm test` still works without PostgreSQL, but skips those 17 tests.

## Baseline

24 December 2026: 4,120 tests, 4,120 passed, 0 skipped. The number grows as tests are added; failures and skips should stay at 0.

## When an exact-list test fails

Some tests hold an exact, reviewed list, so an unreviewed change cannot slip through:

| List | File |
|---|---|
| Migrations and their checksums | `tests/helpers/reviewed-migrations.mjs` |
| Schedules, hosting region and branch settings | `tests/helpers/reviewed-vercel-config.mjs` |
| Publishing, billing and email files | `tests/wave0-boundaries.test.mjs` |

Review the change first. Then add its entry in the same commit as the change. Never loosen the check itself.
