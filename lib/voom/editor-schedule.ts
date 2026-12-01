import { formatLocalTimeInput, isoToLocalDate, offsetMs } from "./timezone.ts";

export class EditorScheduleError extends Error {}

/** Business-local input value. Never use device-local Date getters. */
export function editorScheduleInput(instant: string | null, timeZone: string): string {
  if (!instant) return "";
  return `${isoToLocalDate(instant, timeZone)}T${formatLocalTimeInput(instant, timeZone)}`;
}

/** Preserve seconds and the chosen DST fold when an existing time is unchanged. */
export function editorScheduleInstant(value: string, timeZone: string, original: string | null): string | null {
  if (!value) return null;
  if (original && value === editorScheduleInput(original, timeZone)) return original;
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new EditorScheduleError("Choose a valid date and time.");
  const [, date, hour, minute] = match;
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) {
    throw new EditorScheduleError("Choose a valid calendar date.");
  }
  // Try every offset surrounding the local date. This catches ordinary and
  // half-hour transitions, and skipped days, without assuming a device zone.
  const target = Date.parse(`${date}T${hour}:${minute}:00Z`);
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) offsets.add(offsetMs(new Date(target + hours * 3_600_000), timeZone));
  const candidates = [...new Set([...offsets].map(offset => new Date(target - offset).toISOString()))]
    .filter(instant => editorScheduleInput(instant, timeZone) === value);
  if (candidates.length === 0) {
    throw new EditorScheduleError("That time does not exist in your business timezone because the clocks change. Choose another time.");
  }
  if (candidates.length > 1) {
    throw new EditorScheduleError("That time occurs twice in your business timezone because the clocks change. Choose a time outside the repeated hour. An unchanged saved time keeps its original occurrence.");
  }
  return candidates[0];
}
