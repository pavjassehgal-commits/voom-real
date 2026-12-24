import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const ig = await importApp("lib/instagram/publishing.ts"), tt = await importApp("lib/tiktok/publishing.ts"), yt = await importApp("lib/youtube/publishing.ts");
const CHANNELS = [["Instagram", ig.PUBLISH_FAILURES, ig.resolveFailure, ig.MAX_PUBLISH_ATTEMPTS], ["TikTok", tt.TIKTOK_PUBLISH_FAILURES, tt.resolveTikTokFailure, tt.MAX_TIKTOK_PUBLISH_ATTEMPTS], ["YouTube", yt.YOUTUBE_PUBLISH_FAILURES, yt.resolveYouTubeFailure, yt.MAX_YOUTUBE_PUBLISH_ATTEMPTS]];

test("a post that has used its last try never says it will be retried", () => {
  for (const [channel, failures, resolve, max] of CHANNELS) {
    const retryable = Object.keys(failures).filter((key) => failures[key].retryable && !failures[key].quotaHold);
    assert.ok(retryable.length >= 4, channel);
    for (const key of retryable) {
      const last = resolve(key, max), before = resolve(key, max - 1);
      assert.equal(last.status, "failed"); assert.equal(last.retryable, false); assert.equal(last.code, failures[key].code);
      assert.doesNotMatch(last.message, /will retry|resumes/i, `${channel} ${key}`);
      assert.match(last.message, new RegExp(`tried ${max} times and has stopped`), `${channel} ${key}`);
      assert.doesNotMatch(last.message, /nothing was published|not published/i, "unproven, so not claimed");
      assert.ok(last.message.startsWith(failures[key].message.split(". ")[0].slice(0, 25)), "it still says what went wrong");
      assert.equal(before.message, failures[key].message, "an earlier try keeps its true promise"); assert.equal(before.retryable, true);
    }
  }
});

test("YouTube's daily limit still waits for the reset, whatever the count", () => {
  const held = yt.resolveYouTubeFailure("quota_exceeded", 99);
  assert.equal(held.status, "scheduled"); assert.match(held.message, /will retry after the quota resets/);
});

test("failures that were always final keep their own words", () => {
  for (const [, failures, resolve, max] of CHANNELS) for (const key of Object.keys(failures)) if (!failures[key].retryable) assert.deepEqual(resolve(key, max), { ...failures[key] });
});

test("TikTok's own pause wording is dropped once the tries run out", async () => {
  const { readFile } = await import("node:fs/promises");
  const flow = await readFile(new URL("../lib/tiktok/publish-flow.ts", import.meta.url), "utf8");
  assert.match(flow, /message: !resolved\.retryable && TIKTOK_PUBLISH_FAILURES\[key as TikTokFailureKey\]\?\.retryable \? resolved\.message : message/);
});
