import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface StarterCreditState { eligible: boolean; remaining: number; used: number }

/** Trusted database receipt/provenance only. Never infer eligibility from a client flag or balance. */
export async function loadStarterCreditState(db: SupabaseClient, ownerId: string): Promise<StarterCreditState> {
  const {data,error}=await db.rpc('starter_credit_state',{p_owner_user_id:ownerId});
  if(error || !data || typeof data.eligible!=='boolean' || !Number.isSafeInteger(data.remaining)
    || !Number.isSafeInteger(data.used) || data.remaining<0 || data.used<0
    || data.remaining+data.used!==(data.eligible?15:0) || data.remaining%5!==0 || data.used%5!==0) {
    throw new Error('Starter credit eligibility could not be verified. Retry safely.');
  }
  return data as StarterCreditState;
}
