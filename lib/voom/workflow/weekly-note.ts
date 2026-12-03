import { addDays } from '@/lib/voom/timezone';

export const WEEKLY_NOTE_LIMIT = 800;

/** Stable Monday key; `today` is resolved in the account timezone by the server. */
export function planNoteWeek(today: string): string {
  const day = new Date(`${today}T12:00:00Z`).getUTCDay();
  return addDays(today, -((day + 6) % 7));
}

export function normalizeWeeklyNote(value: unknown): string {
  if (typeof value !== 'string' || value.length > WEEKLY_NOTE_LIMIT) {
    throw new Error("Shorten this week's note to 800 characters.");
  }
  return value.trim();
}

export interface PlanWeeklyNote {
  ownerId: string;
  week: string;
  until: string;
  note: string;
}
