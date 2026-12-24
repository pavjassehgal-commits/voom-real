/** Setting up late in the evening: the first plan still has posts, starting tomorrow. */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { CADENCES, cadenceAnchorDate } from "../lib/voom/cadence.ts";
import { buildSlots } from "../lib/voom/workflow/rolling-plan.ts";
import { localDate } from "../lib/voom/timezone.ts";

const dates = (now, timeZone, cadence, createdAt) => buildSlots({ now, timeZone, cadence, mode: "assisted", goal: "g", selectedChannels: ["instagram"],
  cadenceAnchorDate: cadenceAnchorDate(createdAt, timeZone, localDate(now, timeZone), now) }).map((slot) => slot.date);

test("a first plan is never empty, whatever the hour, rhythm or time zone", () => {
  for (const timeZone of ["UTC", "Asia/Kolkata", "America/New_York"]) for (const cadence of CADENCES)
    for (let quarter = 0; quarter < 96; quarter += 1) {
      const now = new Date(Date.UTC(2026, 11, 24) + quarter * 900_000);
      assert.ok(dates(now, timeZone, cadence).length > 0, `${cadence} ${timeZone} ${now.toISOString()}`);
    }
});

test("a weekly plan made at 11:30 pm starts tomorrow, and later runs keep that one day", () => {
  const created = "2026-12-24T23:30:00.000Z", at = (iso) => dates(new Date(iso), "UTC", "weekly", created);
  assert.deepEqual(dates(new Date(created), "UTC", "weekly"), ["2026-12-25"]);
  assert.deepEqual(at("2026-12-24T23:50:00Z"), ["2026-12-25"]);
  assert.deepEqual(at("2026-12-25T06:00:00Z"), ["2026-12-25"]);
  assert.deepEqual(at("2026-12-26T06:00:00Z"), ["2027-01-01"], "one post a week, not one more");
});

test("a plan made while there is still time to post today is unchanged", () => {
  for (const time of ["06:00", "18:00", "22:59"]) assert.deepEqual(dates(new Date(`2026-12-24T${time}:00Z`), "UTC", "weekly", `2026-12-24T${time}:00Z`), ["2026-12-24"]);
});
