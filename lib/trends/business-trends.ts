import "server-only";

import { listUsableTrendObservationsRpc } from "./read-model";
import {
  businessTrendProfile,
  MAX_TREND_IDEAS_PER_RUN,
  selectTrendIdeasForBusiness,
  WORLDWIDE_MARKET,
  type BusinessProfileInput,
  type BusinessTrendProfile,
  type BusinessTrendSelection,
  type MatchableObservation,
  type TrendIdea,
} from "./relevance";
import type { TrendRpcClient } from "./supabase-rpc";

/**
 * Automatic, per-business trend matching for Replenish. No per-business
 * approval record is needed. The governed read RPC already returns only
 * evidence from sources the owner approved, in markets whose coverage was
 * verified, that is unexpired and not invalidated. The relevance rules then
 * decide fit from the business's own words. Any read failure for a market
 * simply leaves that market out (fail closed); nothing here writes.
 */

/** Countries named in a profile that are read; worldwide evidence is always read too. */
const MAX_PROFILE_MARKETS = 3;

async function readObservations(client: TrendRpcClient, profile: BusinessTrendProfile): Promise<MatchableObservation[]> {
  const countries = [...profile.markets.slice(0, MAX_PROFILE_MARKETS).map((m) => m.country), WORLDWIDE_MARKET];
  const observations: MatchableObservation[] = [];
  for (const country of countries) {
    try {
      const read = await listUsableTrendObservationsRpc(client, { platform: "web", country, limit: 200 });
      if (read.status !== "ok") continue;
      observations.push(...read.observations);
    } catch {
      continue;
    }
  }
  return observations;
}

type PostDay = NonNullable<Parameters<typeof selectTrendIdeasForBusiness>[2]["post"]>;

export type LoadedBusinessTrends = BusinessTrendSelection & {
  /** The same evidence, read once, judged on the day one post is read. The caller decides what still fits that day. */
  forPost: (post: PostDay) => TrendIdea[];
};

export async function loadBusinessTrendIdeas(
  client: TrendRpcClient,
  business: BusinessProfileInput,
  now: Date,
  options: { max?: number } = {},
): Promise<LoadedBusinessTrends> {
  const profile = businessTrendProfile(business);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return { status: "evergreen", profile, reason: "no_usable_evidence", forPost: () => [] };
  const observations = await readObservations(client, profile);
  return {
    ...selectTrendIdeasForBusiness(profile, observations, { now: nowMs, max: options.max }),
    forPost: (post) => {
      const selection = selectTrendIdeasForBusiness(profile, observations, {
        now: nowMs, max: MAX_TREND_IDEAS_PER_RUN + 1, post,
      });
      return selection.status === "matched" ? selection.ideas : [];
    },
  };
}
