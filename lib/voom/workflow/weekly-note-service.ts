import 'server-only';
import type { AdminClient } from '@/lib/post/server-data';
import { accountTimezone, addDays, localDate } from '@/lib/voom/timezone';
import { normalizeCadence, DEFAULT_HORIZON_DAYS } from '@/lib/voom/cadence';
import { normalizeSelectedSocialChannels } from './channel-planner';
import { ensureWorkflowPlanHeader } from './plan-header';
import { normalizeWeeklyNote, planNoteWeek, type PlanWeeklyNote } from './weekly-note';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Saved Plan notes could not be read. Retry.');
  return value as Record<string, unknown>;
}

export function noteFromSummary(summary: unknown, week: string): string {
  const notes = object(summary).weeklyNotes;
  if (notes === undefined) return '';
  const value = object(notes)[week];
  return value === undefined ? '' : normalizeWeeklyNote(value);
}

async function context(db: AdminClient, ownerId: string, now: Date) {
  const {data: business, error} = await db.from('businesses')
    .select('id,timezone,main_goal,content_frequency,preferred_channels').eq('owner_user_id', ownerId).maybeSingle();
  if (error || !business) throw new Error('Your business could not be read. Retry.');
  const timeZone = accountTimezone(business.timezone);
  const today = localDate(now, timeZone);
  return {business, timeZone, today, week: planNoteWeek(today)};
}

async function activePlan(db: AdminClient, ownerId: string) {
  const {data, error} = await db.from('marketing_plans').select('id,source_summary')
    .eq('owner_user_id', ownerId).eq('status', 'active').order('created_at', {ascending: false}).limit(1).maybeSingle();
  if (error) throw new Error('Saved Plan notes could not be read. Retry.');
  return data;
}

export async function readPlanWeeklyNote(db: AdminClient, ownerId: string, now = new Date()): Promise<PlanWeeklyNote> {
  const {week} = await context(db, ownerId, now);
  const plan = await activePlan(db, ownerId);
  return {ownerId, week, until: addDays(week, 6), note: plan ? noteFromSummary(plan.source_summary, week) : ''};
}

/** Only Plan metadata is written. No workflow run, post, approval, media or credit port. */
export async function savePlanWeeklyNote(db: AdminClient, ownerId: string,
  input: {week: string; note: unknown; previousNote: unknown}, now = new Date()): Promise<PlanWeeklyNote> {
  const note = normalizeWeeklyNote(input.note);
  const previousNote = normalizeWeeklyNote(input.previousNote);
  const {business, timeZone, today, week} = await context(db, ownerId, now);
  if (input.week !== week) throw new Error('The week changed. Reload the weekly note before saving.');
  let plan = await activePlan(db, ownerId);
  if (!plan) {
    if (previousNote) throw new Error('The saved Plan changed. Reload the weekly note before saving.');
    if (!note) return {ownerId, week, until: addDays(week, 6), note: ''};
    // A note may be saved before the first Build. Create the same empty header
    // the planner would use; no conversation, content, media or workflow run.
    await ensureWorkflowPlanHeader(db, {ownerId, businessId: String(business.id), timeZone}, {
      validFrom: today, validUntil: addDays(today, DEFAULT_HORIZON_DAYS - 1),
      cadence: normalizeCadence(business.content_frequency), goal: String(business.main_goal ?? 'Grow awareness'),
      selectedChannels: normalizeSelectedSocialChannels(business.preferred_channels),
      createOnly: true,
    });
    plan = await activePlan(db, ownerId);
  }
  if (!plan) throw new Error('Your Plan changed while saving. Reload the weekly note; your typing is kept.');
  // The database locks and merges the latest JSON. Note text belongs in the
  // bounded POST body, never in a URL filter or a client-side JSON replacement.
  const {data, error} = await db.rpc('save_plan_weekly_note', {
    p_owner_user_id: ownerId, p_plan_id: plan.id, p_week: week,
    p_note: note, p_previous_note: previousNote,
  });
  if (error) throw new Error('Your weekly note could not be saved. Your typing is kept; retry.');
  if (data?.state === 'conflict') throw new Error('The saved note changed in another tab. Reload it before saving. Your typing is kept.');
  if (data?.state === 'week_changed') throw new Error('The week changed. Reload the weekly note before saving.');
  if (data?.state === 'invalid_note') throw new Error("Shorten this week's note to 800 characters.");
  if (data?.state !== 'saved' || data.ownerId !== ownerId || data.week !== week || data.note !== note) {
    throw new Error('Your Plan changed or could not be saved. Reload the weekly note; your typing is kept.');
  }
  return {ownerId, week, until: addDays(week, 6), note};
}
