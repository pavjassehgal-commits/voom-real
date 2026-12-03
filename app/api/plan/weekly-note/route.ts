import {getCurrentUser} from '@/lib/voom/server-data';
import {createAdminClient} from '@/utils/supabase/admin';
import {readPlanWeeklyNote, savePlanWeeklyNote} from '@/lib/voom/workflow/weekly-note-service';

export const runtime = 'nodejs';

async function owner(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({error: 'Please log in again.'}, {status: 401});
  if (request.headers.get('X-VOOM-Owner') !== user.id) return Response.json({error: 'Your account changed. Reload Plan.'}, {status: 409});
  return user;
}

export async function GET(request: Request) {
  const user = await owner(request);
  if (user instanceof Response) return user;
  try {
    return Response.json(await readPlanWeeklyNote(createAdminClient(), user.id), {headers: {'Cache-Control': 'no-store'}});
  } catch {
    return Response.json({error: 'Your saved weekly note could not be read. Retry.'}, {status: 503});
  }
}

export async function PUT(request: Request) {
  const user = await owner(request);
  if (user instanceof Response) return user;
  let input;
  try {
    input = await request.json();
    if (!input || typeof input.week !== 'string' || typeof input.note !== 'string' || input.note.length > 800
      || typeof input.previousNote !== 'string' || input.previousNote.length > 800) throw new Error();
  } catch {
    return Response.json({error: "Use a weekly note of up to 800 characters."}, {status: 400});
  }
  try {
    return Response.json(await savePlanWeeklyNote(createAdminClient(), user.id, input), {headers: {'Cache-Control': 'no-store'}});
  } catch (reason) {
    return Response.json({error: reason instanceof Error ? reason.message : 'Your note could not be saved.'}, {status: 409});
  }
}
