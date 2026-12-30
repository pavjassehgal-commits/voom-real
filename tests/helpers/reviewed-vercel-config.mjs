/**
 * The reviewed deployment configuration, in one place for the whole suite.
 *
 * vercel.json holds only these two things: the scheduled jobs Production runs,
 * and the branches that must never auto-build (a Preview shares Production
 * credentials). A new job, a changed schedule, a removed opt-out or any other
 * setting fails every test that calls assertReviewedVercelConfig(). Adding a
 * line here is the deliberate act of reviewing that change.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export const REVIEWED_CRONS = [
  { path: "/api/cron/weekly-plans", schedule: "0 3 * * *" },
  { path: "/api/cron/plan-resumption", schedule: "*/5 * * * *" },
  { path: "/api/cron/trend-collection", schedule: "0 4 * * *" },
  { path: "/api/cron/linkedin-publish", schedule: "*/5 * * * *" },
  { path: "/api/cron/account-storage", schedule: "17 * * * *" },
  { path: "/api/cron/creative-studio", schedule: "*/5 * * * *" },
];

export const REVIEWED_BRANCH_OPT_OUTS = [
  "codex/marketing-recovery-corrective",
  "codex/tiktok-icon-consistency",
  "codex/transactional-customer-email",
  "codex/linkedin-production-release",
  "codex/linkedin-marketing-plan",
  "codex/marketing-plan-action-handoff",
  "codex/native-plan-video-generation",
  "codex/youtube-owner-refresh-diagnostic",
  "codex/youtube-canonical-oauth",
  "codex/youtube-native-mp4-upload",
  "codex/youtube-resumable-uploads",
  "fix/instagram-token-renewal",
  "codex/scheduled-worker-config-drift",
  "fix/mara-automation-launch",
  "fix/automation-mode-normalization",
  "codex/mara-launch-readiness",
  "merge-main-2026-10-31",
  "codex/combined-auth-release",
  "codex/customer-launch-polish-v2",
  "docs/privacy-tiktok-interim",
  "fix/login-unconfirmed-email",
  "security/auth-hardening",
  "security/notification-templates",
  "fix/instagram-callbacks-narrow",
  "feature/track-a-make-one-post",
  "feature/track-a8b-unified-library",
  "feature/track-a3-teach-mara",
  "feature/track-a-calendar-links",
  "feature/postonce-tiktok-adapter",
  "feature/postonce-prod-integration",
  "integration/postonce-publishing-off",
  "feature/postonce-pilot-safeguards",
  "release/postonce-customer-activation",
  "development/phase-4-customer-experience",
  "arena/62570ccf-voom-real",
  "release/studio-pilot",
  "feature/studio-integration",
];

export function assertReviewedVercelConfig() {
  const config = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(config, {
    git: { deploymentEnabled: Object.fromEntries(REVIEWED_BRANCH_OPT_OUTS.map((branch) => [branch, false])) },
    crons: REVIEWED_CRONS,
    // Beside the database, which is in Mumbai (ap-south-1).
    regions: ["bom1"],
  }, "vercel.json holds exactly the reviewed schedules, region and branch opt-outs, and nothing else");
  return config;
}
