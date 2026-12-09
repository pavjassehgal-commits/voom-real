// Track A8b timezone follow-up: the Content detail page and the "This month"
// filter use the owner's business timezone (the same source as the Library
// and Calendar). Presentation and filtering only; stored instants are never
// rewritten.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const view = await import('../lib/voom/library-view.ts');
const { filterContent, localMonthStart } = await import('../lib/voom/content-library-core.ts');
const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const iso = (ms) => new Date(ms).toISOString();

// ── Detail-page labels ─────────────────────────────────────────────────────
test('detail times follow the business timezone, not the server zone', () => {
  const at = '2026-12-10T10:30:00.000Z'; // staging "[W23] Version test 1"
  assert.equal(view.libraryDetailWhen(at, 'Asia/Dubai'), 'Thu 10 Dec, 2:30 pm');
  assert.equal(view.libraryDetailWhen(at, 'America/Los_Angeles'), 'Thu 10 Dec, 2:30 am');
  assert.equal(view.libraryDetailWhen(at, 'UTC'), 'Thu 10 Dec, 10:30 am');
  assert.equal(view.libraryDetailWhen(at), 'Thu 10 Dec, 2:30 pm', 'defaults to Voom\'s documented zone');
  assert.equal(view.libraryClockTime(at, 'Asia/Dubai'), '2:30 PM');
  assert.equal(view.libraryClockTime(at, 'America/Los_Angeles'), '2:30 AM');
  assert.equal(view.libraryClockTime(null, 'Asia/Dubai'), '—');
  assert.equal(view.libraryClockTime('nope', 'Asia/Dubai'), '—');
  assert.equal(view.libraryDetailWhen('nope', 'Asia/Dubai'), '—');
});

test('detail labels agree with the Library list label for the same instant', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  for (const tz of ['Asia/Dubai', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'UTC']) {
    for (const at of ['2026-12-10T10:30:00Z', '2026-12-31T20:30:00Z', '2026-03-29T00:30:00Z', '2026-11-01T06:30:00Z']) {
      const list = view.libraryWhenLabel(at, false, tz, now); // e.g. "Thu 10 Dec · 2:30 PM"
      const [, day, time] = list.match(/^(?:Today · )?(.+) · (.+)$/);
      assert.equal(view.libraryDetailWhen(at, tz), `${day}, ${time.toLowerCase()}`, `${tz} ${at}`);
      assert.equal(view.libraryClockTime(at, tz), time, `${tz} ${at}`);
    }
  }
});

test('midnight, year and DST boundaries move the local day correctly', () => {
  // 20:30Z on 31 Dec is already New Year in Dubai, still 31 Dec in UTC/LA.
  assert.equal(view.libraryDetailWhen('2026-12-31T20:30:00Z', 'Asia/Dubai'), 'Fri 1 Jan, 12:30 am');
  assert.equal(view.libraryDetailWhen('2026-12-31T20:30:00Z', 'UTC'), 'Thu 31 Dec, 8:30 pm');
  assert.equal(view.libraryDetailWhen('2026-12-31T20:30:00Z', 'America/Los_Angeles'), 'Thu 31 Dec, 12:30 pm');
  // London springs forward at 01:00Z on 29 Mar 2026.
  assert.equal(view.libraryDetailWhen('2026-03-29T00:30:00Z', 'Europe/London'), 'Sun 29 Mar, 12:30 am');
  assert.equal(view.libraryDetailWhen('2026-03-29T01:30:00Z', 'Europe/London'), 'Sun 29 Mar, 2:30 am');
  // New York falls back at 06:00Z on 1 Nov 2026 (1:30 am happens twice).
  assert.equal(view.libraryDetailWhen('2026-11-01T05:30:00Z', 'America/New_York'), 'Sun 1 Nov, 1:30 am');
  assert.equal(view.libraryDetailWhen('2026-11-01T06:30:00Z', 'America/New_York'), 'Sun 1 Nov, 1:30 am');
});

