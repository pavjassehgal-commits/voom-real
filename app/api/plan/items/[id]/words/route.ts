import { getCurrentUser } from '@/lib/voom/server-data';
import { createAdminClient } from '@/utils/supabase/admin';
import { consumeAiRateLimit, rateLimitedResponse } from '@/lib/rate-limit';
import { actOnPlanWords, readPlanWords, WordsError, wordsRequestSchema } from '@/lib/voom/workflow/words-service';

export const runtime='nodejs';
export const maxDuration=120;
async function handle(request: Request, params: Promise<{id:string}>, mutate: boolean) {
  const user=await getCurrentUser();
  if(!user) return Response.json({error:'Please log in again.'},{status:401});
  if(request.headers.get('X-VOOM-Owner')!==user.id) return Response.json({error:'Your account changed. Reload your Plan.'},{status:409});
  const {id}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return Response.json({error:'Plan item not found.'},{status:404});
  try {
    const admin=createAdminClient();
    if(!mutate) return Response.json({ownerId:user.id,words:await readPlanWords(admin,user.id,id)},{headers:{'Cache-Control':'no-store'}});
    const parsed=wordsRequestSchema.safeParse(await request.json().catch(()=>null));
    if(!parsed.success) return Response.json({error:'Check the words, instruction and saved version.'},{status:400});
    if((parsed.data.action==='suggest'||parsed.data.action==='image') && !await consumeAiRateLimit(user.id,parsed.data.action==='suggest'?'post_suggest':'post_generate')) return rateLimitedResponse();
    return Response.json({ownerId:user.id,...await actOnPlanWords(admin,user.id,id,parsed.data)},{headers:{'Cache-Control':'no-store'}});
  } catch(reason) {
    return Response.json({error:reason instanceof WordsError?reason.message:'That request could not finish. Your words were kept; retry safely.'},{status:reason instanceof WordsError?reason.status:503});
  }
}
export async function GET(request: Request, {params}: {params:Promise<{id:string}>}) {return handle(request,params,false);}
export async function POST(request: Request, {params}: {params:Promise<{id:string}>}) {return handle(request,params,true);}
