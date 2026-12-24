import { getCurrentUser } from '@/lib/voom/server-data';
import { createAdminClient } from '@/utils/supabase/admin';
import { consumeAiRateLimit, rateLimitedResponse } from '@/lib/rate-limit';
import { loadWeeklyReview, executeWeeklyReview, readWeeklyRequestStatus, weeklyRequestSchema } from '@/lib/voom/workflow/weekly-review-service';
import { WordsError } from '@/lib/voom/workflow/words-service';

export const runtime='nodejs';
export const maxDuration=300;
async function handle(request:Request,mutate:boolean){
  const user=await getCurrentUser();
  if(!user)return Response.json({error:'Please log in again.'},{status:401});
  if(request.headers.get('X-VOOM-Owner')!==user.id)return Response.json({error:'Your account changed. Reload the weekly review.'},{status:409});
  try{
    const admin=createAdminClient();
    if(!mutate)return Response.json({ownerId:user.id,...await loadWeeklyReview(admin,user.id)},{headers:{'Cache-Control':'no-store'}});
    const raw=await request.json().catch(()=>null);
    if(raw?.action==='status'){
      const status=weeklyRequestSchema.safeParse(raw.request);
      if(!status.success)return Response.json({error:'Invalid request status query.'},{status:400});
      return Response.json({ownerId:user.id,...await readWeeklyRequestStatus(admin,user.id,status.data)},{headers:{'Cache-Control':'no-store'}});
    }
    const parsed=weeklyRequestSchema.safeParse(raw);
    if(!parsed.success)return Response.json({error:'Review the selected versions and confirm the exact picture cost.'},{status:400});
    if(!await consumeAiRateLimit(user.id,parsed.data.action==='pictures'?'post_generate':'post_suggest'))return rateLimitedResponse();
    return Response.json({ownerId:user.id,...await executeWeeklyReview(admin,user.id,parsed.data)},{headers:{'Cache-Control':'no-store'}});
  }catch(reason){return Response.json({error:reason instanceof WordsError?reason.message:'The request could not finish. Refresh and verify; do not automatically retry paid operations.'},{status:reason instanceof WordsError?reason.status:503});}
}
export async function GET(request:Request){return handle(request,false);}
export async function POST(request:Request){return handle(request,true);}
