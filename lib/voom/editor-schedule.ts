import { formatLocalTimeInput, isoToLocalDate, localToUtcIso } from "./timezone";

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
  const instant = localToUtcIso(date, Number(hour) * 60 + Number(minute), timeZone);
  if (editorScheduleInput(instant, timeZone) !== value) {
    throw new EditorScheduleError("That time does not exist in your business timezone because the clocks change. Choose another time.");
  }
  return instant;
}
