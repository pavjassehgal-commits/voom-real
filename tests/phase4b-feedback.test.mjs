/**
 * Phase 4B (B3) — premium loading and feedback: kit pins, honest copy, SSR.
 *
 * One reusable waiting experience (`components/voom/feedback/Waiting.tsx`)
 * across MARA image/copy/video/plan generation, uploads, page loading and
 * save/approve/schedule — with the hard rule from the brief: genuine progress
 * information only, NEVER invented percentages or completion times.
 *
 * Also pins that every applied surface keeps its honest static facts, that
 * reduced motion (and the in-app toggle) parks all waiting animation, and
 * that the kit announces politely without re-reading the rotation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const waiting = await importApp('components/voom/feedback/Waiting.tsx');
const { WAITING_MESSAGE_SETS, WaitingMessage, Skeleton, BusyVeil } = waiting;

const globalsCss = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const postEditorSource = readFileSync(new URL('../components/voom/modals/PostEditorModal.tsx', import.meta.url), 'utf8');
const generationPanelSource = readFileSync(new URL('../components/voom/modals/GenerationPanel.tsx', import.meta.url), 'utf8');
const planSource = readFileSync(new URL('../components/voom/operating/PlanWorkspace.tsx', import.meta.url), 'utf8');
const scheduleSource = readFileSync(new URL('../components/voom/create/CreateSchedule.tsx', import.meta.url), 'utf8');
const brandSource = readFileSync(new URL('../components/voom/brand/BrandAssetsEditor.tsx', import.meta.url), 'utf8');
const skeletonSource = readFileSync(new URL('../components/voom/workspace/WorkspaceSkeleton.tsx', import.meta.url), 'utf8');
const waitingSource = readFileSync(new URL('../components/voom/feedback/Waiting.tsx', import.meta.url), 'utf8');

test('waiting copy is honest: no digits, percentages or completion times anywhere', () => {
  const all = Object.values(WAITING_MESSAGE_SETS).flat();
  assert.ok(all.length >= 12, 'expected a real set of rotating messages');
  for (const message of all) {
    assert.doesNotMatch(message, /[0-9]/, `no numbers (percentages/ETAs) in: ${message}`);
    assert.doesNotMatch(message, /%|seconds?|minutes?|hours?|approx|about \d/i, `no progress/time claims in: ${message}`);
    assert.match(message, /…$|,$/, `messages should be open-ended, not promises: ${message}`);
  }
  // The video panel's phase-driven copy obeys the same rule.
  const phaseLines = [...generationPanelSource.matchAll(/(?:preparing|generating|processing): \[([^\]]+)\]/g)]
    .flatMap((match) => match[1].split(',').map((part) => part.trim().replace(/^["']|["']$/g, '')));
  assert.ok(phaseLines.length >= 9, `expected phase waiting sets in GenerationPanel, found ${phaseLines.length}`);
  for (const line of phaseLines) {
    assert.doesNotMatch(line, /[0-9%]/, `no numbers in phase waiting copy: ${line}`);
  }
});

test('the kit announces once, rotates visually, and never blocks the customer', () => {
  assert.match(waitingSource, /role="status"/, 'waiting messages are announced');
  assert.match(waitingSource, /aria-live="polite"/, 'polite announcements');
  assert.match(waitingSource, /<span className="sr-only">\{announce \?\? list\[0\]\}<\/span>/, 'stable announcement, not the rotation');
  assert.match(waitingSource, /aria-hidden/, 'the rotating text itself is aria-hidden');
  assert.match(waitingSource, /2600/, 'rotation cadence');
  assert.match(waitingSource, /pointer-events-none/, 'the veil never intercepts clicks/scroll');
  assert.match(waitingSource, /aria-busy="true"/, 'veils mark the busy region');
  assert.match(waitingSource, /aria-hidden/, 'skeletons are hidden from assistive tech');
  assert.match(waitingSource, /voom-shimmer/, 'skeletons use the brand shimmer');
  assert.doesNotMatch(waitingSource, /animate-spin|transition-width|width:|style=\{\{[^}]*width/, 'no fake progress bars in the kit');
});

test('waiting motion is parked by OS reduced motion and the in-app Motion toggle', () => {
  assert.match(globalsCss, /@keyframes voom-shimmer-sweep/, 'shimmer keyframes exist');
  assert.match(globalsCss, /@keyframes voom-busy-pulse/, 'busy dot keyframes exist');
  const block = globalsCss.slice(globalsCss.indexOf('.voom-shimmer {'));
  assert.match(block, /prefers-reduced-motion: reduce[\s\S]*?\.voom-shimmer::after, \.voom-busy-dot \{ animation: none; \}/, 'OS reduced motion disables waiting motion');
  assert.match(block, /html\[data-motion="reduce"\][\s\S]*?\.voom-shimmer::after,\s*html\[data-motion="reduce"\] \.voom-busy-dot \{ animation: none; \}/, 'the in-app toggle disables waiting motion');
});

test('every waiting surface is wired: image, copy, video, plan, schedule, uploads, page load, save/approve', () => {
  // Post editor: image veil during MARA, copy line under Caption, save/approve line in the foot.
  assert.match(postEditorSource, /busy === "mara" \? <BusyVeil set="image" \/>/, 'image generation gets the blur veil');
  assert.match(postEditorSource, /busy === "suggest" \? <WaitingMessage set="copy"/, 'caption suggestions get the waiting line');
  assert.match(postEditorSource, /!confirmDelete && \(busy === "save" \|\| busy === "approve"\) \? <WaitingMessage set="save"/, 'save/approve gets the waiting line');
  // Video: phase-driven waiting copy alongside the honest static facts (kept verbatim).
  assert.match(generationPanelSource, /waitingMessages \? <WaitingMessage messages=\{waitingMessages\}/, 'video generation shows the waiting line');
  assert.match(generationPanelSource, /There is no simulated progress/, 'the no-simulated-progress doctrine stays');
  assert.match(generationPanelSource, /this usually takes a few minutes/, 'honest provider-time copy stays');
  assert.match(generationPanelSource, /format, 9:16 frame, length/, 'honest processing copy stays');
  // Plan replenishment.
  assert.match(planSource, /\{busy \? <WaitingMessage set="plan"/, 'plan building shows the waiting line');
  // Save/schedule on the scheduling screen.
  assert.match(scheduleSource, /\{busy !== null \? <WaitingMessage set=\{busy === "save" \? "save" : "schedule"\}/, 'schedule screen shows the waiting line');
  // Uploads: a shimmer row while a brand asset is genuinely in flight.
  assert.match(brandSource, /busyKind === kind \? <Skeleton/, 'in-flight uploads show a skeleton row');
  assert.match(brandSource, /"Uploading…"/, 'the upload button keeps its busy label');
  // Page loading: the route skeleton shimmers instead of a flat pulse.
  assert.match(skeletonSource, /voom-shimmer/, 'workspace skeleton uses the brand shimmer');
  assert.doesNotMatch(skeletonSource, /animate-pulse/, 'flat pulse replaced by the shimmer');
  assert.match(skeletonSource, /aria-busy="true"/, 'route skeleton keeps its status semantics');
  assert.doesNotMatch(skeletonSource, /["']use client["']/, 'skeleton stays server-rendered for the RSC boundary');
  // No invented progress anywhere in the touched surfaces.
  for (const [name, source] of Object.entries({ postEditorSource, generationPanelSource, planSource, scheduleSource })) {
    assert.doesNotMatch(source, /\b\d{1,3}%\b/, `${name} must not show percentages`);
  }
});

test('the waiting kit renders server-side with its first honest message', () => {
  const message = renderToStaticMarkup(react.createElement(WaitingMessage, { set: 'image' }));
  assert.match(message, /role="status"/);
  assert.match(message, /MARA is painting your picture\.\.\.|MARA is painting your picture…/, 'first image message renders');
  assert.match(message, /sr-only/, 'stable announcement present');
  // Only the visible copy matters — Tailwind utility classes carry numbers.
  const visibleText = message.replace(/<[^>]+>/g, '');
  assert.doesNotMatch(visibleText, /[0-9%]/, `no numbers in rendered copy: ${visibleText}`);

  const custom = renderToStaticMarkup(react.createElement(WaitingMessage, {
    messages: ['Starting your video job…', 'Reading your brand and plan…'],
  }));
  assert.match(custom, /Starting your video job/, 'custom phase messages render');

  const veil = renderToStaticMarkup(react.createElement(BusyVeil, { set: 'image' }));
  assert.match(veil, /aria-busy="true"/);
  assert.match(veil, /backdrop-blur/);

  const skeleton = renderToStaticMarkup(react.createElement(Skeleton, { className: 'h-[68px]' }));
  assert.match(skeleton, /voom-shimmer/);
  assert.match(skeleton, /aria-hidden/);
});
