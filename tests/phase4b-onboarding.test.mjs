/**
 * Phase 4B (B2) — premium onboarding: pure validation, source pins, SSR.
 *
 * The live journey is `ThreeScreenOnboarding` (OnboardingWizard and
 * SetupComplete are unreferenced orphans — see PHASE4B_UX_AUDIT.md). These
 * checks pin what B2 changed and what it must never break:
 *  - per-field validation with the exact `setupBlocker` wording (rule 5);
 *  - the Save progress button is gone — autosave + recovery replace it (rule 4);
 *  - the autosave chip, resume banner and completion celebration (rules 3/8);
 *  - the pinned handoff literal `window.location.assign('/app/plan')`;
 *  - no black/graphite action buttons in the journey (rule 7);
 *  - motion + reduced-motion styles for the step transition (rules 1/8).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const setup = await importApp('lib/voom/setup.ts');
const threeScreenSource = readFileSync(new URL('../components/voom/onboarding/ThreeScreenOnboarding.tsx', import.meta.url), 'utf8');
const celebrationSource = readFileSync(new URL('../components/voom/onboarding/SetupCelebration.tsx', import.meta.url), 'utf8');
const globalsCss = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const { ThreeScreenOnboarding } = await importApp('components/voom/onboarding/ThreeScreenOnboarding.tsx');

const OWNER = '77777777-7777-4777-8777-777777777777';

function draft(overrides = {}) {
  return { ...setup.emptySetupDraft('Alex'), ...overrides };
}

test('setupFieldErrors mirrors setupBlocker message-for-message, field by field', () => {
  // Step 0 with neither a website nor enough words: the blocker's wording is
  // one of the field messages, rendered beside the description textarea.
  const emptyStep0 = draft({ step: 0 });
  const blocker0 = setup.setupBlocker(emptyStep0, 0);
  assert.equal(blocker0, 'Add a website or describe your business in a sentence or two.');
  assert.equal(setup.setupFieldErrors(emptyStep0, 0).description, blocker0);

  // Step 1 failures: every blocker message is a field message, so focusing the
  // first invalid field shows the same words the top-level error would.
  const noName = draft({ step: 1, name: '' });
  assert.equal(setup.setupFieldErrors(noName, 1).name, 'Enter your business name.');
  const shortStory = draft({ step: 1, name: 'Bean & Co.', description: 'Too short' });
  assert.equal(setup.setupFieldErrors(shortStory, 1).description, 'Tell MARA a little more — a sentence or two.');
  const noIndustry = draft({ step: 1, name: 'Bean & Co.', industry: '' });
  assert.equal(setup.setupFieldErrors(noIndustry, 1).industry, 'Pick the kind of business.');
  const noGoal = draft({ step: 1, name: 'Bean & Co.', goal: '' });
  assert.equal(setup.setupFieldErrors(noGoal, 1).goal, 'Choose your main marketing goal.');
  for (const failing of [noName, shortStory, noIndustry, noGoal]) {
    const blocker = setup.setupBlocker(failing, 1);
    assert.ok(blocker, 'expected a blocker for the failing draft');
    assert.ok(Object.values(setup.setupFieldErrors(failing, 1)).includes(blocker),
      `blocker "${blocker}" must be one of the inline field messages`);
  }

  // Step 2: at least one channel, same words as the blocker.
  const noChannels = draft({
    step: 2, name: 'Bean & Co.', description: 'We roast coffee for our local community every morning.',
    industry: 'Restaurant / Café', goal: 'More walk-in customers', channels: [],
  });
  const blocker2 = setup.setupBlocker(noChannels, 2);
  assert.equal(setup.setupFieldErrors(noChannels, 2).channels, blocker2);

  // A complete draft has no field errors and no blocker at any step.
  const complete = draft({
    step: 2, name: 'Bean & Co.', description: 'We roast coffee for our local community every morning.',
    industry: 'Restaurant / Café', goal: 'More walk-in customers', channels: ['Instagram'],
  });
  assert.deepEqual(setup.setupFieldErrors(complete, 2), {});
  assert.equal(setup.setupBlocker(complete, 2), null);
});

test('the live setup journey keeps autosave, inline validation, resume and celebration; no Save progress button', () => {
  // The Save progress button is gone — autosave + the chip replace it (rule 4).
  assert.doesNotMatch(threeScreenSource, />Save progress</, 'Save progress button must be removed');
  assert.doesNotMatch(threeScreenSource, /void persist\(draft\)\}>Save progress/, 'no manual save affordance');
  // Autosave chip: aria-live status in the header (rules 3/5).
  assert.match(threeScreenSource, /aria-live="polite"/, 'autosave chip must be announced');
  assert.match(threeScreenSource, /Saved just now/, 'autosave success copy');
  assert.match(threeScreenSource, /Restoring your setup…/, 'restore copy before hydration');
  // Resume banner for a returning owner (rule 3).
  assert.match(threeScreenSource, /Welcome back/, 'resume banner copy');
  assert.match(threeScreenSource, /setup was restored to where you left off/, 'resume banner explains recovery');
  // Inline validation wiring (rule 5).
  assert.match(threeScreenSource, /setupFieldErrors/, 'per-field validation is used');
  assert.match(threeScreenSource, /role="alert"/, 'field errors are announced');
  assert.ok((threeScreenSource.match(/aria-invalid=\{invalid\(/g) ?? []).length >= 5, 'every validated control gets aria-invalid');
  // Step transition + completion moment (rules 1/8).
  assert.match(threeScreenSource, /voom-step-enter/, 'keyed step transition wrapper');
  assert.match(threeScreenSource, /SetupCelebration/, 'celebration mounts on completion');
  assert.match(threeScreenSource, /window\.location\.assign\('\/app\/plan'\)/, 'owner-scoped handoff literal stays');
  assert.match(threeScreenSource, /window\.setTimeout\(\(\) => window\.location\.assign\('\/app\/plan'\), 2600\)/, 'redirect follows the celebration');
  // No black/graphite CTAs in the journey (rule 7) — the purple create button
  // is the brand primary; nothing may fall back to a black fill.
  assert.doesNotMatch(threeScreenSource, /bg-black/, 'no black fills in onboarding');
  assert.doesNotMatch(threeScreenSource, /@\/ui\/primitives/, 'graphite Btn must not be imported here');
  // Existing label pins stay (first-week buttons, handoff notice).
  for (const label of ['Let MARA read it', 'Looks right', 'Build my first week', 'Anything to feature this week?']) {
    assert.ok(threeScreenSource.includes(label), `missing label ${label}`);
  }
});

test('the celebration is presentational, VOOM-branded and sound-optional', () => {
  assert.match(celebrationSource, /successChime/, 'optional confirmation chime (B0 preference, default off)');
  assert.match(celebrationSource, /SuccessCheck/, 'animated check from the B0 feedback system');
  assert.match(celebrationSource, /haptic\('success'/, 'respects the haptics preference');
  assert.match(celebrationSource, /Open my Plan/, 'one clear next action');
  assert.match(celebrationSource, /Your first week is ready/, 'completion headline');
  assert.match(celebrationSource, /Nothing is approved, scheduled or published yet/, 'never overclaims publication');
  assert.doesNotMatch(celebrationSource, /location\.assign|useRouter|router\./, 'the celebration never navigates on its own');
  assert.match(celebrationSource, /voom-celebrate/, 'entrance animation class');
});

test('step and celebration motion are defined with reduced-motion and in-app toggle fallbacks', () => {
  assert.match(globalsCss, /@keyframes voom-step-enter/, 'step transition keyframes');
  assert.match(globalsCss, /\.voom-step-enter \{ animation: voom-step-enter/, 'step transition applied');
  assert.match(globalsCss, /@keyframes voom-celebrate-in/, 'celebration keyframes');
  assert.match(globalsCss, /\.voom-celebrate \{ animation: voom-celebrate-in/, 'celebration applied');
  const motionBlock = globalsCss.slice(globalsCss.indexOf('.voom-step-enter { animation'));
  assert.match(motionBlock, /prefers-reduced-motion: reduce[\s\S]*?\.voom-step-enter, \.voom-celebrate \{ animation: none; \}/, 'OS reduced motion disables both');
  assert.match(motionBlock, /html\[data-motion="reduce"\][\s\S]*?\.voom-step-enter,\s*html\[data-motion="reduce"\] \.voom-celebrate \{ animation: none; \}/, 'the in-app Motion toggle disables both');
});

test('SSR renders the three-step journey without pre-shown validation errors', () => {
  const markup = renderToStaticMarkup(react.createElement(ThreeScreenOnboarding, {
    ownerId: OWNER, completed: false, initial: draft({ step: 0 }),
  }));
  assert.match(markup, /Step 1 of 3/);
  assert.match(markup, /Restoring your setup…/, 'chip explains the pre-hydration state');
  assert.match(markup, /Save your progress automatically|Answers save automatically|Restoring your setup…/, 'autosave affordance visible');
  assert.doesNotMatch(markup, />Save progress</, 'no manual save button in the markup');
  assert.doesNotMatch(markup, /role="alert"/, 'no field errors before the owner touches anything');
  assert.doesNotMatch(markup, /Welcome back/, 'no resume banner on a fresh visit');

  const step2 = renderToStaticMarkup(react.createElement(ThreeScreenOnboarding, {
    ownerId: OWNER, completed: false, initial: draft({ step: 2, channels: ['Instagram'] }),
  }));
  assert.match(step2, /Build my first week/);
  assert.doesNotMatch(step2, /aria-invalid="true"/, 'valid fields carry no invalid state');
});
