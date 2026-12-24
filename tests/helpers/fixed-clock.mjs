/**
 * Starts this test process at a chosen moment, for fixtures that carry real
 * calendar dates (`import "./helpers/fixed-clock.mjs?at=2026-10-13T06:30:00Z"`,
 * before any other import). Time still moves forward from there, and PGlite's
 * now() follows it, so expiry and freshness rules run for real.
 */
const at = Date.parse(new URL(import.meta.url).searchParams.get("at") ?? "");
if (!Number.isFinite(at)) throw new Error("fixed-clock needs ?at=<ISO time>");
const RealDate = Date;
const offset = at - RealDate.now();
globalThis.Date = class Date extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(RealDate.now() + offset);
  }
  static now() { return RealDate.now() + offset; }
};
