import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const game = read("components/voom/game/VOOMFlight.tsx");
const panel = read("components/voom/modals/GenerationPanel.tsx");
const sound = read("lib/voom/sound.ts");

// ── the game is optional, honest and side-effect free ────────────────────────
test("VOOM Flight never talks to the network or the generation job", () => {
  // Comments may describe what the game does NOT do; the code must not do it.
  const code = game
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/cancelAnimationFrame/g, "");
  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|EventSource|WebSocket/);
  assert.doesNotMatch(code, /api\/|supabase|localStorage|sessionStorage/);
  assert.doesNotMatch(code, /method:\s*"POST"/);
  // It cannot cancel, pause or restart a generation — no job verbs at all.
  assert.doesNotMatch(code, /cancel|abort|pause|retry/i);
});

test("VOOM Flight shows no invented progress, percentages or ETAs", () => {
  assert.doesNotMatch(game, /\b\d{1,3}%/);
  assert.doesNotMatch(game, /\b\d+\s*(second|minute|min|sec)s?\b/i);
  assert.match(game, /statusLine/, "the honest status line is passed in, not computed");
  assert.match(game, /MARA is still working\. The real result appears when it is ready\./);
});

test("VOOM Flight is opt-in, minimizable and follows the real job phase", () => {
  assert.match(panel, /Play VOOM Flight while MARA works/);
  assert.match(panel, /\{jobInFlight && !flightOpen \?/, "the launcher exists only while the job is in flight");
  assert.match(panel, /\{flightOpen && jobInFlight \?/, "the game unmounts the moment the job settles");
  assert.match(panel, /if \(jobInFlight !== flightWasInFlight\)/, "the close is adjusted during render");
  assert.match(panel, /if \(!jobInFlight\) setFlightOpen\(false\)/, "auto-close reveals the real result");
  assert.match(panel, /generation\.phase !== "ready" && generation\.phase !== "failed" && generation\.phase !== "cancelled"/, "every real phase except terminal counts as in flight");
  assert.match(panel, /onMinimize=\{\(\) => setFlightOpen\(false\)\}/, "minimize is a plain UI state change");
  // The status line restates real phases only.
  assert.match(panel, /MARA is preparing your video/);
  assert.match(panel, /MARA is rendering your video/);
  assert.match(panel, /Voom is checking the finished video/);
});

// ── preferences ──────────────────────────────────────────────────────────────
test("the flight respects reduced motion and the sound preference", () => {
  assert.match(game, /prefers-reduced-motion/);
  assert.match(game, /prefersReducedMotion\(\)/);
  // Decorative motion freezes under reduce; gameplay itself never auto-starts.
  assert.match(game, /reducedRef\.current \? 0 :/, "spark spin is decorative");
  assert.match(game, /reducedRef\.current \|\| s\.over \? 0 :/, "banking is decorative");
  assert.match(sound, /export function sparkChime/);
  assert.match(sound, /if \(typeof window === "undefined" || !soundEnabled\(\)\) return;/, "blip is opt-in like the chime");
  assert.doesNotMatch(game, /auto.?start|autoplay|setTimeout\(.*restart/i, "the game never launches itself");
});

// ── scoring stays local ──────────────────────────────────────────────────────
test("the score lives only in component state", () => {
  assert.match(game, /const \[score, setScore\] = useState\(0\)/);
  assert.match(game, /const \[best, setBest\] = useState\(0\)/);
  const code = game.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /fetch|indexedDB|localStorage|cookie/i);
  assert.match(game, /local to this visit/);
});

test("keyboard, pointer and touch all steer the aircraft", () => {
  assert.match(game, /ArrowUp/);
  assert.match(game, /ArrowDown/);
  assert.match(game, /onPointerMove/);
  assert.match(game, /onPointerDown/);
  assert.match(game, /touch-none/, "touch drag does not scroll the page");
});