// ── "This month" filter ────────────────────────────────────────────────────
test('"This month" starts at local midnight on the 1st in the business timezone', () => {
  const nye = new Date('2026-12-31T21:00:00Z'); // 1 Jan 01:00 in Dubai
  assert.equal(iso(localMonthStart(nye, 'Asia/Dubai')), '2026-12-31T20:00:00.000Z');
  assert.equal(iso(localMonthStart(nye, 'UTC')), '2026-12-01T00:00:00.000Z');
  assert.equal(iso(localMonthStart(nye, 'America/Los_Angeles')), '2026-12-01T08:00:00.000Z');
  assert.equal(iso(localMonthStart(nye)), '2026-12-31T20:00:00.000Z', 'defaults to Voom\'s documented zone');
  // DST: the 1st's offset applies, not "now"'s.
  assert.equal(iso(localMonthStart(new Date('2026-03-15T12:00:00Z'), 'America/Los_Angeles')), '2026-03-01T08:00:00.000Z'); // PST on 1 Mar
  assert.equal(iso(localMonthStart(new Date('2026-04-10T12:00:00Z'), 'Europe/London')), '2026-03-31T23:00:00.000Z'); // BST on 1 Apr
  assert.equal(iso(localMonthStart(new Date('2026-11-15T12:00:00Z'), 'America/New_York')), '2026-11-01T04:00:00.000Z'); // still EDT at 00:00 1 Nov
  // Exactly at local midnight on the 1st is already the new month.
  assert.equal(iso(localMonthStart(new Date('2026-01-31T20:00:00Z'), 'Asia/Dubai')), '2026-01-31T20:00:00.000Z');
  assert.equal(iso(localMonthStart(new Date('2026-01-31T19:59:59Z'), 'Asia/Dubai')), '2025-12-31T20:00:00.000Z');
});

test('the period filter uses the business month; rolling windows and stored values are untouched', () => {
  const item = (id, sortAt) => ({ id, bucket: 'drafts', channel: 'instagram', title: id, excerpt: '', typeLabel: 'Post', sortAt, scheduledAt: sortAt });
  const items = [item('newyear-dubai', '2026-12-31T20:30:00.000Z'), item('nye-evening', '2026-12-31T19:30:00.000Z'), item('mid-dec', '2026-12-15T09:00:00.000Z')];
  const snapshot = JSON.stringify(items);
  const now = new Date('2026-12-31T21:00:00Z');
  const run = (over) => filterContent(items, { tab: 'all', channel: 'all', period: 'month', query: '', sort: 'newest', now, ...over }).map((entry) => entry.id);
  assert.deepEqual(run({ timeZone: 'Asia/Dubai' }), ['newyear-dubai']);
  assert.deepEqual(run({}), ['newyear-dubai'], 'default zone is Asia/Dubai');
  assert.deepEqual(run({ timeZone: 'UTC' }), ['newyear-dubai', 'nye-evening', 'mid-dec']);
  assert.deepEqual(run({ timeZone: 'America/Los_Angeles' }), ['newyear-dubai', 'nye-evening', 'mid-dec']);
  assert.deepEqual(run({ timeZone: 'Asia/Dubai', period: '30' }), ['newyear-dubai', 'nye-evening', 'mid-dec']);
  assert.deepEqual(run({ timeZone: 'Asia/Dubai', period: '7' }), ['newyear-dubai', 'nye-evening']);
  assert.deepEqual(run({ timeZone: 'Asia/Dubai', period: 'all' }), ['newyear-dubai', 'nye-evening', 'mid-dec']);
  assert.equal(JSON.stringify(items), snapshot, 'filtering never rewrites stored instants');
});

// ── Wiring: one timezone source, no independent implementation ─────────────
test('the detail page and list read the owner business timezone through the shared helpers', () => {
  const page = source('app/app/(shell)/content/[id]/page.tsx');
  assert.match(page, /loadLibraryTimeZone\(admin, user\.id\)/);
  assert.match(page, /libraryDetailWhen\(/);
  assert.match(page, /libraryClockTime\(item\.scheduledAt, timeZone\)/);
  assert.doesNotMatch(page, /new Intl\.DateTimeFormat/, 'no server-zone formatting left on the detail page');
  assert.doesNotMatch(page, /function formatWhen/);
  assert.doesNotMatch(page, /\.(update|insert|upsert)\(/, 'presentation only');
  const list = source('components/voom/content/ContentLibrary.tsx');
  assert.match(list, /filterContent\(items, \{[^}]*timeZone \}\)/);
  const core = source('lib/voom/content-library-core.ts');
  assert.match(core, /from "\.\/timezone\.ts"/);
  assert.doesNotMatch(core, /getUTCMonth|Date\.UTC/, 'no UTC month boundary');
  const helpers = source('lib/voom/library-view.ts');
  assert.match(helpers, /from "\.\/timezone\.ts"/);
});
